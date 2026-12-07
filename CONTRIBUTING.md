# Contributing to Plumbob Vault

Thanks for considering contributing to **Plumbob Vault**! Contributions of all sizes are welcome — from bug reports and Community Database entries to code pull requests.

## Ways to Contribute
- **Report bugs or site-parsing issues:** Use our [GitHub Issue templates](https://github.com/plumbob-vault/plumbob-vault/issues/new/choose).
- **Suggest Community Database entries:** Submit public metadata (mod name, creator, official URL, filename stem) for `community-db/` — **never upload copyrighted `.package`, `.ts4script`, or archive files**.
- **Creator Ad-Shield Allowlist requests:** Mod and CC creators can request adding, updating, or removing their official domain using the **Creator Website / Ad-Shield Opt-Out Request** issue template.
- **Submit code or documentation PRs:** Bug fixes, parser improvements, macOS/Windows polish, and accessibility improvements are always appreciated.

## Core Project Rules (Please Read Before Opening a PR)
1. **Preserve disabled states:** Always keep `.packageOFF` and `.ts4scriptOFF` suffixes intact across updates, file moves, profile switches, and untracked replacements.
2. **Rollback-first mutations:** Always back up affected files to `.plumbob-vault-backup/` before modifying, overwriting, or deleting files in `Mods/`. Deletions should use rollback-safe flows or the OS Recycle Bin.
3. **Respect Sims 4 rules:** Enforce `.ts4script` max subfolder depth of `1`, and never copy archive ReadMe/documentation files into `Mods/`.
4. **Creator-respectful networking:**
   - Never mirror, re-host, or redistribute mod files.
   - Always honor CurseForge `allowModDistribution === false` opt-outs.
   - Never embed third-party API keys or secrets.
   - Never attempt to bypass paywalls, download timers, CAPTCHAs, or Cloudflare/anti-bot verification gates.
5. **Keep changes focused & lean:** Avoid adding new runtime npm dependencies without opening an issue to discuss first.

## Local Development Setup

```bash
# Install dependencies & Electron binary
npm install
npm run setup:electron

# Start Vite dev server + Electron
npm run dev
```

*(On Windows PowerShell, use `npm.cmd` if execution policy restricts `npm.ps1`.)*

### Verify Before Submitting a PR
Please run all three checks and include tests for new behaviors or bug fixes:

```bash
npm run typecheck
npm test
npm run build
```

## Notes on `CHANGELOG.md`
`CHANGELOG.md` is rendered directly inside the in-app **App Update Modal** for everyday Sims 4 players. Keep entries concise, clear, user-facing, free of internal source filenames, and using generic public-friendly examples.

> **Disclosure Note:** Plumbob Vault is developed with AI-assisted coding tools alongside human design, testing, and review. Whether you write code by hand or with AI assistance, you are responsible for testing and understanding any PR you submit.
