import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DetectPacksResult, DiscoveredPackRecord } from '../shared/types';

const PACK_DIR_RE = /^(EP|GP|SP)\d{2,3}$/i;

const PACK_XML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&apos;': "'",
  '&#39;': "'",
  '&quot;': '"',
  '&#8482;': '',
  '&trade;': '',
};

function cleanInstallerPackTitle(raw: string): string | null {
  const decoded = raw
    .replace(
      /&(?:amp|apos|#39|quot|#8482|trade);/gi,
      (entity) => PACK_XML_ENTITIES[entity.toLowerCase()] ?? entity
    )
    .replace(/[™®]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const stripped = decoded
    .replace(/^The\s+Sims(?:\s*4)?\s*[:\-–]?\s*/i, '')
    .replace(/^Sims\s*4\s*[:\-–]?\s*/i, '')
    .trim();
  return stripped.length >= 2 && stripped.length <= 80 ? stripped : null;
}

/**
 * Attempt to read the official English pack/Kit title from EA's own local installerdata.xml
 * inside an installed Sims 4 DLC folder so Kits and future EA releases self-identify with zero
 * hardcoded catalog updates.
 */
export function readPackDisplayNameFromInstallDir(installDir: string, code: string): string | null {
  const upper = code.toUpperCase();
  const xmlCandidates = [
    path.join(installDir, upper, '__Installer', 'installerdata.xml'),
    path.join(installDir, '__Installer', 'DLC', upper, '__Installer', 'installerdata.xml'),
    path.join(installDir, '__Installer', 'DLC', upper, 'installerdata.xml'),
  ];
  for (const xmlPath of xmlCandidates) {
    try {
      if (!fs.existsSync(xmlPath)) continue;
      const xml = fs.readFileSync(xmlPath, 'utf8');
      const enMatch =
        /<gameTitle[^>]*locale=["']en_US["'][^>]*>([^<]+)<\/gameTitle>/i.exec(xml) ??
        /<locale[^>]*name=["']en_US["'][^>]*>[\s\S]{0,300}?<title>([^<]+)<\/title>/i.exec(xml) ??
        /<gameTitle[^>]*>([^<]+)<\/gameTitle>/i.exec(xml);
      if (enMatch?.[1]) {
        const clean = cleanInstallerPackTitle(enMatch[1]);
        if (clean) return clean;
      }
    } catch {
      // ignore unreadable manifest
    }
  }
  return null;
}

function comparePackCodes(a: string, b: string): number {
  const rank = (c: string) => (c.startsWith('EP') ? 0 : c.startsWith('GP') ? 1 : 2);
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;
  return Number(a.slice(2)) - Number(b.slice(2));
}

function readPackDirsIn(dirPath: string): string[] {
  try {
    if (!fs.existsSync(dirPath)) return [];
    const stat = fs.statSync(dirPath);
    if (!stat.isDirectory()) return [];
    const found = new Set<string>();
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      if (entry.isDirectory() && PACK_DIR_RE.test(entry.name)) {
        found.add(entry.name.toUpperCase());
      }
    }
    return [...found].sort(comparePackCodes);
  } catch {
    return [];
  }
}

function looksLikeSims4InstallDir(dirPath: string): boolean {
  try {
    if (!fs.existsSync(dirPath)) return false;
    return (
      fs.existsSync(path.join(dirPath, 'Game')) ||
      fs.existsSync(path.join(dirPath, 'Data')) ||
      fs.existsSync(path.join(dirPath, 'Contents', 'Data')) ||
      /the\s+sims\s+4(?:\s+packs)?(?:\.app)?$/i.test(path.basename(dirPath))
    );
  } catch {
    return false;
  }
}

/**
 * Scan a Sims 4 game installation directory (Windows EA App / Origin / Steam / Epic or macOS
 * "The Sims 4.app" / "The Sims 4 Packs") for installed EP## / GP## / SP## DLC folders.
 */
export function scanDirectoryForPackCodes(dirPath: string): {
  resolvedDir: string;
  packCodes: string[];
} {
  const direct = readPackDirsIn(dirPath);
  if (direct.length > 0) {
    return { resolvedDir: dirPath, packCodes: direct };
  }

  // Handle macOS "The Sims 4.app" -> sibling "The Sims 4 Packs" folder
  const base = path.basename(dirPath).toLowerCase();
  if (base === 'the sims 4.app') {
    const siblingPacks = path.join(path.dirname(dirPath), 'The Sims 4 Packs');
    const macPacks = readPackDirsIn(siblingPacks);
    if (macPacks.length > 0) {
      return { resolvedDir: siblingPacks, packCodes: macPacks };
    }
  }
  if (base === 'contents' && path.basename(path.dirname(dirPath)).toLowerCase() === 'the sims 4.app') {
    const siblingPacks = path.join(path.dirname(path.dirname(dirPath)), 'The Sims 4 Packs');
    const macPacks = readPackDirsIn(siblingPacks);
    if (macPacks.length > 0) {
      return { resolvedDir: siblingPacks, packCodes: macPacks };
    }
  }

  // If user accidentally picked "The Sims 4/Game" or "The Sims 4/Game/Bin", check parent dirs
  let parent = path.dirname(dirPath);
  for (let i = 0; i < 2; i++) {
    if (!parent || parent === dirPath) break;
    const parentPacks = readPackDirsIn(parent);
    if (parentPacks.length > 0) {
      return { resolvedDir: parent, packCodes: parentPacks };
    }
    const nextParent = path.dirname(parent);
    if (nextParent === parent) break;
    parent = nextParent;
  }

  return { resolvedDir: dirPath, packCodes: [] };
}

export function getDefaultSims4InstallCandidates(
  platform: NodeJS.Platform = process.platform,
  homeDir = os.homedir()
): string[] {
  if (platform === 'win32') {
    return [
      'C:\\Program Files\\EA Games\\The Sims 4',
      'C:\\Program Files (x86)\\Origin Games\\The Sims 4',
      'C:\\Program Files\\Origin Games\\The Sims 4',
      'C:\\Program Files (x86)\\Steam\\steamapps\\common\\The Sims 4',
      'C:\\Program Files\\Steam\\steamapps\\common\\The Sims 4',
      'C:\\Program Files\\Epic Games\\The Sims 4',
      'D:\\EA Games\\The Sims 4',
      'D:\\Games\\The Sims 4',
      'D:\\SteamLibrary\\steamapps\\common\\The Sims 4',
      'E:\\EA Games\\The Sims 4',
      'E:\\Games\\The Sims 4',
      'E:\\SteamLibrary\\steamapps\\common\\The Sims 4',
    ];
  }
  if (platform === 'darwin') {
    return [
      '/Applications/The Sims 4 Packs',
      '/Applications/The Sims 4.app',
      path.join(homeDir, 'Applications', 'The Sims 4 Packs'),
      path.join(homeDir, 'Applications', 'The Sims 4.app'),
    ];
  }
  return [
    path.join(homeDir, '.local', 'share', 'Steam', 'steamapps', 'common', 'The Sims 4'),
    path.join(homeDir, '.steam', 'steam', 'steamapps', 'common', 'The Sims 4'),
  ];
}

export function detectInstalledSims4Packs(
  customInstallDir?: string | null,
  candidatesOverride?: string[]
): DetectPacksResult {
  const searchedPaths: string[] = [];
  const trimmedCustom = customInstallDir?.trim() || null;

  const candidates = trimmedCustom
    ? [trimmedCustom]
    : (candidatesOverride ?? getDefaultSims4InstallCandidates());

  let existingBaseDir: string | null = null;

  for (const candidate of candidates) {
    searchedPaths.push(candidate);
    if (!fs.existsSync(candidate)) continue;

    const { resolvedDir, packCodes } = scanDirectoryForPackCodes(candidate);
    if (packCodes.length > 0) {
      const discoveredPacks: DiscoveredPackRecord[] = [];
      for (const code of packCodes) {
        const displayName = readPackDisplayNameFromInstallDir(resolvedDir, code);
        if (displayName) {
          discoveredPacks.push({ code, name: displayName });
        }
      }
      return {
        installDir: resolvedDir,
        detectedPackCodes: packCodes,
        discoveredPacks,
        searchedPaths,
        message: `Detected ${packCodes.length} installed Sims 4 pack${packCodes.length === 1 ? '' : 's'} in ${resolvedDir}.`,
      };
    }

    if (!existingBaseDir && looksLikeSims4InstallDir(candidate)) {
      existingBaseDir = candidate;
    }
  }

  if (existingBaseDir) {
    return {
      installDir: existingBaseDir,
      detectedPackCodes: [],
      searchedPaths,
      message: `Found Sims 4 install folder (${existingBaseDir}), but no EP/GP/SP DLC folders were inside (Base Game only, or packs live in another folder).`,
    };
  }

  return {
    installDir: null,
    detectedPackCodes: [],
    searchedPaths,
    message: trimmedCustom
      ? `No EP/GP/SP pack folders were found in ${trimmedCustom}.`
      : 'Could not automatically locate your Sims 4 game install folder. Click "Pick Game Install Folder…" to point Plumbob Vault at it, or check your packs manually below.',
  };
}
