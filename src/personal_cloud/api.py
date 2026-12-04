"""Authenticated HTTP adapter for the single-node file store.

This is not yet approved for production. Supabase validates each access token;
clients cannot choose the owner UUID used in storage operations.
"""
import asyncio
import base64
from contextlib import closing
from dataclasses import asdict
import json
import os
from pathlib import Path
import re
import sqlite3
import tempfile
from urllib.parse import quote, unquote, urlsplit
import uuid

import httpx
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from .storage import (DuplicateFile, FileNotFound as StorageFileNotFound,
                      FileStore, QuotaExceeded, RequestNotFound, SizeMismatch, UnknownOwner)


def _https_origin(url):
    parsed = urlsplit(url)
    if (parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password
            or parsed.query or parsed.fragment or parsed.path not in ('', '/')):
        raise ValueError('SUPABASE_URL must be an HTTPS origin')
    return url.rstrip('/')


def _public_key(key):
    if re.fullmatch(r'sb_publishable_[A-Za-z0-9_-]+', key):
        return True
    try:
        parts = key.split('.')
        if len(parts) != 3 or not all(parts):
            return False
        payload = json.loads(base64.urlsafe_b64decode(parts[1] + '=' * (-len(parts[1]) % 4)))
        return payload.get('role') == 'anon'
    except (ValueError, TypeError, UnicodeError):
        return False


class SupabaseVerifier:
    def __init__(self, url, key):
        self.url = _https_origin(url)
        if not _public_key(key):
            raise ValueError('SUPABASE_PUBLISHABLE_KEY must be a publishable or legacy anon key')
        self.key = key

    async def __call__(self, token):
        try:
            async with httpx.AsyncClient(timeout=10, follow_redirects=False) as client:
                response = await client.get(self.url + '/auth/v1/user', headers={
                    'apikey': self.key, 'Authorization': 'Bearer ' + token,
                })
        except httpx.HTTPError:
            raise HTTPException(503, 'Identity service unavailable') from None
        if response.status_code in (401, 403):
            raise HTTPException(401, 'Invalid session')
        if response.status_code != 200:
            raise HTTPException(503, 'Identity service unavailable')
        try:
            owner = response.json()['id']
            if str(uuid.UUID(owner)) != owner:
                raise ValueError()
        except (ValueError, TypeError, KeyError):
            raise HTTPException(503, 'Identity service returned an invalid response') from None
        return owner


class QuotaInput(BaseModel):
    limit_bytes: int = Field(strict=True, ge=0, le=2**63 - 1)


def _admin_ids(values):
    result = set()
    for value in values:
        try:
            if str(uuid.UUID(value)) != value:
                raise ValueError()
        except (ValueError, TypeError, AttributeError):
            raise ValueError('STORAGE_ADMIN_IDS must contain canonical UUIDs') from None
        result.add(value)
    return frozenset(result)


