import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { GameCacheItem, GameCacheReport } from '../shared/types';
import { clearLocalThumbCacheIndex } from './dbpf';

/**
 * Strictly allowlisted Sims 4 cache files and directories that are 100% safe to clear
 * after adding, updating, or disabling mods. Never touches saves/, Tray/, Mods/, or Options.ini.
 */
const SAFE_CACHE_SPECS: Array<{
  id: string;
  label: string;
  description: string;
  relPath: string;
  isDir: boolean;
}> = [
  {
    id: 'localthumbcache',
    label: 'localthumbcache.package',
    description: 'Cached CAS, Build/Buy, and mod thumbnails (rebuilt cleanly by The Sims 4 on launch).',
    relPath: 'localthumbcache.package',
    isDir: false,
  },
  {
    id: 'avatarcache',
    label: 'avatarcache.package',
    description: 'Cached Sim & Gallery profile avatars.',
    relPath: 'avatarcache.package',
    isDir: false,
  },
  {
    id: 'cache_dir',
    label: 'cache/',
    description: 'Temporary game image & web cache files.',
    relPath: 'cache',
    isDir: true,
  },
  {
    id: 'cachestr_dir',
    label: 'cachestr/',
    description: 'Spotlight and gallery string cache.',
    relPath: 'cachestr',
    isDir: true,
  },
  {
    id: 'onlinethumbnailcache_dir',
    label: 'onlinethumbnailcache/',
    description: 'Gallery online thumbnail cache.',
    relPath: 'onlinethumbnailcache',
    isDir: true,
  },
];

const EXCEPTION_LOG_RE = /^(lastException|lastUIException|lastCrash).*\.txt$/i;

function computeDirStats(dirPath: string): { fileCount: number; sizeBytes: number } {
  let fileCount = 0;
  let sizeBytes = 0;

  function walk(current: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        try {
          const stat = fs.statSync(full);
          fileCount += 1;
          sizeBytes += stat.size;
        } catch {
          // ignore unreadable
        }
      }
    }
  }

  walk(dirPath);
  return { fileCount, sizeBytes };
}

/**
 * Resolve the user's Sims 4 user-data directory (where localthumbcache.package lives).
 */
export function resolveGameDataDir(
  configuredGameDataDir: string | null,
  modsDir: string | null
): string | null {
  if (configuredGameDataDir && fs.existsSync(configuredGameDataDir)) {
    return configuredGameDataDir;
  }

  if (modsDir) {
    const parent = path.dirname(modsDir);
    if (
      fs.existsSync(parent) &&
      (path.basename(parent).toLowerCase() === 'the sims 4' ||
        fs.existsSync(path.join(parent, 'localthumbcache.package')) ||
        fs.existsSync(path.join(parent, 'Options.ini')) ||
        fs.existsSync(path.join(parent, 'saves')))
    ) {
      return parent;
    }
  }

  const defaultDir = path.join(os.homedir(), 'Documents', 'Electronic Arts', 'The Sims 4');
  if (fs.existsSync(defaultDir)) {
    return defaultDir;
  }

  return null;
}

/**
 * Inspect safe-to-clean Sims 4 cache targets and optional lastException*.txt logs.
 */
export function inspectGameCache(gameDataDir: string | null): GameCacheReport {
  if (!gameDataDir || !fs.existsSync(gameDataDir)) {
    return {
      gameDataDir: null,
      items: [],
      totalCacheBytes: 0,
      totalExceptionBytes: 0,
    };
  }

  const items: GameCacheItem[] = [];
  let totalCacheBytes = 0;
  let totalExceptionBytes = 0;

  for (const spec of SAFE_CACHE_SPECS) {
    const absPath = path.join(gameDataDir, spec.relPath);
    if (!fs.existsSync(absPath)) {
      items.push({
        id: spec.id,
        label: spec.label,
        description: spec.description,
        relPath: spec.relPath,
        absPath,
        kind: 'cache',
        fileCount: 0,
        sizeBytes: 0,
        exists: false,
      });
      continue;
    }

    try {
      const stat = fs.statSync(absPath);
      if (spec.isDir && stat.isDirectory()) {
        const stats = computeDirStats(absPath);
        totalCacheBytes += stats.sizeBytes;
        items.push({
          id: spec.id,
          label: spec.label,
          description: spec.description,
          relPath: spec.relPath,
          absPath,
          kind: 'cache',
          fileCount: stats.fileCount,
          sizeBytes: stats.sizeBytes,
          exists: stats.fileCount > 0,
        });
      } else if (!spec.isDir && stat.isFile()) {
        totalCacheBytes += stat.size;
        items.push({
          id: spec.id,
          label: spec.label,
          description: spec.description,
          relPath: spec.relPath,
          absPath,
          kind: 'cache',
          fileCount: 1,
          sizeBytes: stat.size,
          exists: true,
        });
      }
    } catch {
      // ignore unreadable entry
    }
  }

  // Scan top-level lastException*.txt / lastUIException*.txt logs
  try {
    const rootEntries = fs.readdirSync(gameDataDir, { withFileTypes: true });
    for (const entry of rootEntries) {
      if (!entry.isFile() || !EXCEPTION_LOG_RE.test(entry.name)) continue;
      const absPath = path.join(gameDataDir, entry.name);
      const stat = fs.statSync(absPath);
      totalExceptionBytes += stat.size;
      items.push({
        id: `log:${entry.name}`,
        label: entry.name,
        description: 'Sims 4 script/UI exception crash log.',
        relPath: entry.name,
        absPath,
        kind: 'exception_log',
        fileCount: 1,
        sizeBytes: stat.size,
        exists: true,
      });
    }
  } catch {
    // ignore
  }

  return {
    gameDataDir,
    items,
    totalCacheBytes,
    totalExceptionBytes,
  };
}

/**
 * Safely clean allowlisted Sims 4 cache files (and optional exception logs) by sending them
 * to the OS Recycle Bin via `trashFn`. Never touches saves/, Tray/, Mods/, or Options.ini.
 */
export async function cleanGameCache(
  gameDataDir: string | null,
  options: { includeExceptionLogs: boolean },
  trashFn: (absPath: string) => Promise<void>
): Promise<{ removedCount: number; freedBytes: number; report: GameCacheReport }> {
  const before = inspectGameCache(gameDataDir);
  if (!before.gameDataDir) {
    return { removedCount: 0, freedBytes: 0, report: before };
  }

  let removedCount = 0;
  let freedBytes = 0;

  for (const item of before.items) {
    if (!item.exists) continue;
    if (item.kind === 'exception_log' && !options.includeExceptionLogs) continue;

    // For cache directories, trash their child files/subfolders so the directory itself remains cleanly intact
    const isCacheDir =
      item.id === 'cache_dir' ||
      item.id === 'cachestr_dir' ||
      item.id === 'onlinethumbnailcache_dir';

    if (isCacheDir && fs.existsSync(item.absPath) && fs.statSync(item.absPath).isDirectory()) {
      const children = fs.readdirSync(item.absPath);
      for (const child of children) {
        const childAbs = path.join(item.absPath, child);
        if (fs.existsSync(childAbs)) {
          await trashFn(childAbs);
        }
      }
      removedCount += item.fileCount;
      freedBytes += item.sizeBytes;
    } else if (fs.existsSync(item.absPath)) {
      await trashFn(item.absPath);
      removedCount += 1;
      freedBytes += item.sizeBytes;
    }
  }

  clearLocalThumbCacheIndex();

  const after = inspectGameCache(before.gameDataDir);
  return { removedCount, freedBytes, report: after };
}
