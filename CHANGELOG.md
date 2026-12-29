# Changelog

## Unreleased

- **NAS health tab** (`#nas-health`): enter the QNAP address to check it answers on your network (browser-side reachability only), pick the status and LAN LED colours for step-by-step guidance, tick off manual fixes (saved in the browser), and paste logs to produce a redacted copy for sharing.
- Log redaction removes IPv4 and MAC addresses, e-mail addresses and secret-looking values before copying or downloading. Review the output before sharing it.
- **What's new** section added to the overview page.

Limitations: the NAS tab cannot read disk SMART data, volume state, or log in to the NAS. Browsers block plain `http://` LAN addresses from an HTTPS page.
