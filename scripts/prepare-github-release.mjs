import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { extractChangelogSection } from './publish-gitea-release.mjs';

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function main() {
  const root = process.cwd();
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const gitRefTag = (process.env.GITHUB_REF || '').startsWith('refs/tags/')
    ? (process.env.GITHUB_REF_NAME || '').trim()
    : '';
  const rawTag = (
    process.env.RELEASE_TAG ||
    process.env.INPUT_TAG ||
    gitRefTag ||
    `v${pkg.version}`
  ).trim();
  const tagName = rawTag.startsWith('v') ? rawTag : `v${rawTag}`;
  const version = tagName.replace(/^v/i, '');
  const repoSlug = (process.env.GITHUB_REPOSITORY || 'plumbob-vault/plumbob-vault').trim();

  const artifactsDir = path.join(root, 'release-artifacts');
  if (!fs.existsSync(artifactsDir)) {
    throw new Error(`Missing release artifacts directory: ${artifactsDir}`);
  }

  const files = fs
    .readdirSync(artifactsDir, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => e.name)
    .filter((name) => {
      const lower = name.toLowerCase();
      if (lower === 'sha256sums.txt' || lower.endsWith('.blockmap') || lower.endsWith('.yml')) {
        return false;
      }
      return (
        lower.endsWith('.exe') ||
        lower.endsWith('.dmg') ||
        lower.endsWith('.zip') ||
        lower.endsWith('.appimage') ||
        lower.endsWith('.deb')
      );
    })
    .sort((a, b) => a.localeCompare(b));

  if (files.length === 0) {
    throw new Error(`No downloadable installer/archive artifacts found in ${artifactsDir}`);
  }

  const checksumLines = files.map((name) => `${sha256File(path.join(artifactsDir, name))}  ${name}`);
  fs.writeFileSync(path.join(artifactsDir, 'SHA256SUMS.txt'), `${checksumLines.join('\n')}\n`, 'utf8');

  const describeArtifact = (name) => {
    const lower = name.toLowerCase();
    if (lower.endsWith('.exe') && lower.includes('setup')) {
      return {
        order: 1,
        platform: 'Windows (64-bit) — Installer',
        notes: 'Recommended for most Windows users (Desktop & Start Menu shortcuts)',
      };
    }
    if (lower.endsWith('.exe') && lower.includes('portable')) {
      return {
        order: 2,
        platform: 'Windows (64-bit) — Portable',
        notes: 'No installation required — run directly from any folder',
      };
    }
    if (lower.endsWith('.dmg') && lower.includes('arm64')) {
      return {
        order: 3,
        platform: 'macOS — Apple Silicon (M1 / M2 / M3 / M4)',
        notes: 'Open `.dmg` and drag **Plumbob Vault** into Applications',
      };
    }
    if (lower.endsWith('.dmg') && (lower.includes('x64') || lower.includes('intel'))) {
      return {
        order: 4,
        platform: 'macOS — Intel Mac',
        notes: 'Open `.dmg` and drag **Plumbob Vault** into Applications',
      };
    }
    if (lower.endsWith('.zip') && lower.includes('arm64')) {
      return {
        order: 5,
        platform: 'macOS — Apple Silicon (ZIP)',
        notes: 'macOS app bundle archive (not for Windows)',
      };
    }
    if (lower.endsWith('.zip') && lower.includes('x64')) {
      return {
        order: 6,
        platform: 'macOS — Intel Mac (ZIP)',
        notes: 'macOS app bundle archive (not for Windows)',
      };
    }
    return {
      order: 9,
      platform: 'Other',
      notes: 'Release package',
    };
  };

  const downloadBase = `https://github.com/${repoSlug}/releases/download/${encodeURIComponent(tagName)}`;
  const downloadBullets = files
    .map((name) => ({ name, ...describeArtifact(name) }))
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
    .map(
      (item) =>
        `- **${item.platform}:** [\`${item.name}\`](${downloadBase}/${encodeURIComponent(item.name)}) — ${item.notes}`
    );

  const changelogPath = path.join(root, 'CHANGELOG.md');
  const changelogText = fs.existsSync(changelogPath) ? fs.readFileSync(changelogPath, 'utf8') : '';
  const extractedNotes = extractChangelogSection(changelogText, version);

  const installNotes = [
    '### Which file should I download?',
    ...downloadBullets,
    '- **Checksums:** `SHA256SUMS.txt` (verified automatically by the built-in App Update Checker).',
    '',
    '### First-Launch Security Notices (Unsigned Open-Source Builds)',
    '- **Windows:** SmartScreen may say *"Windows protected your PC"* — click **More info → Run anyway**.',
    '- **macOS:** Gatekeeper may warn that the app is unverified — right-click **Plumbob Vault.app → Open** (or run `xattr -cr "/Applications/Plumbob Vault.app"`).',
  ].join('\n');

  const releaseBody = [
    extractedNotes ||
      `Automated Plumbob Vault ${tagName} build.\n\nSee [CHANGELOG.md](https://github.com/${repoSlug}/blob/main/CHANGELOG.md) for full release notes.`,
    '',
    '---',
    '',
    installNotes,
  ].join('\n');

  fs.writeFileSync(path.join(root, 'release-notes.md'), `${releaseBody}\n`, 'utf8');

  const ghOutput = process.env.GITHUB_OUTPUT;
  if (ghOutput) {
    fs.appendFileSync(ghOutput, `tag=${tagName}\n`, 'utf8');
    fs.appendFileSync(ghOutput, `version=${version}\n`, 'utf8');
    fs.appendFileSync(ghOutput, `prerelease=${version.includes('-') ? 'true' : 'false'}\n`, 'utf8');
  }

  console.log(`Prepared GitHub Release ${tagName} with ${files.length} artifacts + SHA256SUMS.txt:`);
  for (const line of checksumLines) {
    console.log(`  ${line}`);
  }
}

main();
