# QNAP Finder companion (Android, Termux)

The companion runs on your phone and talks to the QNAP over your Wi-Fi. The web app
(hosted on Vercel) calls it at `http://127.0.0.1:8787`. Chrome allows an HTTPS page to
call `127.0.0.1`, so no PC is needed.

## One-time setup
1. Install **Termux** from F-Droid (the Play Store build is outdated).
2. In Termux: `pkg update && pkg install nodejs git`
3. `git clone https://github.com/Raheelatta1984/PersonalStorageCloude.git && cd PersonalStorageCloude`
4. Start the companion, allowing your Vercel app's address:
   `ALLOWED_ORIGINS=https://<your-app>.vercel.app node companion/server.mjs`

Keep Termux running in the background (Termux notification > Acquire wakelock).

## Use
Open the app, go to **NAS health > QNAP Finder**, tap **Find QNAPs**, pick the NAS,
enter the admin username and password. The password is sent only to the NAS and is not saved.

## Security notes
- The companion listens on `127.0.0.1` only; other devices cannot use it.
- Session ids are kept in memory for 15 minutes and never shown or saved.
- Keep QTS up to date. QNAP has published security advisories for QTS; check QNAP's security
  page for your firmware version before exposing the NAS to anything.
- Use a dedicated NAS account with the least permission that reads system and disk status.
