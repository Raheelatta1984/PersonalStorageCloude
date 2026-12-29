# Changelog

## Unreleased

- **QNAP Finder** (NAS health > QNAP Finder): scans a private subnet for QNAP devices and signs in to show system health and disk SMART output. Needs the companion in `companion/` running on the phone (Termux). See `companion/README.md`.
- **NAS health tab** (`#nas-health`) is now split into four sub-tabs: **Check NAS IP**, **Status lights**, **Manual fixes** and **Share logs**. The Check NAS IP tab has a one-click "Use 192.168.1.50" shortcut that fills and probes the suggested private address.
- The Check NAS IP tab lets you enter the QNAP address to check it answers on your network (browser-side reachability only); the other tabs keep status-light guidance, manual-fix progress (saved in the browser), and redacted log sharing.
- Log redaction removes IPv4 and MAC addresses, e-mail addresses and secret-looking values before copying or downloading. Review the output before sharing it.
- **What's new** section added to the overview page.

Limitations: the NAS tab cannot read disk SMART data, volume state, or log in to the NAS. Browsers block plain `http://` LAN addresses from an HTTPS page.
