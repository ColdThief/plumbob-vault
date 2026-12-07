# Security Policy

## Supported Versions

Plumbob Vault is currently in active pre-1.0 development. Only the **latest release** receives security fixes and updates.

| Version | Supported          |
| ------- | ------------------ |
| 0.8.x (latest) | :white_check_mark: |
| < 0.8.0        | :x:                |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub Issues.** Disclosing an exploit publicly before a fix is available can put players' computers and `Mods/` folders at risk.

Instead, please submit a private report using **GitHub Private Vulnerability Reporting**:

👉 **[Report a vulnerability privately](https://github.com/plumbob-vault/plumbob-vault/security/advisories/new)**

*(You can also reach this page anytime via the repository's **Security** tab → **Advisories** → **Report a vulnerability**.)*

### What to Include
- A clear description of the issue and its potential impact.
- Step-by-step reproduction instructions (or a minimal safe sample archive / URL if applicable).
- Your operating system (Windows / macOS) and Plumbob Vault version.

### What to Expect
- **Acknowledgement:** Best-effort response within **3–5 days** (this is an indie hobby project maintained in spare time).
- **Resolution:** Confirmed vulnerabilities will be patched privately and shipped in the next point release (`0.x.y`), with credit given to the reporter if desired.

## Scope

### In Scope
- **Archive extraction safety** (e.g., Zip Slip / path traversal when inspecting `.zip`, `.rar`, or `.7z` archives).
- **Electron security boundaries** (`contextIsolation`, preload/IPC exposure, embedded `<webview>` guest isolation, command injection).
- **Local file & data safety** (unintended file deletion or writes outside the configured `Mods/`, `Tray/`, or app data directories).
- **App updater integrity** (SHA-256 verification or untrusted release download handling).

### Out of Scope
- Security warnings caused solely by **unsigned indie builds** (Windows SmartScreen / macOS Gatekeeper / heuristic antivirus false positives). All releases are built automatically via public GitHub Actions workflows and include `SHA256SUMS.txt`.
- Third-party mod websites, broken or malicious user-downloaded mods, or external cloud hosts.
- Requests to bypass paywalls, download timers, CAPTCHAs, or anti-bot protections (intentionally unsupported).

## Security Architecture Notes
- Renderer windows run with `contextIsolation: true` and `nodeIntegration: false`.
- The embedded In-App Browser `<webview>` runs in a dedicated persistent partition with a locked-down guest preload exposing **zero** Node/Electron APIs to web pages.
- No telemetry, no analytics, no accounts, and no embedded third-party API secrets.
- Every mod install/update writes a rollback backup under `.plumbob-vault-backup/` before touching `Mods/`, and user deletions go to the OS Recycle Bin.
- Built-in app update downloads are verified against the release's `SHA256SUMS.txt` before opening.
