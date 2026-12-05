import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type { ConflictGroup, ModFileRecord } from '../shared/types';

/**
 * Common boilerplate/utility modules legitimately bundled by many independent Sims 4 script mods.
 * Identical copies of these are marked as harmless shared resources rather than real overrides.
 */
const SHARED_SCRIPT_HELPERS = new Set([
  '__init__',
  'injector',
  'scumbumbo_injector',
  'tuning_injector',
  'xml_injector',
  'common_injector',
  'lot51_injector',
  'publicunlock',
  'public_unlock',
  'six',
  'enum',
  'typing',
  'typing_extensions',
]);

/** Creator Patreon/public-release announcement shims that are harmless across versions */
const HARMLESS_CREATOR_SHIMS = new Set(['publicunlock', 'public_unlock']);

interface ScriptModuleHit {
  file: ModFileRecord;
  displayPath: string;
  payloadHash: string;
}

function normalizeScriptModuleKey(entryName: string): { key: string; displayPath: string } | null {
  const clean = entryName.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.startsWith('__MACOSX/') || clean.includes('/__MACOSX/')) return null;
  if (!/\.(pyc|py)$/i.test(clean)) return null;
  const noExt = clean.replace(/\.(pyc|py)$/i, '');
  // Normalize __pycache__/mod.cpython-37 -> mod
  const withoutPycache = noExt.replace(/(?:^|\/)__pycache__\/([^/]+?)(?:\.cpython-\d+)?$/i, (_, m: string) =>
    noExt.includes('/__pycache__/') ? `/${m}` : m
  );
  const key = withoutPycache.replace(/^\/+/, '').toLowerCase();
  if (!key) return null;
  return { key, displayPath: clean };
}

function hashScriptEntryPayload(entryName: string, data: Buffer): string {
  // Python 3.7+ .pyc files start with a 16-byte header (magic + bitfield + compile timestamp + source size).
  // Skipping the 16-byte header ensures identical code compiled at different times hashes identically!
  const body =
    /\.pyc$/i.test(entryName) && data.length > 16 ? data.subarray(16) : data;
  return crypto.createHash('sha256').update(body).digest('hex');
}

function isSharedHelperModule(moduleKey: string): boolean {
  if (SHARED_SCRIPT_HELPERS.has(moduleKey)) return true;
  if (moduleKey.endsWith('/__init__')) return true;
  const base = moduleKey.split('/').pop() ?? moduleKey;
  return (
    base === 'injector' ||
    base === 'scumbumbo_injector' ||
    HARMLESS_CREATOR_SHIMS.has(base)
  );
}

function isHarmlessCreatorShim(moduleKey: string): boolean {
  const base = moduleKey.split('/').pop() ?? moduleKey;
  return HARMLESS_CREATOR_SHIMS.has(moduleKey) || HARMLESS_CREATOR_SHIMS.has(base);
}

/**
 * Scan active .ts4script files (standard ZIP archives of compiled Python modules) for colliding
 * Python module paths — catching mutually exclusive script variants (e.g. Base vs. NoPerk variant)
 * and accidental duplicate script mod versions installed side by side.
 */