def create_app(store, verifier, scratch_dir, max_upload_bytes=100 * 1024 * 1024, admin_ids=()):
    if isinstance(max_upload_bytes, bool) or not isinstance(max_upload_bytes, int) or max_upload_bytes < 0:
        raise ValueError('max_upload_bytes must be a non-negative integer')
    if not Path(scratch_dir).is_dir():
        raise ValueError('scratch directory must already exist')
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    upload_slots = asyncio.Semaphore(2)
    admins = _admin_ids(admin_ids)

    @app.middleware('http')
    async def security_headers(request, call_next):
        response = await call_next(request)
        response.headers['Cache-Control'] = 'no-store'
        response.headers['X-Content-Type-Options'] = 'nosniff'
        return response

    async def current_owner(request: Request):
        header = request.headers.get('authorization', '')
        if not re.fullmatch(r'Bearer [A-Za-z0-9._~-]{1,8192}', header, flags=re.IGNORECASE):
            raise HTTPException(401, 'Authentication required')
        return await verifier(header[7:])

    async def require_owner(owner):
        try:
            return await run_in_threadpool(store.usage, owner)
        except UnknownOwner:
            raise HTTPException(403, 'Storage access has not been provisioned') from None

    async def current_admin(owner=Depends(current_owner)):
        if owner not in admins:
            raise HTTPException(403, 'Administrator access required')
        return owner

    @app.post('/api/quota-requests', status_code=201)
    async def request_quota(body: QuotaInput, owner=Depends(current_owner)):
        await require_owner(owner)
        request_id = await run_in_threadpool(store.request_quota, owner, body.limit_bytes)
        return {'id': request_id}

    @app.get('/api/quota-requests')
    async def own_requests(owner=Depends(current_owner)):
        await require_owner(owner)
        return {'requests': await run_in_threadpool(store.owner_requests, owner)}

    @app.get('/api/admin/owners')
    async def admin_owners(admin=Depends(current_admin)):
        return {'owners': await run_in_threadpool(store.admin_owners)}

    @app.put('/api/admin/owners/{owner_id}/quota')
    async def admin_quota(owner_id: str, body: QuotaInput, admin=Depends(current_admin)):
        try:
            await run_in_threadpool(store.admin_set_quota, admin, owner_id, body.limit_bytes)
        except ValueError:
            raise HTTPException(400, 'Invalid owner ID') from None
        return {'ok': True}

    @app.get('/api/admin/quota-requests')
    async def admin_requests(admin=Depends(current_admin)):
        return {'requests': await run_in_threadpool(store.admin_requests)}

    @app.post('/api/admin/quota-requests/{request_id}/approve')
    async def approve_request(request_id: str, admin=Depends(current_admin)):
        try:
            await run_in_threadpool(store.approve_quota_request, admin, request_id)
        except (ValueError, RequestNotFound):
            raise HTTPException(404, 'Pending request not found') from None
        return {'ok': True}

    @app.get('/api/admin/health')
    async def admin_health(admin=Depends(current_admin)):
        try:
            return await run_in_threadpool(store.health_snapshot)
        except (OSError, sqlite3.Error):
            raise HTTPException(503, 'Storage health check unavailable') from None

    @app.get('/api/admin/events')
    async def admin_events(admin=Depends(current_admin)):
        return {'events': await run_in_threadpool(store.admin_events)}

    @app.get('/api/usage')
    async def usage(owner=Depends(current_owner)):
        return await require_owner(owner)

    @app.get('/api/files')
    async def list_files(owner=Depends(current_owner)):
        await require_owner(owner)
        return {'files': [asdict(item) for item in await run_in_threadpool(store.list_files, owner)]}

    @app.post('/api/files', status_code=201)
    async def upload(request: Request, owner=Depends(current_owner)):
        allocation = await require_owner(owner)
        size_header = request.headers.get('content-length', '')
        if not re.fullmatch(r'\d{1,19}', size_header):
            raise HTTPException(411, 'Content-Length is required')
        size = int(size_header)
        if size > max_upload_bytes:
            raise HTTPException(413, 'File exceeds the upload limit')
        if size > allocation['limit_bytes'] - allocation['used_bytes'] - allocation['reserved_bytes']:
            raise HTTPException(409, 'Storage quota exceeded')
        encoded_name = request.headers.get('x-file-name', '')
        try:
            name = unquote(encoded_name, encoding='utf-8', errors='strict')
        except UnicodeError:
            raise HTTPException(400, 'Invalid filename') from None
        if not name or len(encoded_name) > 1024:
            raise HTTPException(400, 'Invalid filename')
        # Buffer on local scratch storage, never memory; authorize first and cap
        # both concurrent uploads and their declared/actual size.
        async with upload_slots:
            with tempfile.TemporaryFile(dir=scratch_dir) as scratch:
                received = 0
                async for chunk in request.stream():
                    received += len(chunk)
                    if received > size:
                        raise HTTPException(400, 'Body size does not match Content-Length')
                    await run_in_threadpool(scratch.write, chunk)
                if received != size:
                    raise HTTPException(400, 'Body size does not match Content-Length')
                scratch.seek(0)
                try:
                    entry = await run_in_threadpool(store.put, owner, name, scratch, size)
                except QuotaExceeded:
                    raise HTTPException(409, 'Storage quota exceeded') from None
                except DuplicateFile:
                    raise HTTPException(409, 'This file already exists in your storage') from None
                except (ValueError, SizeMismatch):
                    raise HTTPException(400, 'Invalid file') from None
                return asdict(entry)

    @app.get('/api/files/{file_id}')
    async def download(file_id: str, owner=Depends(current_owner)):
        await require_owner(owner)
        try:
            entry, stream = await run_in_threadpool(store.open_file, owner, file_id)
        except (StorageFileNotFound, ValueError):
            raise HTTPException(404, 'File not found') from None
        except OSError:
            raise HTTPException(503, 'File temporarily unavailable') from None

        def chunks():
            with closing(stream):
                while True:
                    chunk = stream.read(1024 * 1024)
                    if not chunk:
                        break
                    yield chunk
        return StreamingResponse(chunks(), media_type='application/octet-stream', headers={
            'Content-Length': str(entry.size),
            'Content-Disposition': "attachment; filename*=UTF-8''" + quote(entry.name, safe=''),
        })

    return app


def create_configured_app():
    """Uvicorn factory; fails closed if required settings are missing."""
    object_dir = os.environ['STORAGE_OBJECT_DIR']
    catalog = os.environ['STORAGE_CATALOG_PATH']
    scratch_dir = os.environ['STORAGE_SCRATCH_DIR']
    verifier = SupabaseVerifier(os.environ['SUPABASE_URL'], os.environ['SUPABASE_PUBLISHABLE_KEY'])
    limit = int(os.environ.get('STORAGE_MAX_UPLOAD_BYTES', str(100 * 1024 * 1024)))
    admins = tuple(item.strip() for item in os.environ.get('STORAGE_ADMIN_IDS', '').split(',') if item.strip())
    return create_app(FileStore(catalog, object_dir), verifier, scratch_dir, limit, admins)
