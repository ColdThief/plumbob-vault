import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Extracts the release notes section for a given semver version from CHANGELOG.md.
 * Matches headings like: `## [0.7.1] - 2026-11-28` or `## [v0.7.1]`.
 */
export function extractChangelogSection(changelogText, version) {
  const cleanVer = String(version || '').replace(/^v/i, '').trim();
  if (!cleanVer || !changelogText) return '';

  const lines = changelogText.split(/\r?\n/);
  const escaped = cleanVer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const headerRe = new RegExp(`^##\\s+\\[?v?${escaped}\\]?(?:\\s|$)`, 'i');

  let startIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (headerRe.test(lines[i].trim())) {
      startIdx = i + 1;
      break;
    }
  }
  if (startIdx === -1) return '';

  const bodyLines = [];
  for (let i = startIdx; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/^##\s+/.test(trimmed)) break;
    if (trimmed === '---' && bodyLines.length > 0) break;
    bodyLines.push(lines[i]);
  }
  return bodyLines.join('\n').trim();
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const data = fs.readFileSync(filePath);
  hash.update(data);
  return hash.digest('hex');
}

function listReleaseArtifacts(releaseDir) {
  if (!fs.existsSync(releaseDir)) return [];
  const entries = fs.readdirSync(releaseDir, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile())
    .map((e) => e.name)
    .filter((name) => {
      const lower = name.toLowerCase();
      if (lower.endsWith('.blockmap') || lower.endsWith('.yml') || lower.endsWith('.yaml')) {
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
    .sort()
    .map((name) => path.join(releaseDir, name));
}

async function giteaFetch(url, token, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set('Authorization', `token ${token}`);
  headers.set('Accept', 'application/json');
  const res = await fetch(url, { ...init, headers });
  return res;
}

async function main() {
  const root = process.cwd();
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const gitRefTag =
    (process.env.GITHUB_REF || '').startsWith('refs/tags/')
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
  const isDraft = process.env.RELEASE_DRAFT === 'true';
  const targetCommitish = (process.env.GITEA_SHA || '').trim();

  const publicServerUrl = (process.env.GITEA_SERVER_URL || '').replace(/\/+$/, '');
  const internalServerUrl = (process.env.GITEA_INTERNAL_URL || '').replace(/\/+$/, '');
  const apiServerUrl = internalServerUrl || publicServerUrl;
  const repoSlug = (process.env.GITEA_REPOSITORY || '').replace(/^\/+|\/+$/g, '');
  const token = (process.env.GITEA_TOKEN || '').trim();

  if (!apiServerUrl || !repoSlug) {
    throw new Error('Missing GITEA_SERVER_URL or GITEA_REPOSITORY environment variable.');
  }
  if (!token) {
    throw new Error(
      'Missing GITEA_TOKEN. Ensure Gitea Actions built-in token is available or configure a RELEASE_TOKEN secret in Gitea.'
    );
  }
  if (internalServerUrl) {
    console.log(`Using GITEA_INTERNAL_URL (${internalServerUrl}) for API/asset uploads.`);
  }

  const releaseDir = path.join(root, 'release');
  const artifacts = listReleaseArtifacts(releaseDir);
  if (artifacts.length === 0) {
    throw new Error(`No release artifacts (.exe, .dmg, .zip) found in ${releaseDir}`);
  }

  const changelogPath = path.join(root, 'CHANGELOG.md');
  const changelogText = fs.existsSync(changelogPath) ? fs.readFileSync(changelogPath, 'utf8') : '';
  const extractedNotes = extractChangelogSection(changelogText, version);
  const linkBaseUrl = publicServerUrl || apiServerUrl;
  const releaseBody =
    extractedNotes ||
    `Automated Plumbob Vault ${tagName} build.\n\nSee [CHANGELOG.md](${linkBaseUrl}/${repoSlug}/src/branch/main/CHANGELOG.md) for full release notes.`;

  const apiBase = `${apiServerUrl}/api/v1/repos/${repoSlug}`;

  // 1. Find existing release for this tag or create a new one
  let release = null;
  const existingRes = await giteaFetch(
    `${apiBase}/releases/tags/${encodeURIComponent(tagName)}`,
    token
  );
  if (existingRes.ok) {
    release = await existingRes.json();
    console.log(`Found existing Gitea release #${release.id} for tag ${tagName}; updating notes...`);
    const patchRes = await giteaFetch(`${apiBase}/releases/${release.id}`, token, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: `Plumbob Vault ${tagName}`,
        body: releaseBody,
        draft: isDraft,
        prerelease: version.includes('-'),
      }),
    });
    if (!patchRes.ok) {
      throw new Error(`Failed to update release: HTTP ${patchRes.status} ${await patchRes.text()}`);
    }
    release = await patchRes.json();
  } else if (existingRes.status === 404) {
    console.log(`Creating Gitea release for tag ${tagName}...`);
    const payload = {
      tag_name: tagName,
      name: `Plumbob Vault ${tagName}`,
      body: releaseBody,
      draft: isDraft,
      prerelease: version.includes('-'),
    };
    if (targetCommitish) {
      payload.target_commitish = targetCommitish;
    }
    const createRes = await giteaFetch(`${apiBase}/releases`, token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!createRes.ok) {
      throw new Error(
        `Failed to create release ${tagName}: HTTP ${createRes.status} ${await createRes.text()}`
      );
    }
    release = await createRes.json();
    console.log(`Created Gitea release #${release.id}: ${release.html_url}`);
  } else {
    throw new Error(
      `Failed to query release ${tagName}: HTTP ${existingRes.status} ${await existingRes.text()}`
    );
  }

  // 2. Build/merge SHA256SUMS.txt so multi-OS jobs preserve each other's checksums
  const existingAssets = Array.isArray(release.assets) ? release.assets : [];
  const checksumMap = new Map();
  const prevSumsAsset = existingAssets.find(
    (a) => typeof a.name === 'string' && a.name.toUpperCase() === 'SHA256SUMS.TXT'
  );
  if (prevSumsAsset?.browser_download_url) {
    try {
      let sumsUrl = prevSumsAsset.browser_download_url;
      if (internalServerUrl) {
        const parsed = new URL(sumsUrl);
        sumsUrl = `${internalServerUrl}${parsed.pathname}${parsed.search}`;
      }
      const prevRes = await giteaFetch(sumsUrl, token);
      if (prevRes.ok) {
        const prevText = await prevRes.text();
        for (const line of prevText.split(/\r?\n/)) {
          const m = /^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line.trim());
          if (m) checksumMap.set(m[2].trim(), m[1].toLowerCase());
        }
      }
    } catch {
      // ignore previous checksum fetch error
    }
  }

  for (const filePath of artifacts) {
    const fileName = path.basename(filePath);
    checksumMap.set(fileName, sha256File(filePath));
  }

  const sha256Lines = Array.from(checksumMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([fileName, hex]) => `${hex}  ${fileName}`);
  const sha256Path = path.join(releaseDir, 'SHA256SUMS.txt');
  fs.writeFileSync(sha256Path, sha256Lines.join('\n') + '\n', 'utf8');

  const filesToUpload = [...artifacts, sha256Path];

  // 3. Upload assets (removing same-named existing asset first so re-runs stay idempotent)
  for (const filePath of filesToUpload) {
    const fileName = path.basename(filePath);
    const duplicate = existingAssets.find((a) => a.name === fileName);
    if (duplicate) {
      console.log(`Removing previous asset ${fileName} (#${duplicate.id})...`);
      const delRes = await giteaFetch(
        `${apiBase}/releases/${release.id}/assets/${duplicate.id}`,
        token,
        { method: 'DELETE' }
      );
      if (!delRes.ok && delRes.status !== 404) {
        console.warn(`Warning: could not delete previous asset ${fileName}: HTTP ${delRes.status}`);
      }
    }

    const fileBuf = fs.readFileSync(filePath);
    const form = new FormData();
    form.append('attachment', new Blob([fileBuf]), fileName);

    console.log(`Uploading ${fileName} (${(fileBuf.length / (1024 * 1024)).toFixed(2)} MB)...`);
    const uploadRes = await giteaFetch(
      `${apiBase}/releases/${release.id}/assets?name=${encodeURIComponent(fileName)}`,
      token,
      {
        method: 'POST',
        body: form,
      }
    );
    if (!uploadRes.ok) {
      const bodyText = await uploadRes.text();
      const hint =
        uploadRes.status === 413
          ? '\nHint: HTTP 413 usually means Cloudflare (100 MB upload cap) or a reverse proxy blocked the upload. Set GITEA_INTERNAL_URL (e.g. http://<unraid-ip>:3000) in Gitea Actions Variables/Secrets to upload directly over your LAN.'
          : '';
      throw new Error(
        `Failed to upload ${fileName}: HTTP ${uploadRes.status} ${bodyText}${hint}`
      );
    }
  }

  console.log(`Published Plumbob Vault ${tagName} successfully: ${release.html_url}`);
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