export function analyzeScriptConflicts(
  modsDir: string,
  activeScripts: ModFileRecord[]
): ConflictGroup[] {
  if (activeScripts.length < 2) return [];

  const byModule = new Map<string, ScriptModuleHit[]>();
  const modulesByFileId = new Map<number, Set<string>>();

  for (const scriptFile of activeScripts) {
    const absPath = path.join(modsDir, scriptFile.relPath);
    if (!fs.existsSync(absPath)) continue;

    let zip: AdmZip;
    try {
      zip = new AdmZip(absPath);
    } catch {
      continue;
    }

    const seenInFile = new Set<string>();
    for (const entry of zip.getEntries()) {
      if (entry.isDirectory) continue;
      const norm = normalizeScriptModuleKey(entry.entryName);
      if (!norm) continue;
      if (seenInFile.has(norm.key)) continue;
      seenInFile.add(norm.key);

      let data: Buffer;
      try {
        data = entry.getData();
      } catch {
        continue;
      }

      const payloadHash = hashScriptEntryPayload(entry.entryName, data);
      const list = byModule.get(norm.key) ?? [];
      list.push({
        file: scriptFile,
        displayPath: norm.displayPath,
        payloadHash,
      });
      byModule.set(norm.key, list);
    }
    modulesByFileId.set(scriptFile.id, seenInFile);
  }

  // Collapse multi-module collisions between the exact same set of .ts4script files into one crisp entry
  const groupedByFileSet = new Map<
    string,
    {
      files: ModFileRecord[];
      modules: Array<{
        key: string;
        displayPath: string;
        isOverride: boolean;
        isHelper: boolean;
      }>;
    }
  >();

  for (const [moduleKey, hits] of byModule.entries()) {
    if (hits.length < 2) continue;

    const distinctHashes = new Set(hits.map((h) => h.payloadHash));
    const helper = isSharedHelperModule(moduleKey);
    const creatorShim = isHarmlessCreatorShim(moduleKey);

    // Structural shared-helper check: if bytecode is 100% identical AND every participating
    // .ts4script archive also has its own distinct non-colliding primary module(s), this is a
    // shared creator utility library bundled across unrelated mods — NOT a duplicate/variant mod!
    const everyArchiveHasOwnPrimaryModule =
      distinctHashes.size === 1 &&
      hits.every((h) => {
        const fileMods = modulesByFileId.get(h.file.id);
        if (!fileMods) return false;
        for (const m of fileMods) {
          if ((byModule.get(m)?.length ?? 0) === 1 && !isSharedHelperModule(m)) {
            return true;
          }
        }
        return false;
      });

    const isSharedUtility =
      creatorShim || (helper && distinctHashes.size === 1) || everyArchiveHasOwnPrimaryModule;
    const isOverride = !isSharedUtility;

    const sortedFiles = [...hits]
      .map((h) => h.file)
      .sort((a, b) => a.relPath.localeCompare(b.relPath, undefined, { sensitivity: 'base' }));
    const setKey = `${isOverride ? 'O' : 'S'}:${sortedFiles.map((f) => f.id).join(',')}`;

    const bucket = groupedByFileSet.get(setKey) ?? { files: sortedFiles, modules: [] };
    bucket.modules.push({
      key: moduleKey,
      displayPath: hits[0].displayPath,
      isOverride,
      isHelper: helper,
    });
    groupedByFileSet.set(setKey, bucket);
  }

  const groups: ConflictGroup[] = [];
  for (const bucket of groupedByFileSet.values()) {
    // Prefer non-helper modules as the primary display key
    bucket.modules.sort((a, b) => {
      if (a.isHelper !== b.isHelper) return a.isHelper ? 1 : -1;
      return a.key.localeCompare(b.key);
    });
    const primary = bucket.modules[0];
    const extraCount = bucket.modules.length - 1;
    const conflictKind = bucket.modules.some((m) => m.isOverride) ? 'override' : 'identical_shared';

    const folderSet = new Set(bucket.files.map((f) => f.folderRelPath.toLowerCase()));
    const sameFolder = folderSet.size === 1;

    // Sims 4 loads .ts4script files alphabetically; the last path overrides earlier sys.modules definitions
    const winner = bucket.files[bucket.files.length - 1];
    const moduleLabel =
      extraCount > 0 ? `${primary.displayPath} (+${extraCount} more)` : primary.displayPath;

    let hint: string;
    if (conflictKind === 'identical_shared') {
      hint = `Shared Python helper module (${moduleLabel}) bundled identically across multiple script mods — safe to leave enabled.`;
    } else if (sameFolder) {
      hint = `Mutually exclusive .ts4script variants or duplicate script versions sharing "${moduleLabel}" in the same folder — keep only one ON and disable (*OFF) the other.`;
    } else {
      hint = `Multiple active .ts4script files define the same Python module "${moduleLabel}" — disable (*OFF) or remove the conflicting copy.`;
    }

    groups.push({
      resourceKey: `SCRIPT:${primary.key}`,
      typeHex: 'SCRIPT',
      typeName: 'Python Script Module (.ts4script)',
      conflictKind,
      sameFolder,
      hint,
      winnerFileId: winner.id,
      files: bucket.files.map((f) => ({
        fileId: f.id,
        relPath: f.relPath,
        isDisabled: f.isDisabled,
        isLoadOrderWinner: f.id === winner.id,
      })),
    });
  }

  groups.sort((a, b) => {
    if (a.conflictKind !== b.conflictKind) return a.conflictKind === 'override' ? -1 : 1;
    return b.files.length - a.files.length || a.resourceKey.localeCompare(b.resourceKey);
  });

  return groups;
}
