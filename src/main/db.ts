import fs from 'node:fs';
import path from 'node:path';
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import type {
  AdShieldMode,
  AppSettings,
  BrowserCatalogItem,
  CachedReportKind,
  CachedReportsBundle,
  CreatorCatalogCacheRecord,
  CreatorCatalogLink,
  CreatorCollectionRecord,
  DependencyCheckReport,
  DirectDownloadStatus,
  DiscoveredPackRecord,
  DismissedConflictRecord,
  ExceptionScanResult,
  HealthReport,
  ModCategory,
  ModFileRecord,
  ModProfileRecord,
  ModRequirement,
  OwnershipMode,
  PatreonCollectionLink,
  SourceSite,
  TrackedModRecord,
  TrackModInput,
  TrayInspectReport,
  TroubleshootRoundRecord,
  TroubleshootSessionRecord,
  UpdateDiffSummary,
  UpdateHistoryRecord,
  UpdateStatus,
  WindowBoundsState,
} from '../shared/types';
import {
  detectSourceSite,
  isValidModDependencyName,
  normalizeAuthorKey,
  sanitizeModDependencyName,
} from '../shared/normalize';
import { APP_VERSION } from '../shared/version';

const MAX_PRE_UPGRADE_DB_BACKUPS = 5;

let sqlJsPromise: Promise<SqlJsStatic> | null = null;

function normalizeVaultDir(dir: string | null | undefined): string {
  if (!dir || !dir.trim()) return '';
  return path.resolve(dir).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function getSqlJs(): Promise<SqlJsStatic> {
  if (!sqlJsPromise) {
    sqlJsPromise = initSqlJs({
      locateFile: (file: string) => {
        // Resolve sql-wasm.wasm reliably in dev, tests, and packaged ASAR Electron builds
        const toUnpacked = (p: string) => p.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1');
        const rawCandidates = [
          path.join(__dirname, file),
          path.join(__dirname, '..', 'node_modules', 'sql.js', 'dist', file),
          path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', file),
        ];
        const candidates = rawCandidates.flatMap((c) => [toUnpacked(c), c]);
        for (const candidate of candidates) {
          if (fs.existsSync(candidate)) return candidate;
        }
        return toUnpacked(require.resolve(`sql.js/dist/${file}`));
      },
    });
  }
  return sqlJsPromise;
}

export class AppDatabase {
  private db: Database;
  private dbPath: string;
  private dirty = false;
  private closed = false;

  private constructor(db: Database, dbPath: string) {
    this.db = db;
    this.dbPath = dbPath;
  }

  static async open(dbPath: string, currentVersion = APP_VERSION): Promise<AppDatabase> {
    const SQL = await getSqlJs();
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });

    const existedOnDisk = fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0;
    let db: Database;
    if (existedOnDisk) {
      const fileBytes = fs.readFileSync(dbPath);
      db = new SQL.Database(fileBytes);
    } else {
      db = new SQL.Database();
    }

    const instance = new AppDatabase(db, dbPath);

    // Automatically snapshot plumbob-vault.sqlite before running migrations on an app version upgrade
    if (existedOnDisk && currentVersion) {
      instance.backupBeforeUpgradeIfNeeded(currentVersion);
    }

    instance.migrate();
    if (currentVersion) {
      instance.recordAppVersion(currentVersion);
    }
    instance.save();
    return instance;
  }

  private backupBeforeUpgradeIfNeeded(currentVersion: string): void {
    try {
      let prevVersion: string | null = null;
      try {
        const row = this.queryOne<{ value: string }>(
          "SELECT value FROM settings WHERE key = 'lastAppVersion'"
        );
        prevVersion = row?.value?.trim() || null;
      } catch {
        // Legacy DB before settings table existed
        prevVersion = null;
      }

      if (prevVersion === currentVersion) return;

      const backupsDir = path.join(path.dirname(this.dbPath), 'db-backups');
      fs.mkdirSync(backupsDir, { recursive: true });
      const safeFrom = (prevVersion || 'legacy').replace(/[^a-z0-9._-]+/gi, '_');
      const safeTo = currentVersion.replace(/[^a-z0-9._-]+/gi, '_');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupName = `plumbob-vault-v${safeFrom}-to-v${safeTo}-${stamp}.sqlite`;
      fs.copyFileSync(this.dbPath, path.join(backupsDir, backupName));

      // Keep only the most recent rolling backups so disk usage stays tiny
      const existing = fs
        .readdirSync(backupsDir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.sqlite'))
        .map((e) => {
          const full = path.join(backupsDir, e.name);
          const stat = fs.statSync(full);
          return { full, mtimeMs: stat.mtimeMs, name: e.name };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));

      for (const stale of existing.slice(MAX_PRE_UPGRADE_DB_BACKUPS)) {
        try {
          fs.unlinkSync(stale.full);
        } catch {
          // ignore cleanup failure
        }
      }
    } catch {
      // Never block app startup if backup directory is read-only
    }
  }

  private recordAppVersion(currentVersion: string): void {
    const row = this.queryOne<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'lastAppVersion'"
    );
    if (row?.value === currentVersion) return;
    this.execute(
      'INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      ['lastAppVersion', currentVersion]
    );
  }

  private migrate(): void {
    this.db.run(`
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tracked_mods (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        vault_dir TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL,
        author TEXT NOT NULL DEFAULT '',
        install_rel_dir TEXT NOT NULL,
        ownership_mode TEXT NOT NULL DEFAULT 'folder',
        source_site TEXT NOT NULL DEFAULT 'generic',
        source_url TEXT NOT NULL DEFAULT '',
        source_external_id TEXT,
        source_file_pattern TEXT,
        installed_version TEXT,
        remote_version TEXT,
        remote_updated_at TEXT,
        acknowledged_remote_updated_at TEXT,
        last_checked_at TEXT,
        update_status TEXT NOT NULL DEFAULT 'unknown',
        direct_download_status TEXT NOT NULL DEFAULT 'unknown',
        is_paywalled INTEGER NOT NULL DEFAULT 0,
        ignore_while_paywalled INTEGER NOT NULL DEFAULT 0,
        last_archive_path TEXT,
        last_error TEXT,
        is_disabled INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT '',
        dependencies_json TEXT NOT NULL DEFAULT '[]'
      );

      CREATE TABLE IF NOT EXISTS mod_files (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        vault_dir TEXT NOT NULL DEFAULT '',
        tracked_mod_id INTEGER REFERENCES tracked_mods(id) ON DELETE SET NULL,
        rel_path TEXT NOT NULL,
        active_rel_path TEXT NOT NULL,
        file_name TEXT NOT NULL,
        canonical_name TEXT NOT NULL,
        folder_rel_path TEXT NOT NULL,
        file_type TEXT NOT NULL,
        is_disabled INTEGER NOT NULL DEFAULT 0,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        sha256 TEXT,
        mtime_ms INTEGER NOT NULL DEFAULT 0,
        depth INTEGER NOT NULL DEFAULT 0,
        depth_exceeded INTEGER NOT NULL DEFAULT 0,
        dbpf_fingerprint_json TEXT NOT NULL DEFAULT '[]',
        cf_fingerprint INTEGER,
        detected_category TEXT,
        category_override TEXT,
        UNIQUE(vault_dir, rel_path)
      );

      CREATE INDEX IF NOT EXISTS idx_mod_files_tracked ON mod_files(tracked_mod_id);
      CREATE INDEX IF NOT EXISTS idx_mod_files_active_path ON mod_files(active_rel_path);
      CREATE INDEX IF NOT EXISTS idx_mod_files_folder ON mod_files(folder_rel_path);

      CREATE TABLE IF NOT EXISTS update_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tracked_mod_id INTEGER NOT NULL REFERENCES tracked_mods(id) ON DELETE CASCADE,
        from_version TEXT,
        to_version TEXT,
        applied_at TEXT NOT NULL,
        backup_dir TEXT NOT NULL,
        summary_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS thumbnail_cache (
        active_rel_path TEXT PRIMARY KEY,
        mtime_ms INTEGER NOT NULL,
        size_bytes INTEGER NOT NULL,
        thumb_path TEXT
      );

      CREATE TABLE IF NOT EXISTS mod_profiles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        vault_dir TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        disabled_paths_json TEXT NOT NULL DEFAULT '[]',
        enabled_paths_json TEXT NOT NULL DEFAULT '[]',
        enabled_count INTEGER NOT NULL DEFAULT 0,
        disabled_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_applied_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_mod_profiles_vault ON mod_profiles(vault_dir);

      CREATE TABLE IF NOT EXISTS troubleshoot_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        vault_dir TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        scope_label TEXT NOT NULL DEFAULT 'All Enabled Mods',
        baseline_disabled_json TEXT NOT NULL DEFAULT '[]',
        suspects_json TEXT NOT NULL DEFAULT '[]',
        cleared_json TEXT NOT NULL DEFAULT '[]',
        active_half_json TEXT NOT NULL DEFAULT '[]',
        parked_half_json TEXT NOT NULL DEFAULT '[]',
        round_number INTEGER NOT NULL DEFAULT 1,
        history_json TEXT NOT NULL DEFAULT '[]',
        culprit_path TEXT,
        started_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_troubleshoot_vault ON troubleshoot_sessions(vault_dir);

      CREATE TABLE IF NOT EXISTS dismissed_conflicts (
        vault_dir TEXT NOT NULL DEFAULT '',
        resource_key TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        dismissed_at TEXT NOT NULL,
        PRIMARY KEY (vault_dir, resource_key)
      );

      CREATE TABLE IF NOT EXISTS creator_collections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        vault_dir TEXT NOT NULL DEFAULT '',
        author_key TEXT NOT NULL,
        author_name TEXT NOT NULL,
        catalog_url TEXT NOT NULL DEFAULT '',
        catalog_urls_json TEXT NOT NULL DEFAULT '[]',
        platform TEXT NOT NULL DEFAULT 'generic',
        notes TEXT NOT NULL DEFAULT '',
        ignored_items_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL,
        UNIQUE(vault_dir, author_key)
      );

      CREATE INDEX IF NOT EXISTS idx_creator_collections_vault ON creator_collections(vault_dir);

      CREATE TABLE IF NOT EXISTS cached_reports (
        vault_dir TEXT NOT NULL DEFAULT '',
        report_kind TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        scanned_at TEXT NOT NULL,
        PRIMARY KEY (vault_dir, report_kind)
      );

      CREATE TABLE IF NOT EXISTS creator_catalog_cache (
        vault_dir TEXT NOT NULL DEFAULT '',
        author_key TEXT NOT NULL,
        author_name TEXT NOT NULL,
        origin_url TEXT NOT NULL DEFAULT '',
        origin_host TEXT NOT NULL DEFAULT '',
        items_json TEXT NOT NULL DEFAULT '[]',
        pages_scanned INTEGER NOT NULL DEFAULT 1,
        next_page_url TEXT,
        patreon_posts_url TEXT,
        patreon_collections_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL,
        PRIMARY KEY (vault_dir, author_key)
      );

      CREATE TABLE IF NOT EXISTS dismissed_advisories (
        vault_dir TEXT NOT NULL DEFAULT '',
        advisory_id TEXT NOT NULL,
        dismissed_at TEXT NOT NULL,
        PRIMARY KEY (vault_dir, advisory_id)
      );
    `);

    // Idempotent schema migrations for existing databases
    const trackedCols = new Set(
      this.queryAll<{ name: string }>('PRAGMA table_info(tracked_mods)').map((c) => c.name)
    );
    if (!trackedCols.has('vault_dir')) {
      this.db.run("ALTER TABLE tracked_mods ADD COLUMN vault_dir TEXT NOT NULL DEFAULT ''");
    }
    if (!trackedCols.has('direct_download_status')) {
      this.db.run(
        "ALTER TABLE tracked_mods ADD COLUMN direct_download_status TEXT NOT NULL DEFAULT 'unknown'"
      );
    }
    if (!trackedCols.has('source_file_pattern')) {
      this.db.run('ALTER TABLE tracked_mods ADD COLUMN source_file_pattern TEXT');
    }
    if (!trackedCols.has('acknowledged_remote_updated_at')) {
      this.db.run('ALTER TABLE tracked_mods ADD COLUMN acknowledged_remote_updated_at TEXT');
    }
    if (!trackedCols.has('is_paywalled')) {
      this.db.run('ALTER TABLE tracked_mods ADD COLUMN is_paywalled INTEGER NOT NULL DEFAULT 0');
    }
    if (!trackedCols.has('ignore_while_paywalled')) {
      this.db.run(
        'ALTER TABLE tracked_mods ADD COLUMN ignore_while_paywalled INTEGER NOT NULL DEFAULT 0'
      );
    }
    if (!trackedCols.has('last_archive_path')) {
      this.db.run('ALTER TABLE tracked_mods ADD COLUMN last_archive_path TEXT');
    }
    if (!trackedCols.has('dependencies_json')) {
      this.db.run("ALTER TABLE tracked_mods ADD COLUMN dependencies_json TEXT NOT NULL DEFAULT '[]'");
    }
    const creatorCols = new Set(
      this.queryAll<{ name: string }>('PRAGMA table_info(creator_collections)').map((c) => c.name)
    );
    if (!creatorCols.has('catalog_urls_json')) {
      this.db.run(
        "ALTER TABLE creator_collections ADD COLUMN catalog_urls_json TEXT NOT NULL DEFAULT '[]'"
      );
    }
    // Idempotent cleanup of any previously scraped prose/JSON-LD noise inside dependencies_json
    try {
      const depRows = this.queryAll<{ id: number; dependencies_json: string }>(
        "SELECT id, dependencies_json FROM tracked_mods WHERE dependencies_json IS NOT NULL AND dependencies_json != '' AND dependencies_json != '[]'"
      );
      for (const row of depRows) {
        try {
          const parsed = JSON.parse(String(row.dependencies_json));
          if (!Array.isArray(parsed)) continue;
          const cleaned = parsed
            .filter(
              (d): d is { name: string; url?: string | null } =>
                Boolean(d) &&
                typeof d === 'object' &&
                typeof (d as { name?: unknown }).name === 'string' &&
                isValidModDependencyName((d as { name: string }).name, {
                  hasExplicitLink: Boolean((d as { url?: unknown }).url),
                })
            )
            .map((d) => ({
              name: sanitizeModDependencyName(d.name),
              url: d.url ? String(d.url).trim() : null,
            }));
          if (cleaned.length !== parsed.length) {
            this.db.run('UPDATE tracked_mods SET dependencies_json = ? WHERE id = ?', [
              JSON.stringify(cleaned),
              Number(row.id),
            ]);
          }
        } catch {
          // ignore malformed JSON
        }
      }
    } catch {
      // non-fatal during initial schema creation
    }
    // Migrate legacy default update URLs (private Gitea & personal GitHub) to the plumbob-vault org repository
    try {
      const repoRow = this.queryOne<{ value: string }>(
        "SELECT value FROM settings WHERE key = 'appUpdateRepoUrl'"
      );
      const normalizedRepo = repoRow?.value?.trim().toLowerCase().replace(/\/+$/, '') ?? '';
      if (
        normalizedRepo === 'https://git.trevorstocks.ca/faroegames/plumbob-vault' ||
        normalizedRepo === 'https://github.com/coldthief/plumbob-vault'
      ) {
        this.db.run("UPDATE settings SET value = ? WHERE key = 'appUpdateRepoUrl'", [
          'https://github.com/plumbob-vault/plumbob-vault',
        ]);
      }
    } catch {
      // non-fatal
    }

    // Upgrade any previously saved generic Patreon / Mod The Sims / SimFileShare / MediaFire / TSR URLs
    this.db.run(
      "UPDATE tracked_mods SET source_site = 'patreon' WHERE source_site = 'generic' AND lower(source_url) LIKE '%patreon.com%'"
    );
    this.db.run(
      "UPDATE tracked_mods SET source_site = 'modthesims' WHERE source_site = 'generic' AND (lower(source_url) LIKE '%modthesims.info%' OR lower(source_url) LIKE '%modthesims.com%')"
    );
    this.db.run(
      "UPDATE tracked_mods SET source_site = 'simfileshare' WHERE source_site = 'generic' AND lower(source_url) LIKE '%simfileshare.net%'"
    );
    this.db.run(
      "UPDATE tracked_mods SET source_site = 'mediafire' WHERE source_site = 'generic' AND lower(source_url) LIKE '%mediafire.com%'"
    );
    this.db.run(
      "UPDATE tracked_mods SET source_site = 'tsr' WHERE source_site = 'generic' AND lower(source_url) LIKE '%thesimsresource.com%'"
    );

    const modCols = new Set(
      this.queryAll<{ name: string }>('PRAGMA table_info(mod_files)').map((c) => c.name)
    );
    if (!modCols.has('detected_category')) {
      this.db.run('ALTER TABLE mod_files ADD COLUMN detected_category TEXT');
    }
    if (!modCols.has('category_override')) {
      this.db.run('ALTER TABLE mod_files ADD COLUMN category_override TEXT');
    }
    if (!modCols.has('cf_fingerprint')) {
      this.db.run('ALTER TABLE mod_files ADD COLUMN cf_fingerprint INTEGER');
    }

    // Upgrade legacy mod_files table (global UNIQUE(rel_path)) -> per-vault UNIQUE(vault_dir, rel_path)
    const activeVault = this.getActiveVaultKey();
    if (!modCols.has('vault_dir')) {
      this.db.run('PRAGMA foreign_keys = OFF');
      this.db.run(`
        CREATE TABLE mod_files_v2 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          vault_dir TEXT NOT NULL DEFAULT '',
          tracked_mod_id INTEGER REFERENCES tracked_mods(id) ON DELETE SET NULL,
          rel_path TEXT NOT NULL,
          active_rel_path TEXT NOT NULL,
          file_name TEXT NOT NULL,
          canonical_name TEXT NOT NULL,
          folder_rel_path TEXT NOT NULL,
          file_type TEXT NOT NULL,
          is_disabled INTEGER NOT NULL DEFAULT 0,
          size_bytes INTEGER NOT NULL DEFAULT 0,
          sha256 TEXT,
          mtime_ms INTEGER NOT NULL DEFAULT 0,
          depth INTEGER NOT NULL DEFAULT 0,
          depth_exceeded INTEGER NOT NULL DEFAULT 0,
          dbpf_fingerprint_json TEXT NOT NULL DEFAULT '[]',
          cf_fingerprint INTEGER,
          detected_category TEXT,
          category_override TEXT,
          UNIQUE(vault_dir, rel_path)
        );
      `);
      this.db.run(
        `
        INSERT INTO mod_files_v2 (
          id, vault_dir, tracked_mod_id, rel_path, active_rel_path, file_name, canonical_name,
          folder_rel_path, file_type, is_disabled, size_bytes, sha256, mtime_ms,
          depth, depth_exceeded, dbpf_fingerprint_json, cf_fingerprint, detected_category, category_override
        )
        SELECT
          id, ?, tracked_mod_id, rel_path, active_rel_path, file_name, canonical_name,
          folder_rel_path, file_type, is_disabled, size_bytes, sha256, mtime_ms,
          depth, depth_exceeded, dbpf_fingerprint_json, cf_fingerprint, detected_category, category_override
        FROM mod_files
      `,
        [activeVault]
      );
      this.db.run('DROP TABLE mod_files');
      this.db.run('ALTER TABLE mod_files_v2 RENAME TO mod_files');
      this.db.run('CREATE INDEX IF NOT EXISTS idx_mod_files_tracked ON mod_files(tracked_mod_id)');
      this.db.run(
        'CREATE INDEX IF NOT EXISTS idx_mod_files_active_path ON mod_files(active_rel_path)'
      );
      this.db.run('CREATE INDEX IF NOT EXISTS idx_mod_files_folder ON mod_files(folder_rel_path)');
      this.db.run('PRAGMA foreign_keys = ON');
    }

    this.db.run('CREATE INDEX IF NOT EXISTS idx_tracked_mods_vault ON tracked_mods(vault_dir)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_mod_files_vault ON mod_files(vault_dir)');

    // Backfill legacy unscoped tracked_mods (vault_dir = '') cleanly into sandbox vs active vault
    const unscopedCount = this.queryOne<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM tracked_mods WHERE vault_dir = ''"
    );
    if (unscopedCount && Number(unscopedCount.cnt) > 0) {
      const settings = this.getSettings();
      const defaultSandbox = path.join(path.dirname(this.dbPath), 'sandbox', 'Sandbox_Mods');
      const sandboxVault = normalizeVaultDir(
        settings.sandboxModsDir || (fs.existsSync(defaultSandbox) ? defaultSandbox : '')
      );
      if (sandboxVault) {
        this.db.run(
          `
          UPDATE tracked_mods
          SET vault_dir = ?
          WHERE vault_dir = ''
            AND (
              notes LIKE '%ExtraVisuals.packageOFF should stay disabled%'
              OR notes LIKE '%LoversLab animation pack. SoloPack is disabled%'
              OR notes LIKE '%Manifest-owned inside shared LittleMsSam/%'
            )
        `,
          [sandboxVault]
        );
      }
      if (activeVault) {
        this.db.run("UPDATE tracked_mods SET vault_dir = ? WHERE vault_dir = ''", [activeVault]);
      }
      // Unlink any mod_files accidentally pointing at a tracked_mod in a different vault
      this.db.run(`
        UPDATE mod_files
        SET tracked_mod_id = NULL
        WHERE tracked_mod_id IS NOT NULL
          AND tracked_mod_id IN (
            SELECT tm.id FROM tracked_mods tm WHERE tm.vault_dir != mod_files.vault_dir
          )
      `);
    }

    this.dirty = true;
  }

  private getActiveVaultKey(): string {
    const row = this.queryOne<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'modsDir'"
    );
    return normalizeVaultDir(row?.value || '');
  }

  isClosed(): boolean {
    return this.closed;
  }

  save(): void {
    if (this.closed) return;
    if (!this.dirty && fs.existsSync(this.dbPath)) return;
    const data = this.db.export();
    const tmpPath = `${this.dbPath}.tmp`;
    fs.writeFileSync(tmpPath, Buffer.from(data));
    fs.renameSync(tmpPath, this.dbPath);
    this.dirty = false;
  }

  close(): void {
    if (this.closed) return;
    try {
      this.save();
    } finally {
      this.closed = true;
      this.db.close();
    }
  }

  private queryAll<T extends Record<string, unknown>>(
    sql: string,
    params: (string | number | null)[] = []
  ): T[] {
    const stmt = this.db.prepare(sql);
    stmt.bind(params);
    const rows: T[] = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject() as T);
    }
    stmt.free();
    return rows;
  }

  private queryOne<T extends Record<string, unknown>>(
    sql: string,
    params: (string | number | null)[] = []
  ): T | null {
    const rows = this.queryAll<T>(sql, params);
    return rows.length > 0 ? rows[0] : null;
  }

  private execute(sql: string, params: (string | number | null)[] = []): number {
    this.db.run(sql, params);
    this.dirty = true;
    const idRow = this.queryOne<{ id: number }>('SELECT last_insert_rowid() as id');
    return idRow ? Number(idRow.id) : 0;
  }

  private executeFast(sql: string, params: (string | number | null)[] = []): void {
    this.db.run(sql, params);
    this.dirty = true;
  }

  private runInTransaction(fn: () => void): void {
    this.db.run('BEGIN TRANSACTION');
    try {
      fn();
      this.db.run('COMMIT');
    } catch (err) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  // -------------------- Settings --------------------

  getWindowBounds(): WindowBoundsState | null {
    const row = this.queryOne<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'windowBounds'"
    );
    if (!row?.value) return null;
    try {
      const parsed = JSON.parse(row.value) as Partial<WindowBoundsState>;
      if (
        typeof parsed.width === 'number' &&
        typeof parsed.height === 'number' &&
        parsed.width >= 600 &&
        parsed.height >= 400
      ) {
        return {
          width: Math.round(parsed.width),
          height: Math.round(parsed.height),
          x: typeof parsed.x === 'number' ? Math.round(parsed.x) : undefined,
          y: typeof parsed.y === 'number' ? Math.round(parsed.y) : undefined,
          isMaximized: Boolean(parsed.isMaximized),
        };
      }
    } catch {
      // ignore corrupted bounds JSON
    }
    return null;
  }

  saveWindowBounds(bounds: WindowBoundsState): void {
    if (this.closed) return;
    this.execute('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [
      'windowBounds',
      JSON.stringify({
        width: Math.round(bounds.width),
        height: Math.round(bounds.height),
        x: typeof bounds.x === 'number' ? Math.round(bounds.x) : undefined,
        y: typeof bounds.y === 'number' ? Math.round(bounds.y) : undefined,
        isMaximized: Boolean(bounds.isMaximized),
      }),
    ]);
    this.save();
  }

  getSettings(): AppSettings {
    const rows = this.queryAll<{ key: string; value: string }>('SELECT key, value FROM settings');
    const map = new Map(rows.map((r) => [r.key, r.value]));
    let ownedPackCodes: string[] = [];
    const rawPacks = map.get('ownedPackCodes');
    if (rawPacks) {
      try {
        const parsed = JSON.parse(rawPacks);
        if (Array.isArray(parsed)) {
          ownedPackCodes = parsed
            .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
            .map((x) => x.trim().toUpperCase());
        }
      } catch {
        // ignore invalid JSON
      }
    }
    let discoveredPacks: DiscoveredPackRecord[] = [];
    const rawDiscovered = map.get('discoveredPacks');
    if (rawDiscovered) {
      try {
        const parsed = JSON.parse(rawDiscovered);
        if (Array.isArray(parsed)) {
          discoveredPacks = parsed
            .filter(
              (x): x is { code: string; name: string } =>
                Boolean(x) &&
                typeof x === 'object' &&
                typeof (x as { code?: unknown }).code === 'string' &&
                typeof (x as { name?: unknown }).name === 'string' &&
                (x as { code: string }).code.trim().length > 0 &&
                (x as { name: string }).name.trim().length > 0
            )
            .map((x) => ({ code: x.code.trim().toUpperCase(), name: x.name.trim() }));
        }
      } catch {
        // ignore invalid JSON
      }
    }
    let adShieldUserAllowlist: string[] = [];
    const rawUserAllow = map.get('adShieldUserAllowlist');
    if (rawUserAllow) {
      try {
        const parsed = JSON.parse(rawUserAllow);
        if (Array.isArray(parsed)) {
          adShieldUserAllowlist = parsed
            .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
            .map((x) => x.trim().toLowerCase());
        }
      } catch {
        // ignore invalid JSON
      }
    }
    const rawShieldMode = map.get('adShieldMode');
    const legacyAdBlocker = map.get('adBlockerEnabled');
    const adShieldMode: AdShieldMode =
      rawShieldMode === 'popups_only' || rawShieldMode === 'full' || rawShieldMode === 'off'
        ? rawShieldMode
        : legacyAdBlocker === 'false'
          ? 'off'
          : 'popups_only';
    const adBlockerEnabled = adShieldMode !== 'off';

    return {
      modsDir: map.get('modsDir') || null,
      gameDataDir: map.get('gameDataDir') || null,
      gameInstallDir: map.get('gameInstallDir') || null,
      ownedPackCodes,
      discoveredPacks,
      autoDetectPacksOnLaunch: map.get('autoDetectPacksOnLaunch') !== 'false',
      sandboxModsDir: map.get('sandboxModsDir') || null,
      curseforgeApiKey: map.get('curseforgeApiKey') || '',
      autoFlattenArchives: map.get('autoFlattenArchives') !== 'false',
      sandboxMode: map.get('sandboxMode') === 'true',
      adBlockerEnabled,
      adShieldMode,
      adShieldUserAllowlist,
      communityDbAutoSync: map.get('communityDbAutoSync') !== 'false',
      appUpdateRepoUrl:
        map.get('appUpdateRepoUrl') || 'https://github.com/plumbob-vault/plumbob-vault',
      appUpdateToken: map.get('appUpdateToken') || '',
      appUpdateAutoCheck: map.get('appUpdateAutoCheck') !== 'false',
      appUpdateSkippedVersion: map.get('appUpdateSkippedVersion') || null,
      autoCheckModUpdatesOnLaunch: map.get('autoCheckModUpdatesOnLaunch') !== 'false',
      lastSeenGameVersion: map.get('lastSeenGameVersion') || null,
      freshStartBackupsDir: map.get('freshStartBackupsDir') || null,
    };
  }

  updateSettings(partial: Partial<AppSettings>): AppSettings {
    const entries: Array<[string, string]> = [];
    if (partial.modsDir !== undefined) entries.push(['modsDir', partial.modsDir ?? '']);
    if (partial.gameDataDir !== undefined) entries.push(['gameDataDir', partial.gameDataDir ?? '']);
    if (partial.gameInstallDir !== undefined) {
      entries.push(['gameInstallDir', partial.gameInstallDir ?? '']);
    }
    if (partial.ownedPackCodes !== undefined) {
      const normalized = Array.from(
        new Set(partial.ownedPackCodes.map((c) => c.trim().toUpperCase()).filter(Boolean))
      ).sort();
      entries.push(['ownedPackCodes', JSON.stringify(normalized)]);
    }
    if (partial.discoveredPacks !== undefined) {
      const dedup = new Map<string, DiscoveredPackRecord>();
      for (const p of partial.discoveredPacks) {
        const code = p.code.trim().toUpperCase();
        const name = p.name.trim();
        if (code && name) dedup.set(code, { code, name });
      }
      entries.push(['discoveredPacks', JSON.stringify([...dedup.values()])]);
    }
    if (partial.autoDetectPacksOnLaunch !== undefined) {
      entries.push(['autoDetectPacksOnLaunch', String(partial.autoDetectPacksOnLaunch)]);
    }
    if (partial.sandboxModsDir !== undefined) {
      entries.push(['sandboxModsDir', partial.sandboxModsDir ?? '']);
    }
    if (partial.curseforgeApiKey !== undefined) {
      entries.push(['curseforgeApiKey', partial.curseforgeApiKey]);
    }
    if (partial.autoFlattenArchives !== undefined) {
      entries.push(['autoFlattenArchives', String(partial.autoFlattenArchives)]);
    }
    if (partial.sandboxMode !== undefined) {
      entries.push(['sandboxMode', String(partial.sandboxMode)]);
    }
    if (partial.adShieldMode !== undefined) {
      entries.push(['adShieldMode', partial.adShieldMode]);
      entries.push(['adBlockerEnabled', String(partial.adShieldMode !== 'off')]);
    } else if (partial.adBlockerEnabled !== undefined) {
      entries.push(['adBlockerEnabled', String(partial.adBlockerEnabled)]);
      const curMode = this.getSettings().adShieldMode ?? 'popups_only';
      entries.push([
        'adShieldMode',
        partial.adBlockerEnabled ? (curMode === 'off' ? 'popups_only' : curMode) : 'off',
      ]);
    }
    if (partial.adShieldUserAllowlist !== undefined) {
      const normalized = Array.from(
        new Set(
          partial.adShieldUserAllowlist
            .map((h) =>
              h
                .trim()
                .toLowerCase()
                .replace(/^https?:\/\//, '')
                .replace(/\/.*$/, '')
                .replace(/^www\./, '')
            )
            .filter((h) => h.includes('.'))
        )
      ).sort();
      entries.push(['adShieldUserAllowlist', JSON.stringify(normalized)]);
    }
    if (partial.communityDbAutoSync !== undefined) {
      entries.push(['communityDbAutoSync', String(partial.communityDbAutoSync)]);
    }
    if (partial.appUpdateRepoUrl !== undefined) {
      entries.push(['appUpdateRepoUrl', partial.appUpdateRepoUrl.trim()]);
    }
    if (partial.appUpdateToken !== undefined) {
      entries.push(['appUpdateToken', partial.appUpdateToken.trim()]);
    }
    if (partial.appUpdateAutoCheck !== undefined) {
      entries.push(['appUpdateAutoCheck', String(partial.appUpdateAutoCheck)]);
    }
    if (partial.appUpdateSkippedVersion !== undefined) {
      entries.push(['appUpdateSkippedVersion', partial.appUpdateSkippedVersion ?? '']);
    }
    if (partial.autoCheckModUpdatesOnLaunch !== undefined) {
      entries.push([
        'autoCheckModUpdatesOnLaunch',
        String(partial.autoCheckModUpdatesOnLaunch),
      ]);
    }
    if (partial.lastSeenGameVersion !== undefined) {
      entries.push(['lastSeenGameVersion', partial.lastSeenGameVersion ?? '']);
    }
    if (partial.freshStartBackupsDir !== undefined) {
      entries.push(['freshStartBackupsDir', partial.freshStartBackupsDir ?? '']);
    }

    for (const [k, v] of entries) {
      this.execute(
        'INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        [k, v]
      );
    }
    this.save();
    return this.getSettings();
  }

  // -------------------- Tracked Mods --------------------

  private mapTrackedMod(row: Record<string, unknown>): TrackedModRecord {
    let dependencies: ModRequirement[] = [];
    try {
      const parsed = JSON.parse(String(row.dependencies_json ?? '[]'));
      if (Array.isArray(parsed)) {
        dependencies = parsed
          .filter(
            (x): x is { name: string; url?: string | null } =>
              Boolean(x) && typeof x === 'object' && typeof (x as { name?: unknown }).name === 'string' && (x as { name: string }).name.trim().length > 0
          )
          .map((x) => ({ name: x.name.trim(), url: x.url ? String(x.url).trim() : null }));
      }
    } catch {
      dependencies = [];
    }
    return {
      id: Number(row.id),
      name: String(row.name),
      author: String(row.author ?? ''),
      installRelDir: String(row.install_rel_dir ?? ''),
      ownershipMode: (row.ownership_mode as OwnershipMode) || 'folder',
      sourceSite: (row.source_site as SourceSite) || 'generic',
      sourceUrl: String(row.source_url ?? ''),
      sourceExternalId: row.source_external_id ? String(row.source_external_id) : null,
      sourceFilePattern: row.source_file_pattern ? String(row.source_file_pattern) : null,
      installedVersion: row.installed_version ? String(row.installed_version) : null,
      remoteVersion: row.remote_version ? String(row.remote_version) : null,
      remoteUpdatedAt: row.remote_updated_at ? String(row.remote_updated_at) : null,
      acknowledgedRemoteUpdatedAt: row.acknowledged_remote_updated_at
        ? String(row.acknowledged_remote_updated_at)
        : null,
      lastCheckedAt: row.last_checked_at ? String(row.last_checked_at) : null,
      updateStatus: (row.update_status as UpdateStatus) || 'unknown',
      directDownloadStatus: (row.direct_download_status as DirectDownloadStatus) || 'unknown',
      isPaywalled: Number(row.is_paywalled ?? 0) === 1,
      ignoreWhilePaywalled: Number(row.ignore_while_paywalled ?? 0) === 1,
      lastError: row.last_error ? String(row.last_error) : null,
      isDisabled: Number(row.is_disabled) === 1,
      notes: String(row.notes ?? ''),
      filesCount: Number(row.files_count ?? 0),
      disabledFilesCount: Number(row.disabled_files_count ?? 0),
      localMtimeMs:
        row.local_mtime_ms !== null && row.local_mtime_ms !== undefined && Number(row.local_mtime_ms) > 0
          ? Number(row.local_mtime_ms)
          : null,
      lastArchivePath: row.last_archive_path ? String(row.last_archive_path) : null,
      lastArchiveExists: Boolean(
        row.last_archive_path && fs.existsSync(String(row.last_archive_path))
      ),
      dependencies,
    };
  }

  listTrackedMods(): TrackedModRecord[] {
    const vault = this.getActiveVaultKey();
    const rows = this.queryAll(
      `
      SELECT
        tm.*,
        COUNT(mf.id) AS files_count,
        COALESCE(SUM(CASE WHEN mf.is_disabled = 1 THEN 1 ELSE 0 END), 0) AS disabled_files_count,
        MAX(mf.mtime_ms) AS local_mtime_ms
      FROM tracked_mods tm
      LEFT JOIN mod_files mf ON mf.tracked_mod_id = tm.id AND mf.vault_dir = tm.vault_dir
      WHERE tm.vault_dir = ?
      GROUP BY tm.id
      ORDER BY tm.name COLLATE NOCASE ASC
    `,
      [vault]
    );
    return rows.map((r) => this.mapTrackedMod(r));
  }

  getTrackedMod(id: number): TrackedModRecord | null {
    const row = this.queryOne(
      `
      SELECT
        tm.*,
        COUNT(mf.id) AS files_count,
        COALESCE(SUM(CASE WHEN mf.is_disabled = 1 THEN 1 ELSE 0 END), 0) AS disabled_files_count,
        MAX(mf.mtime_ms) AS local_mtime_ms
      FROM tracked_mods tm
      LEFT JOIN mod_files mf ON mf.tracked_mod_id = tm.id AND mf.vault_dir = tm.vault_dir
      WHERE tm.id = ?
      GROUP BY tm.id
    `,
      [id]
    );
    return row ? this.mapTrackedMod(row) : null;
  }

  createTrackedMod(input: TrackModInput): TrackedModRecord {
    const vault = this.getActiveVaultKey();
    const cleanDir = input.installRelDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const deps = (input.dependencies ?? [])
      .filter((d) => d.name && d.name.trim())
      .map((d) => ({ name: d.name.trim(), url: d.url?.trim() || null }));
    const id = this.execute(
      `
      INSERT INTO tracked_mods (
        vault_dir, name, author, install_rel_dir, ownership_mode, source_site, source_url,
        source_external_id, source_file_pattern, installed_version, remote_version, remote_updated_at,
        direct_download_status, notes, dependencies_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
      [
        vault,
        input.name.trim(),
        (input.author ?? '').trim(),
        cleanDir,
        input.ownershipMode,
        input.sourceSite,
        (input.sourceUrl ?? '').trim(),
        input.sourceExternalId ?? null,
        input.sourceFilePattern?.trim() || null,
        input.installedVersion ?? null,
        input.remoteVersion ?? null,
        input.remoteUpdatedAt ?? null,
        input.directDownloadStatus ?? 'unknown',
        input.notes ?? '',
        JSON.stringify(deps),
      ]
    );

    if (input.ownershipMode === 'folder') {
      if (cleanDir === '') {
        // Explicit fileIds required for root folder to avoid grabbing entire Mods/
        if (input.fileIds && input.fileIds.length > 0) {
          this.attachFilesToTrackedMod(id, input.fileIds);
        }
      } else {
        this.execute(
          `
          UPDATE mod_files
          SET tracked_mod_id = ?
          WHERE vault_dir = ?
            AND (folder_rel_path = ? OR folder_rel_path LIKE ?)
            AND tracked_mod_id IS NULL
        `,
          [id, vault, cleanDir, `${cleanDir}/%`]
        );
        if (input.fileIds && input.fileIds.length > 0) {
          this.attachFilesToTrackedMod(id, input.fileIds);
        }
      }
    } else if (input.fileIds && input.fileIds.length > 0) {
      this.attachFilesToTrackedMod(id, input.fileIds);
    }

    this.syncTrackedModDisabledFlag(id);
    this.save();
    return this.getTrackedMod(id)!;
  }

  assignFilesToTrackedMod(trackedModId: number, fileIds: number[]): void {
    for (const fileId of fileIds) {
      this.execute('UPDATE mod_files SET tracked_mod_id = ? WHERE id = ?', [trackedModId, fileId]);
    }
  }

  /**
   * Attach (or reassign) files to a tracked mod, safely converting any previous folder-owned mod
   * to manifest mode if one of its files was moved elsewhere, and syncing disabled flags.
   */
  attachFilesToTrackedMod(trackedModId: number, fileIds: number[]): TrackedModRecord {
    const target = this.getTrackedMod(trackedModId);
    if (!target) throw new Error(`Tracked mod ${trackedModId} not found`);

    const prevModIds = new Set<number>();
    for (const fileId of fileIds) {
      const f = this.getModFile(fileId);
      if (!f) continue;
      if (f.trackedModId !== null && f.trackedModId !== trackedModId) {
        prevModIds.add(f.trackedModId);
      }
      this.execute('UPDATE mod_files SET tracked_mod_id = ? WHERE id = ?', [trackedModId, fileId]);
    }

    for (const prevId of prevModIds) {
      const prevMod = this.getTrackedMod(prevId);
      if (prevMod && prevMod.ownershipMode === 'folder' && prevMod.filesCount > 0) {
        this.execute("UPDATE tracked_mods SET ownership_mode = 'manifest' WHERE id = ?", [prevId]);
      }
      this.syncTrackedModDisabledFlag(prevId);
    }

    this.syncTrackedModDisabledFlag(trackedModId);
    this.save();
    return this.getTrackedMod(trackedModId)!;
  }

  /**
   * Unlink individual files from whatever tracked mod they were matched to (without deleting
   * anything on disk). If an affected mod was folder-owned and still owns sibling files, switches
   * it to manifest mode so the next Mods/ scan does not silently re-attach the unlinked files.
   */
  unassignFilesFromTrackedMod(fileIds: number[]): number {
    const affectedMods = new Set<number>();
    let count = 0;

    for (const fileId of fileIds) {
      const f = this.getModFile(fileId);
      if (!f || f.trackedModId === null) continue;
      affectedMods.add(f.trackedModId);
      this.execute('UPDATE mod_files SET tracked_mod_id = NULL WHERE id = ?', [fileId]);
      count += 1;
    }

    for (const modId of affectedMods) {
      const mod = this.getTrackedMod(modId);
      if (mod && mod.ownershipMode === 'folder' && mod.filesCount > 0) {
        this.execute("UPDATE tracked_mods SET ownership_mode = 'manifest' WHERE id = ?", [modId]);
      }
      this.syncTrackedModDisabledFlag(modId);
    }

    if (count > 0) {
      this.save();
    }
    return count;
  }

  updateTrackedMod(
    id: number,
    patch: Partial<{
      name: string;
      author: string;
      installRelDir: string;
      ownershipMode: OwnershipMode;
      sourceSite: SourceSite;
      sourceUrl: string;
      sourceExternalId: string | null;
      sourceFilePattern: string | null;
      installedVersion: string | null;
      remoteVersion: string | null;
      remoteUpdatedAt: string | null;
      acknowledgedRemoteUpdatedAt: string | null;
      lastCheckedAt: string | null;
      updateStatus: UpdateStatus;
      directDownloadStatus: DirectDownloadStatus;
      isPaywalled: boolean;
      ignoreWhilePaywalled: boolean;
      lastArchivePath: string | null;
      lastError: string | null;
      isDisabled: boolean;
      notes: string;
      dependencies: ModRequirement[];
    }>
  ): TrackedModRecord {
    const sets: string[] = [];
    const params: (string | number | null)[] = [];

    const add = (col: string, val: string | number | null) => {
      sets.push(`${col} = ?`);
      params.push(val);
    };

    if (patch.name !== undefined) add('name', patch.name);
    if (patch.author !== undefined) add('author', patch.author);
    if (patch.installRelDir !== undefined) {
      add('install_rel_dir', patch.installRelDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''));
    }
    if (patch.ownershipMode !== undefined) add('ownership_mode', patch.ownershipMode);
    if (patch.sourceSite !== undefined) add('source_site', patch.sourceSite);
    if (patch.sourceUrl !== undefined) add('source_url', patch.sourceUrl);
    if (patch.sourceExternalId !== undefined) add('source_external_id', patch.sourceExternalId);
    if (patch.sourceFilePattern !== undefined) {
      add('source_file_pattern', patch.sourceFilePattern?.trim() || null);
    }
    if (patch.installedVersion !== undefined) add('installed_version', patch.installedVersion);
    if (patch.remoteVersion !== undefined) add('remote_version', patch.remoteVersion);
    if (patch.remoteUpdatedAt !== undefined) add('remote_updated_at', patch.remoteUpdatedAt);
    if (patch.acknowledgedRemoteUpdatedAt !== undefined) {
      add('acknowledged_remote_updated_at', patch.acknowledgedRemoteUpdatedAt);
    }
    if (patch.lastCheckedAt !== undefined) add('last_checked_at', patch.lastCheckedAt);
    if (patch.updateStatus !== undefined) add('update_status', patch.updateStatus);
    if (patch.directDownloadStatus !== undefined) {
      add('direct_download_status', patch.directDownloadStatus);
    }
    if (patch.isPaywalled !== undefined) {
      add('is_paywalled', patch.isPaywalled ? 1 : 0);
    }
    if (patch.ignoreWhilePaywalled !== undefined) {
      add('ignore_while_paywalled', patch.ignoreWhilePaywalled ? 1 : 0);
    }
    if (patch.lastArchivePath !== undefined) {
      add('last_archive_path', patch.lastArchivePath);
    }
    if (patch.lastError !== undefined) add('last_error', patch.lastError);
    if (patch.isDisabled !== undefined) add('is_disabled', patch.isDisabled ? 1 : 0);
    if (patch.notes !== undefined) add('notes', patch.notes);
    if (patch.dependencies !== undefined) {
      const clean = patch.dependencies
        .filter((d) => d.name && d.name.trim())
        .map((d) => ({ name: d.name.trim(), url: d.url?.trim() || null }));
      add('dependencies_json', JSON.stringify(clean));
    }

    if (sets.length > 0) {
      params.push(id);
      this.execute(`UPDATE tracked_mods SET ${sets.join(', ')} WHERE id = ?`, params);
      this.save();
    }

    const updated = this.getTrackedMod(id);
    if (!updated) throw new Error(`Tracked mod ${id} not found`);
    return updated;
  }

  deleteTrackedMod(id: number): void {
    this.execute('UPDATE mod_files SET tracked_mod_id = NULL WHERE tracked_mod_id = ?', [id]);
    this.execute('DELETE FROM tracked_mods WHERE id = ?', [id]);
    this.save();
  }

  syncTrackedModDisabledFlag(trackedModId: number): void {
    const row = this.queryOne<{ total: number; disabled: number }>(
      `
      SELECT
        COUNT(*) AS total,
        COALESCE(SUM(CASE WHEN is_disabled = 1 THEN 1 ELSE 0 END), 0) AS disabled
      FROM mod_files
      WHERE tracked_mod_id = ?
    `,
      [trackedModId]
    );
    if (!row || Number(row.total) === 0) return;
    const allDisabled = Number(row.total) > 0 && Number(row.total) === Number(row.disabled);
    this.execute('UPDATE tracked_mods SET is_disabled = ? WHERE id = ?', [
      allDisabled ? 1 : 0,
      trackedModId,
    ]);
  }

  // -------------------- Mod Files --------------------

  private mapModFile(row: Record<string, unknown>): ModFileRecord {
    let fingerprint: string[] = [];
    try {
      fingerprint = JSON.parse(String(row.dbpf_fingerprint_json ?? '[]'));
    } catch {
      fingerprint = [];
    }
    const detectedCategory = row.detected_category
      ? (String(row.detected_category) as ModCategory)
      : null;
    const categoryOverride = row.category_override
      ? (String(row.category_override) as ModCategory)
      : null;
    return {
      id: Number(row.id),
      trackedModId: row.tracked_mod_id != null ? Number(row.tracked_mod_id) : null,
      relPath: String(row.rel_path),
      activeRelPath: String(row.active_rel_path),
      fileName: String(row.file_name),
      canonicalName: String(row.canonical_name),
      folderRelPath: String(row.folder_rel_path),
      fileType: row.file_type as 'package' | 'ts4script',
      isDisabled: Number(row.is_disabled) === 1,
      sizeBytes: Number(row.size_bytes),
      sha256: row.sha256 ? String(row.sha256) : null,
      mtimeMs: Number(row.mtime_ms),
      depth: Number(row.depth),
      depthExceeded: Number(row.depth_exceeded) === 1,
      dbpfFingerprint: fingerprint,
      cfFingerprint: row.cf_fingerprint != null ? Number(row.cf_fingerprint) : null,
      category: categoryOverride ?? detectedCategory ?? 'other',
      categoryOverridden: categoryOverride !== null,
    };
  }

  /**
   * Internal lookup of existing mod_files rows in the active vault including raw detected/override
   * category and CurseForge fingerprint columns so scans skip unchanged files.
   */
  getExistingScanMetaMap(): Map<
    string,
    {
      sizeBytes: number;
      mtimeMs: number;
      detectedCategory: ModCategory | null;
      categoryOverride: ModCategory | null;
      cfFingerprint: number | null;
    }
  > {
    const vault = this.getActiveVaultKey();
    const rows = this.queryAll<{
      active_rel_path: string;
      size_bytes: number;
      mtime_ms: number;
      detected_category: string | null;
      category_override: string | null;
      cf_fingerprint: number | null;
    }>(
      'SELECT active_rel_path, size_bytes, mtime_ms, detected_category, category_override, cf_fingerprint FROM mod_files WHERE vault_dir = ?',
      [vault]
    );
    const map = new Map<
      string,
      {
        sizeBytes: number;
        mtimeMs: number;
        detectedCategory: ModCategory | null;
        categoryOverride: ModCategory | null;
        cfFingerprint: number | null;
      }
    >();
    for (const r of rows) {
      map.set(String(r.active_rel_path).toLowerCase(), {
        sizeBytes: Number(r.size_bytes),
        mtimeMs: Number(r.mtime_ms),
        detectedCategory: r.detected_category ? (String(r.detected_category) as ModCategory) : null,
        categoryOverride: r.category_override ? (String(r.category_override) as ModCategory) : null,
        cfFingerprint: r.cf_fingerprint != null ? Number(r.cf_fingerprint) : null,
      });
    }
    return map;
  }

  setFilesCategoryOverride(fileIds: number[], category: ModCategory | null): number {
    let updated = 0;
    this.runInTransaction(() => {
      for (const id of fileIds) {
        this.executeFast('UPDATE mod_files SET category_override = ? WHERE id = ?', [category, id]);
        updated += 1;
      }
    });
    this.save();
    return updated;
  }

  listModFiles(): ModFileRecord[] {
    const vault = this.getActiveVaultKey();
    const rows = this.queryAll(
      'SELECT * FROM mod_files WHERE vault_dir = ? ORDER BY rel_path COLLATE NOCASE ASC',
      [vault]
    );
    return rows.map((r) => this.mapModFile(r));
  }

  getModFile(id: number): ModFileRecord | null {
    const row = this.queryOne('SELECT * FROM mod_files WHERE id = ?', [id]);
    return row ? this.mapModFile(row) : null;
  }

  getModFileByRelPath(relPath: string): ModFileRecord | null {
    const vault = this.getActiveVaultKey();
    const row = this.queryOne('SELECT * FROM mod_files WHERE vault_dir = ? AND rel_path = ?', [
      vault,
      relPath,
    ]);
    return row ? this.mapModFile(row) : null;
  }

  listFilesForTrackedMod(trackedModId: number): ModFileRecord[] {
    const rows = this.queryAll(
      'SELECT * FROM mod_files WHERE tracked_mod_id = ? ORDER BY rel_path COLLATE NOCASE ASC',
      [trackedModId]
    );
    return rows.map((r) => this.mapModFile(r));
  }

  upsertScannedFiles(
    scanned: Array<{
      relPath: string;
      activeRelPath: string;
      fileName: string;
      canonicalName: string;
      folderRelPath: string;
      fileType: 'package' | 'ts4script';
      isDisabled: boolean;
      sizeBytes: number;
      mtimeMs: number;
      depth: number;
      depthExceeded: boolean;
      trackedModId?: number | null;
      sha256?: string | null;
      dbpfFingerprint?: string[];
      detectedCategory?: ModCategory | null;
    }>
  ): void {
    const vault = this.getActiveVaultKey();
    const existingRows = this.listModFiles();
    const existingCatMeta = this.getExistingScanMetaMap();
    const byActive = new Map<string, ModFileRecord>();
    const byRel = new Map<string, ModFileRecord>();
    for (const row of existingRows) {
      byActive.set(row.activeRelPath.toLowerCase(), row);
      byRel.set(row.relPath.toLowerCase(), row);
    }

    const folderOwnedMods = this.listTrackedMods()
      .filter((m) => m.ownershipMode === 'folder' && m.installRelDir !== '')
      // Match deepest folder first
      .sort((a, b) => b.installRelDir.length - a.installRelDir.length);

    const seenRelPaths = new Set<string>();

    this.runInTransaction(() => {
      for (const f of scanned) {
        seenRelPaths.add(f.relPath);
        const prev =
          byRel.get(f.relPath.toLowerCase()) ?? byActive.get(f.activeRelPath.toLowerCase()) ?? null;
        const prevCat = existingCatMeta.get(f.activeRelPath.toLowerCase()) ?? null;

        const unchanged =
          prev !== null && prev.sizeBytes === f.sizeBytes && prev.mtimeMs === f.mtimeMs;

        let trackedModId: number | null =
          f.trackedModId !== undefined ? f.trackedModId : prev?.trackedModId ?? null;

        if (trackedModId === null) {
          const matchedFolder = folderOwnedMods.find(
            (m) =>
              f.folderRelPath.toLowerCase() === m.installRelDir.toLowerCase() ||
              f.folderRelPath.toLowerCase().startsWith(`${m.installRelDir.toLowerCase()}/`)
          );
          if (matchedFolder) trackedModId = matchedFolder.id;
        }

        const sha256 = f.sha256 !== undefined ? f.sha256 : unchanged ? prev.sha256 : null;
        const cfFingerprint = unchanged ? prevCat?.cfFingerprint ?? null : null;
        const fingerprint =
          f.dbpfFingerprint !== undefined
            ? f.dbpfFingerprint
            : unchanged
              ? prev.dbpfFingerprint
              : [];
        const detectedCategory: ModCategory | null =
          f.detectedCategory !== undefined
            ? f.detectedCategory
            : unchanged
              ? prevCat?.detectedCategory ?? null
              : null;
        const categoryOverride: ModCategory | null = prevCat?.categoryOverride ?? null;

        if (prev && prev.relPath !== f.relPath) {
          // File was toggled (.package <-> .packageOFF) on disk; update in place to keep ID stable
          this.executeFast(
            `
            UPDATE mod_files
            SET
              tracked_mod_id = ?,
              rel_path = ?,
              active_rel_path = ?,
              file_name = ?,
              canonical_name = ?,
              folder_rel_path = ?,
              file_type = ?,
              is_disabled = ?,
              size_bytes = ?,
              sha256 = ?,
              mtime_ms = ?,
              depth = ?,
              depth_exceeded = ?,
              dbpf_fingerprint_json = ?,
              cf_fingerprint = ?,
              detected_category = ?,
              category_override = ?
            WHERE id = ?
          `,
            [
              trackedModId,
              f.relPath,
              f.activeRelPath,
              f.fileName,
              f.canonicalName,
              f.folderRelPath,
              f.fileType,
              f.isDisabled ? 1 : 0,
              f.sizeBytes,
              sha256,
              f.mtimeMs,
              f.depth,
              f.depthExceeded ? 1 : 0,
              JSON.stringify(fingerprint),
              cfFingerprint,
              detectedCategory,
              categoryOverride,
              prev.id,
            ]
          );
        } else {
          this.executeFast(
            `
            INSERT INTO mod_files (
              vault_dir, tracked_mod_id, rel_path, active_rel_path, file_name, canonical_name,
              folder_rel_path, file_type, is_disabled, size_bytes, sha256, mtime_ms,
              depth, depth_exceeded, dbpf_fingerprint_json, cf_fingerprint, detected_category, category_override
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(vault_dir, rel_path) DO UPDATE SET
              tracked_mod_id = excluded.tracked_mod_id,
              active_rel_path = excluded.active_rel_path,
              file_name = excluded.file_name,
              canonical_name = excluded.canonical_name,
              folder_rel_path = excluded.folder_rel_path,
              file_type = excluded.file_type,
              is_disabled = excluded.is_disabled,
              size_bytes = excluded.size_bytes,
              sha256 = excluded.sha256,
              mtime_ms = excluded.mtime_ms,
              depth = excluded.depth,
              depth_exceeded = excluded.depth_exceeded,
              dbpf_fingerprint_json = excluded.dbpf_fingerprint_json,
              cf_fingerprint = excluded.cf_fingerprint,
              detected_category = excluded.detected_category,
              category_override = excluded.category_override
          `,
            [
              vault,
              trackedModId,
              f.relPath,
              f.activeRelPath,
              f.fileName,
              f.canonicalName,
              f.folderRelPath,
              f.fileType,
              f.isDisabled ? 1 : 0,
              f.sizeBytes,
              sha256,
              f.mtimeMs,
              f.depth,
              f.depthExceeded ? 1 : 0,
              JSON.stringify(fingerprint),
              cfFingerprint,
              detectedCategory,
              categoryOverride,
            ]
          );
        }
      }

      // Remove stale DB entries ONLY within the active vault
      const allAfter = this.listModFiles();
      for (const row of allAfter) {
        if (!seenRelPaths.has(row.relPath)) {
          this.executeFast('DELETE FROM mod_files WHERE id = ?', [row.id]);
        }
      }

      // Sync mod-level disabled flags with actual disk state for the active vault
      for (const mod of this.listTrackedMods()) {
        this.syncTrackedModDisabledFlag(mod.id);
      }
    });

    this.save();
  }

  bulkUpdateFileHashes(updates: Array<{ fileId: number; sha256: string }>): void {
    if (updates.length === 0) return;
    this.runInTransaction(() => {
      for (const u of updates) {
        this.executeFast('UPDATE mod_files SET sha256 = ? WHERE id = ?', [u.sha256, u.fileId]);
      }
    });
    this.save();
  }

  bulkUpdateCfFingerprints(updates: Array<{ fileId: number; cfFingerprint: number }>): void {
    if (updates.length === 0) return;
    this.runInTransaction(() => {
      for (const u of updates) {
        this.executeFast('UPDATE mod_files SET cf_fingerprint = ? WHERE id = ?', [
          u.cfFingerprint,
          u.fileId,
        ]);
      }
    });
    this.save();
  }

  updateFileHashAndFingerprint(
    fileId: number,
    sha256: string | null,
    dbpfFingerprint?: string[]
  ): void {
    if (dbpfFingerprint !== undefined) {
      this.execute('UPDATE mod_files SET sha256 = ?, dbpf_fingerprint_json = ? WHERE id = ?', [
        sha256,
        JSON.stringify(dbpfFingerprint),
        fileId,
      ]);
    } else {
      this.execute('UPDATE mod_files SET sha256 = ? WHERE id = ?', [sha256, fileId]);
    }
  }

  updateFileRelPath(
    fileId: number,
    newRelPath: string,
    newActiveRelPath: string,
    newFileName: string,
    newFolderRelPath: string,
    isDisabled: boolean,
    depth: number,
    depthExceeded: boolean
  ): void {
    this.execute(
      `
      UPDATE mod_files
      SET
        rel_path = ?,
        active_rel_path = ?,
        file_name = ?,
        folder_rel_path = ?,
        is_disabled = ?,
        depth = ?,
        depth_exceeded = ?
      WHERE id = ?
    `,
      [
        newRelPath,
        newActiveRelPath,
        newFileName,
        newFolderRelPath,
        isDisabled ? 1 : 0,
        depth,
        depthExceeded ? 1 : 0,
        fileId,
      ]
    );
    const file = this.getModFile(fileId);
    if (file?.trackedModId != null) {
      this.syncTrackedModDisabledFlag(file.trackedModId);
    }
    this.save();
  }

  bulkUpdateFileRelPaths(
    updates: Array<{
      fileId: number;
      newRelPath: string;
      newActiveRelPath: string;
      newFileName: string;
      newFolderRelPath: string;
      isDisabled: boolean;
      depth: number;
      depthExceeded: boolean;
    }>
  ): void {
    if (updates.length === 0) return;
    const affectedTrackedModIds = new Set<number>();

    this.runInTransaction(() => {
      for (const u of updates) {
        this.executeFast(
          `
          UPDATE mod_files
          SET
            rel_path = ?,
            active_rel_path = ?,
            file_name = ?,
            folder_rel_path = ?,
            is_disabled = ?,
            depth = ?,
            depth_exceeded = ?
          WHERE id = ?
        `,
          [
            u.newRelPath,
            u.newActiveRelPath,
            u.newFileName,
            u.newFolderRelPath,
            u.isDisabled ? 1 : 0,
            u.depth,
            u.depthExceeded ? 1 : 0,
            u.fileId,
          ]
        );
      }

      for (const u of updates) {
        const row = this.queryOne<{ tracked_mod_id: number | null }>(
          'SELECT tracked_mod_id FROM mod_files WHERE id = ?',
          [u.fileId]
        );
        if (row?.tracked_mod_id != null) {
          affectedTrackedModIds.add(Number(row.tracked_mod_id));
        }
      }

      for (const modId of affectedTrackedModIds) {
        this.syncTrackedModDisabledFlag(modId);
      }
    });

    this.save();
  }

  deleteModFileRecord(fileId: number): void {
    const file = this.getModFile(fileId);
    this.execute('DELETE FROM mod_files WHERE id = ?', [fileId]);
    if (file?.trackedModId != null) {
      this.syncTrackedModDisabledFlag(file.trackedModId);
    }
    this.save();
  }

  // -------------------- Update History --------------------

  recordUpdateHistory(input: {
    trackedModId: number;
    fromVersion: string | null;
    toVersion: string | null;
    backupDir: string;
    summary: UpdateDiffSummary;
  }): UpdateHistoryRecord {
    const appliedAt = new Date().toISOString();
    const id = this.execute(
      `
      INSERT INTO update_history (
        tracked_mod_id, from_version, to_version, applied_at, backup_dir, summary_json
      ) VALUES (?, ?, ?, ?, ?, ?)
    `,
      [
        input.trackedModId,
        input.fromVersion,
        input.toVersion,
        appliedAt,
        input.backupDir,
        JSON.stringify(input.summary),
      ]
    );
    this.save();
    return this.getUpdateHistory(id)!;
  }

  getUpdateHistory(id: number): UpdateHistoryRecord | null {
    const row = this.queryOne(
      `
      SELECT uh.*, tm.name AS mod_name
      FROM update_history uh
      LEFT JOIN tracked_mods tm ON tm.id = uh.tracked_mod_id
      WHERE uh.id = ?
    `,
      [id]
    );
    return row ? this.mapHistory(row) : null;
  }

  listUpdateHistory(): UpdateHistoryRecord[] {
    const vault = this.getActiveVaultKey();
    const rows = this.queryAll(
      `
      SELECT uh.*, tm.name AS mod_name
      FROM update_history uh
      INNER JOIN tracked_mods tm ON tm.id = uh.tracked_mod_id
      WHERE tm.vault_dir = ?
      ORDER BY uh.applied_at DESC
      LIMIT 100
    `,
      [vault]
    );
    return rows.map((r) => this.mapHistory(r));
  }

  private mapHistory(row: Record<string, unknown>): UpdateHistoryRecord {
    let summary: UpdateDiffSummary = {
      replaced: 0,
      keptDisabled: 0,
      added: 0,
      removed: 0,
      depthWarnings: 0,
    };
    try {
      summary = JSON.parse(String(row.summary_json));
    } catch {
      // ignore malformed
    }
    const backupDir = String(row.backup_dir ?? '');
    return {
      id: Number(row.id),
      trackedModId: Number(row.tracked_mod_id),
      modName: String(row.mod_name ?? 'Deleted Mod'),
      fromVersion: row.from_version ? String(row.from_version) : null,
      toVersion: row.to_version ? String(row.to_version) : null,
      appliedAt: String(row.applied_at),
      backupDir,
      canRollback: Boolean(backupDir && fs.existsSync(backupDir)),
      summary,
    };
  }

  // -------------------- Thumbnail Cache --------------------

  getCachedThumbnail(
    activeRelPath: string,
    mtimeMs: number,
    sizeBytes: number
  ): { found: boolean; thumbPath: string | null } {
    const row = this.queryOne<{
      mtime_ms: number;
      size_bytes: number;
      thumb_path: string | null;
    }>('SELECT mtime_ms, size_bytes, thumb_path FROM thumbnail_cache WHERE active_rel_path = ?', [
      activeRelPath,
    ]);
    if (!row) return { found: false, thumbPath: null };
    if (Number(row.mtime_ms) !== mtimeMs || Number(row.size_bytes) !== sizeBytes) {
      return { found: false, thumbPath: null };
    }
    if (row.thumb_path && !fs.existsSync(row.thumb_path)) {
      return { found: false, thumbPath: null };
    }
    return { found: true, thumbPath: row.thumb_path ? String(row.thumb_path) : null };
  }

  setCachedThumbnail(
    activeRelPath: string,
    mtimeMs: number,
    sizeBytes: number,
    thumbPath: string | null
  ): void {
    this.execute(
      `
      INSERT INTO thumbnail_cache(active_rel_path, mtime_ms, size_bytes, thumb_path)
      VALUES(?, ?, ?, ?)
      ON CONFLICT(active_rel_path) DO UPDATE SET
        mtime_ms = excluded.mtime_ms,
        size_bytes = excluded.size_bytes,
        thumb_path = excluded.thumb_path
    `,
      [activeRelPath, mtimeMs, sizeBytes, thumbPath]
    );
    this.save();
  }

  // -------------------- Dismissed DBPF Conflicts --------------------

  listDismissedConflicts(): DismissedConflictRecord[] {
    const vault = this.getActiveVaultKey();
    const rows = this.queryAll(
      `
      SELECT resource_key, note, dismissed_at
      FROM dismissed_conflicts
      WHERE vault_dir = ?
      ORDER BY dismissed_at DESC
    `,
      [vault]
    );
    return rows.map((r) => ({
      resourceKey: String(r.resource_key),
      note: String(r.note ?? ''),
      dismissedAt: String(r.dismissed_at),
    }));
  }

  dismissConflict(resourceKey: string, note = ''): DismissedConflictRecord {
    const vault = this.getActiveVaultKey();
    const now = new Date().toISOString();
    this.execute(
      `
      INSERT INTO dismissed_conflicts (vault_dir, resource_key, note, dismissed_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(vault_dir, resource_key) DO UPDATE SET
        note = excluded.note,
        dismissed_at = excluded.dismissed_at
    `,
      [vault, resourceKey, note, now]
    );
    this.save();
    return { resourceKey, note, dismissedAt: now };
  }

  restoreDismissedConflict(resourceKey: string): void {
    const vault = this.getActiveVaultKey();
    this.execute('DELETE FROM dismissed_conflicts WHERE vault_dir = ? AND resource_key = ?', [
      vault,
      resourceKey,
    ]);
    this.save();
  }

  clearDismissedConflicts(): number {
    const vault = this.getActiveVaultKey();
    const countRow = this.queryOne<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM dismissed_conflicts WHERE vault_dir = ?',
      [vault]
    );
    const cnt = Number(countRow?.cnt ?? 0);
    if (cnt > 0) {
      this.execute('DELETE FROM dismissed_conflicts WHERE vault_dir = ?', [vault]);
      this.save();
    }
    return cnt;
  }

  // -------------------- Mod Profiles (Loadouts) --------------------

  listProfiles(): ModProfileRecord[] {
    const vault = this.getActiveVaultKey();
    const rows = this.queryAll(
      `
      SELECT *
      FROM mod_profiles
      WHERE vault_dir = ?
      ORDER BY updated_at DESC, name COLLATE NOCASE ASC
    `,
      [vault]
    );
    return rows.map((r) => this.mapProfile(r));
  }

  getProfile(id: number): ModProfileRecord | null {
    const row = this.queryOne('SELECT * FROM mod_profiles WHERE id = ?', [id]);
    return row ? this.mapProfile(row) : null;
  }

  saveProfile(input: {
    overwriteId?: number | null;
    name: string;
    description?: string;
    disabledActivePaths: string[];
    enabledActivePaths: string[];
  }): ModProfileRecord {
    const vault = this.getActiveVaultKey();
    const now = new Date().toISOString();
    const cleanName = input.name.trim();
    if (!cleanName) throw new Error('Profile name cannot be empty.');
    const desc = (input.description ?? '').trim();

    if (input.overwriteId != null) {
      const existing = this.getProfile(input.overwriteId);
      if (!existing) throw new Error(`Profile ${input.overwriteId} not found.`);
      this.execute(
        `
        UPDATE mod_profiles
        SET
          name = ?,
          description = ?,
          disabled_paths_json = ?,
          enabled_paths_json = ?,
          enabled_count = ?,
          disabled_count = ?,
          updated_at = ?
        WHERE id = ?
      `,
        [
          cleanName,
          desc,
          JSON.stringify(input.disabledActivePaths),
          JSON.stringify(input.enabledActivePaths),
          input.enabledActivePaths.length,
          input.disabledActivePaths.length,
          now,
          input.overwriteId,
        ]
      );
      this.save();
      return this.getProfile(input.overwriteId)!;
    }

    const id = this.execute(
      `
      INSERT INTO mod_profiles (
        vault_dir, name, description, disabled_paths_json, enabled_paths_json,
        enabled_count, disabled_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
      [
        vault,
        cleanName,
        desc,
        JSON.stringify(input.disabledActivePaths),
        JSON.stringify(input.enabledActivePaths),
        input.enabledActivePaths.length,
        input.disabledActivePaths.length,
        now,
        now,
      ]
    );
    this.save();
    return this.getProfile(id)!;
  }

  markProfileApplied(profileId: number): void {
    const now = new Date().toISOString();
    this.execute('UPDATE mod_profiles SET last_applied_at = ? WHERE id = ?', [now, profileId]);
    this.save();
  }

  deleteProfile(profileId: number): void {
    this.execute('DELETE FROM mod_profiles WHERE id = ?', [profileId]);
    this.save();
  }

  private mapProfile(row: Record<string, unknown>): ModProfileRecord {
    const parseArr = (raw: unknown): string[] => {
      try {
        const arr = JSON.parse(String(raw ?? '[]'));
        return Array.isArray(arr) ? arr.map(String) : [];
      } catch {
        return [];
      }
    };
    const disabledActivePaths = parseArr(row.disabled_paths_json);
    const enabledActivePaths = parseArr(row.enabled_paths_json);
    return {
      id: Number(row.id),
      name: String(row.name),
      description: String(row.description ?? ''),
      disabledActivePaths,
      enabledActivePaths,
      enabledCount: Number(row.enabled_count ?? enabledActivePaths.length),
      disabledCount: Number(row.disabled_count ?? disabledActivePaths.length),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      lastAppliedAt: row.last_applied_at ? String(row.last_applied_at) : null,
    };
  }

  // -------------------- 50/50 Troubleshoot Sessions --------------------

  getActiveTroubleshootSession(): TroubleshootSessionRecord | null {
    const vault = this.getActiveVaultKey();
    const row = this.queryOne(
      `
      SELECT *
      FROM troubleshoot_sessions
      WHERE vault_dir = ? AND status IN ('active', 'found')
      ORDER BY id DESC
      LIMIT 1
    `,
      [vault]
    );
    return row ? this.mapTroubleshootSession(row) : null;
  }

  createTroubleshootSession(input: {
    scopeLabel: string;
    baselineDisabledPaths: string[];
    suspects: string[];
    cleared: string[];
    activeHalf: string[];
    parkedHalf: string[];
    status?: 'active' | 'found';
    culpritPath?: string | null;
  }): TroubleshootSessionRecord {
    const vault = this.getActiveVaultKey();
    const now = new Date().toISOString();
    // Cancel any leftover active sessions in this vault
    this.execute(
      "UPDATE troubleshoot_sessions SET status = 'cancelled', updated_at = ? WHERE vault_dir = ? AND status IN ('active', 'found')",
      [now, vault]
    );
    const id = this.execute(
      `
      INSERT INTO troubleshoot_sessions (
        vault_dir, status, scope_label, baseline_disabled_json,
        suspects_json, cleared_json, active_half_json, parked_half_json,
        round_number, history_json, culprit_path, started_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, '[]', ?, ?, ?)
    `,
      [
        vault,
        input.status ?? 'active',
        input.scopeLabel,
        JSON.stringify(input.baselineDisabledPaths),
        JSON.stringify(input.suspects),
        JSON.stringify(input.cleared),
        JSON.stringify(input.activeHalf),
        JSON.stringify(input.parkedHalf),
        input.culpritPath ?? null,
        now,
        now,
      ]
    );
    this.save();
    return this.getTroubleshootSessionById(id)!;
  }

  getTroubleshootSessionById(id: number): TroubleshootSessionRecord | null {
    const row = this.queryOne('SELECT * FROM troubleshoot_sessions WHERE id = ?', [id]);
    return row ? this.mapTroubleshootSession(row) : null;
  }

  updateTroubleshootSession(
    id: number,
    patch: Partial<{
      status: 'active' | 'found' | 'restored' | 'cancelled';
      suspects: string[];
      cleared: string[];
      activeHalf: string[];
      parkedHalf: string[];
      roundNumber: number;
      history: TroubleshootRoundRecord[];
      culpritPath: string | null;
    }>
  ): TroubleshootSessionRecord {
    const sets: string[] = [];
    const params: (string | number | null)[] = [];
    const add = (col: string, val: string | number | null) => {
      sets.push(`${col} = ?`);
      params.push(val);
    };

    if (patch.status !== undefined) add('status', patch.status);
    if (patch.suspects !== undefined) add('suspects_json', JSON.stringify(patch.suspects));
    if (patch.cleared !== undefined) add('cleared_json', JSON.stringify(patch.cleared));
    if (patch.activeHalf !== undefined) add('active_half_json', JSON.stringify(patch.activeHalf));
    if (patch.parkedHalf !== undefined) add('parked_half_json', JSON.stringify(patch.parkedHalf));
    if (patch.roundNumber !== undefined) add('round_number', patch.roundNumber);
    if (patch.history !== undefined) add('history_json', JSON.stringify(patch.history));
    if (patch.culpritPath !== undefined) add('culprit_path', patch.culpritPath);
    add('updated_at', new Date().toISOString());

    params.push(id);
    this.execute(`UPDATE troubleshoot_sessions SET ${sets.join(', ')} WHERE id = ?`, params);
    this.save();
    return this.getTroubleshootSessionById(id)!;
  }

  private mapTroubleshootSession(row: Record<string, unknown>): TroubleshootSessionRecord {
    const parseStrArr = (raw: unknown): string[] => {
      try {
        const arr = JSON.parse(String(raw ?? '[]'));
        return Array.isArray(arr) ? arr.map(String) : [];
      } catch {
        return [];
      }
    };
    let history: TroubleshootRoundRecord[] = [];
    try {
      const parsed = JSON.parse(String(row.history_json ?? '[]'));
      if (Array.isArray(parsed)) history = parsed;
    } catch {
      // ignore
    }
    const suspects = parseStrArr(row.suspects_json);
    const estimatedRoundsLeft =
      suspects.length <= 1 ? 0 : Math.ceil(Math.log2(suspects.length));

    return {
      id: Number(row.id),
      status: String(row.status) as TroubleshootSessionRecord['status'],
      scopeLabel: String(row.scope_label ?? 'All Enabled Mods'),
      baselineDisabledPaths: parseStrArr(row.baseline_disabled_json),
      suspects,
      cleared: parseStrArr(row.cleared_json),
      activeHalf: parseStrArr(row.active_half_json),
      parkedHalf: parseStrArr(row.parked_half_json),
      roundNumber: Number(row.round_number ?? 1),
      estimatedRoundsLeft,
      history,
      culpritPath: row.culprit_path ? String(row.culprit_path) : null,
      startedAt: String(row.started_at),
      updatedAt: String(row.updated_at),
    };
  }

  // -------------------- Phase 8: Creator Collections & Safety Backup --------------------

  /**
   * Merge newly discovered page dependencies into a tracked mod without erasing user-added ones.
   */
  mergeTrackedModDependencies(trackedModId: number, incoming: ModRequirement[]): void {
    if (!incoming || incoming.length === 0) return;
    const existing = this.getTrackedMod(trackedModId);
    if (!existing) return;
    const discoveredPacks = this.getSettings().discoveredPacks ?? [];
    const map = new Map<string, ModRequirement>();
    for (const d of existing.dependencies ?? []) {
      const cleanName = sanitizeModDependencyName(d.name);
      const key = cleanName.toLowerCase();
      if (key) map.set(key, { name: cleanName, url: d.url ?? null });
    }
    let changed = false;
    for (const d of incoming) {
      if (!d.name) continue;
      if (
        !isValidModDependencyName(d.name, {
          hasExplicitLink: Boolean(d.url),
          discoveredPacks,
        })
      ) {
        continue;
      }
      const name = sanitizeModDependencyName(d.name);
      if (!name) continue;
      const key = name.toLowerCase();
      const prev = map.get(key);
      if (!prev) {
        map.set(key, { name, url: d.url?.trim() || null });
        changed = true;
      } else if (!prev.url && d.url?.trim()) {
        map.set(key, { name: prev.name, url: d.url.trim() });
        changed = true;
      }
    }
    if (changed) {
      this.updateTrackedMod(trackedModId, { dependencies: [...map.values()] });
    }
  }

  /**
   * Remove a single dependency entry by name from a tracked mod (1-click Dismiss in Health & Tools).
   */
  removeTrackedModDependency(trackedModId: number, dependencyName: string): void {
    const existing = this.getTrackedMod(trackedModId);
    if (!existing) return;
    const target = dependencyName.trim().toLowerCase();
    const filtered = (existing.dependencies ?? []).filter(
      (d) => d.name.trim().toLowerCase() !== target
    );
    this.updateTrackedMod(trackedModId, { dependencies: filtered });
  }

  /**
   * Rename or merge one creator handle into another across all tracked mods and creator collections
   * (e.g. merging "deaderpool_mccc" into "Deaderpool"), preserving all catalog URLs & ignored items.
   */
  renameOrMergeAuthor(
    fromAuthorName: string,
    toAuthorName: string
  ): { updatedMods: number; targetAuthorName: string } {
    const vault = this.getActiveVaultKey();
    const fromKey = normalizeAuthorKey(fromAuthorName);
    const cleanTarget = toAuthorName.trim();
    const toKey = normalizeAuthorKey(cleanTarget);
    if (!fromKey || !toKey) {
      throw new Error('Author name cannot be empty.');
    }

    const mods = this.listTrackedMods().filter((m) => normalizeAuthorKey(m.author) === fromKey);
    for (const m of mods) {
      this.execute('UPDATE tracked_mods SET author = ? WHERE id = ?', [cleanTarget, m.id]);
    }

    const fromCol = this.getCreatorCollection(fromKey);
    const toCol = this.getCreatorCollection(toKey);
    if (fromCol && fromKey !== toKey) {
      const mergedLinksMap = new Map<string, CreatorCatalogLink>();
      for (const link of [...(toCol?.catalogUrls ?? []), ...(fromCol.catalogUrls ?? [])]) {
        const u = link.url.trim();
        if (!u) continue;
        const k = u.toLowerCase();
        if (!mergedLinksMap.has(k)) {
          mergedLinksMap.set(k, {
            url: u,
            label: link.label?.trim() || undefined,
            platform: link.platform || detectSourceSite(u),
          });
        }
      }
      const mergedIgnored = Array.from(
        new Set([...(toCol?.ignoredItems ?? []), ...(fromCol.ignoredItems ?? [])])
      );
      const mergedNotes = [toCol?.notes, fromCol.notes]
        .map((n) => (n || '').trim())
        .filter(Boolean)
        .join(' | ');

      this.upsertCreatorCollection({
        authorName: cleanTarget,
        catalogUrls: [...mergedLinksMap.values()],
        notes: mergedNotes,
        ignoredItems: mergedIgnored,
      });
      this.execute('DELETE FROM creator_collections WHERE vault_dir = ? AND author_key = ?', [
        vault,
        fromKey,
      ]);
    } else if (fromCol && fromKey === toKey && fromCol.authorName !== cleanTarget) {
      this.upsertCreatorCollection({
        authorName: cleanTarget,
        catalogUrls: fromCol.catalogUrls,
        notes: fromCol.notes,
        ignoredItems: fromCol.ignoredItems,
      });
    }

    this.save();
    return { updatedMods: mods.length, targetAuthorName: cleanTarget };
  }

  // -------------------- v0.8.1: Cached Diagnostic Reports (Per-Vault) --------------------

  saveCachedReport(
    kind: CachedReportKind,
    payload: HealthReport | DependencyCheckReport | TrayInspectReport | ExceptionScanResult
  ): void {
    const vault = this.getActiveVaultKey();
    const scannedAt = payload.scannedAt || new Date().toISOString();
    this.execute(
      `
      INSERT INTO cached_reports (vault_dir, report_kind, payload_json, scanned_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(vault_dir, report_kind) DO UPDATE SET
        payload_json = excluded.payload_json,
        scanned_at = excluded.scanned_at
    `,
      [vault, kind, JSON.stringify(payload), scannedAt]
    );
    this.save();
  }

  getCachedReport<T>(kind: CachedReportKind): T | null {
    const vault = this.getActiveVaultKey();
    const row = this.queryOne<{ payload_json: string }>(
      'SELECT payload_json FROM cached_reports WHERE vault_dir = ? AND report_kind = ?',
      [vault, kind]
    );
    if (!row?.payload_json) return null;
    try {
      return JSON.parse(String(row.payload_json)) as T;
    } catch {
      return null;
    }
  }

  getAllCachedReports(): CachedReportsBundle {
    return {
      health: this.getCachedReport<HealthReport>('health'),
      dependencies: this.getCachedReport<DependencyCheckReport>('dependencies'),
      tray: this.getCachedReport<TrayInspectReport>('tray'),
      exceptions: this.getCachedReport<ExceptionScanResult>('exceptions'),
    };
  }

  /**
   * Take an on-demand safety snapshot of the SQLite database before destructive restores.
   */
  createSafetyBackup(label: string): string | null {
    try {
      this.save();
      if (!fs.existsSync(this.dbPath)) return null;
      const backupsDir = path.join(path.dirname(this.dbPath), 'db-backups');
      fs.mkdirSync(backupsDir, { recursive: true });
      const safeLabel = label.replace(/[^a-z0-9._-]+/gi, '_').slice(0, 40) || 'backup';
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const target = path.join(backupsDir, `plumbob-vault-${safeLabel}-${stamp}.sqlite`);
      fs.copyFileSync(this.dbPath, target);
      return target;
    } catch {
      return null;
    }
  }

  listCreatorCollections(): CreatorCollectionRecord[] {
    const vault = this.getActiveVaultKey();
    const rows = this.queryAll(
      'SELECT * FROM creator_collections WHERE vault_dir = ? ORDER BY lower(author_name) ASC',
      [vault]
    );
    return rows.map((r) => this.mapCreatorCollection(r));
  }

  getCreatorCollection(authorNameOrKey: string): CreatorCollectionRecord | null {
    const vault = this.getActiveVaultKey();
    const key = normalizeAuthorKey(authorNameOrKey);
    const row = this.queryOne(
      'SELECT * FROM creator_collections WHERE vault_dir = ? AND author_key = ?',
      [vault, key]
    );
    return row ? this.mapCreatorCollection(row) : null;
  }

  upsertCreatorCollection(input: {
    authorName: string;
    catalogUrl?: string;
    catalogUrls?: CreatorCatalogLink[];
    platform?: SourceSite;
    notes?: string;
    ignoredItems?: string[];
  }): CreatorCollectionRecord {
    const vault = this.getActiveVaultKey();
    const authorName = input.authorName.trim();
    const authorKey = normalizeAuthorKey(authorName);
    if (!authorKey) throw new Error('Author name cannot be empty.');
    const existing = this.getCreatorCollection(authorKey);
    const now = new Date().toISOString();

    let catalogUrls: CreatorCatalogLink[];
    if (input.catalogUrls !== undefined) {
      const dedup = new Map<string, CreatorCatalogLink>();
      for (const link of input.catalogUrls) {
        const cleanUrl = link.url?.trim();
        if (!cleanUrl) continue;
        const key = cleanUrl.toLowerCase();
        if (!dedup.has(key)) {
          dedup.set(key, {
            url: cleanUrl,
            label: link.label?.trim() || undefined,
            platform: link.platform || detectSourceSite(cleanUrl),
          });
        }
      }
      catalogUrls = [...dedup.values()];
    } else if (input.catalogUrl !== undefined) {
      const cleanUrl = input.catalogUrl.trim();
      const rest = (existing?.catalogUrls ?? []).slice(1);
      catalogUrls = cleanUrl
        ? [
            {
              url: cleanUrl,
              platform: input.platform ?? detectSourceSite(cleanUrl),
            },
            ...rest.filter((r) => r.url.toLowerCase() !== cleanUrl.toLowerCase()),
          ]
        : rest;
    } else {
      catalogUrls = existing?.catalogUrls ?? [];
    }

    const primaryUrl = catalogUrls[0]?.url ?? '';
    const platform: SourceSite =
      catalogUrls[0]?.platform ?? input.platform ?? existing?.platform ?? 'generic';
    const notes = input.notes !== undefined ? input.notes : existing?.notes ?? '';
    const ignoredItems = Array.from(
      new Set((input.ignoredItems ?? existing?.ignoredItems ?? []).map((x) => x.trim()).filter(Boolean))
    );

    this.execute(
      `
      INSERT INTO creator_collections (
        vault_dir, author_key, author_name, catalog_url, catalog_urls_json, platform, notes, ignored_items_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(vault_dir, author_key) DO UPDATE SET
        author_name = excluded.author_name,
        catalog_url = excluded.catalog_url,
        catalog_urls_json = excluded.catalog_urls_json,
        platform = excluded.platform,
        notes = excluded.notes,
        ignored_items_json = excluded.ignored_items_json,
        updated_at = excluded.updated_at
    `,
      [
        vault,
        authorKey,
        authorName,
        primaryUrl,
        JSON.stringify(catalogUrls),
        platform,
        notes,
        JSON.stringify(ignoredItems),
        now,
      ]
    );
    this.save();
    return this.getCreatorCollection(authorKey)!;
  }

  deleteCreatorCollection(authorKeyOrName: string): void {
    const vault = this.getActiveVaultKey();
    const key = normalizeAuthorKey(authorKeyOrName);
    this.execute('DELETE FROM creator_collections WHERE vault_dir = ? AND author_key = ?', [
      vault,
      key,
    ]);
    this.save();
  }

  toggleCreatorIgnoredItem(
    authorName: string,
    itemKey: string,
    ignored: boolean
  ): CreatorCollectionRecord {
    const existing = this.getCreatorCollection(authorName);
    const set = new Set(existing?.ignoredItems ?? []);
    if (ignored) set.add(itemKey.trim());
    else set.delete(itemKey.trim());
    return this.upsertCreatorCollection({
      authorName: existing?.authorName || authorName,
      ignoredItems: [...set],
    });
  }

  private mapCreatorCollection(row: Record<string, unknown>): CreatorCollectionRecord {
    let ignoredItems: string[] = [];
    try {
      const parsed = JSON.parse(String(row.ignored_items_json ?? '[]'));
      if (Array.isArray(parsed)) ignoredItems = parsed.map(String).filter(Boolean);
    } catch {
      ignoredItems = [];
    }
    const legacyUrl = String(row.catalog_url ?? '').trim();
    let catalogUrls: CreatorCatalogLink[] = [];
    try {
      const parsedLinks = JSON.parse(String(row.catalog_urls_json ?? '[]'));
      if (Array.isArray(parsedLinks)) {
        catalogUrls = parsedLinks
          .filter(
            (x): x is { url: string; label?: string; platform?: SourceSite } =>
              Boolean(x) && typeof x === 'object' && typeof (x as { url?: unknown }).url === 'string' && (x as { url: string }).url.trim().length > 0
          )
          .map((x) => ({
            url: x.url.trim(),
            label: x.label?.trim() || undefined,
            platform: (x.platform as SourceSite) || detectSourceSite(x.url.trim()),
          }));
      }
    } catch {
      catalogUrls = [];
    }
    if (catalogUrls.length === 0 && legacyUrl) {
      catalogUrls = [
        {
          url: legacyUrl,
          platform: ((row.platform as SourceSite) || detectSourceSite(legacyUrl)) as SourceSite,
        },
      ];
    }
    return {
      id: Number(row.id),
      authorKey: String(row.author_key),
      authorName: String(row.author_name),
      catalogUrl: catalogUrls[0]?.url ?? legacyUrl,
      catalogUrls,
      platform: (catalogUrls[0]?.platform ?? (row.platform as SourceSite) ?? 'generic') as SourceSite,
      notes: String(row.notes ?? ''),
      ignoredItems,
      updatedAt: String(row.updated_at ?? ''),
    };
  }

  // -------------------- v0.8.2: Persisted Compare Page Creator Catalog Cache --------------------

  saveCreatorCatalogCache(input: {
    authorName: string;
    originUrl: string;
    items: BrowserCatalogItem[];
    pagesScanned: number;
    nextPageUrl?: string | null;
    patreonPostsUrl?: string | null;
    patreonCollections?: PatreonCollectionLink[];
  }): CreatorCatalogCacheRecord {
    const vault = this.getActiveVaultKey();
    const authorName = input.authorName.trim() || 'Creator';
    const authorKey = normalizeAuthorKey(authorName) || 'creator';
    let originHost = '';
    try {
      originHost = new URL(input.originUrl).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      originHost = '';
    }
    const dedup = new Map<string, BrowserCatalogItem>();
    for (const item of input.items) {
      if (!item?.url || !item?.title) continue;
      const key = item.url.split('#')[0].split('?')[0].toLowerCase();
      if (!dedup.has(key)) {
        dedup.set(key, item);
      }
    }
    const cleanItems = [...dedup.values()];
    const cleanCollections = (input.patreonCollections ?? []).filter((c) => c?.url && c?.title);
    const updatedAt = new Date().toISOString();

    this.execute(
      `
      INSERT INTO creator_catalog_cache (
        vault_dir, author_key, author_name, origin_url, origin_host, items_json,
        pages_scanned, next_page_url, patreon_posts_url, patreon_collections_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(vault_dir, author_key) DO UPDATE SET
        author_name = excluded.author_name,
        origin_url = excluded.origin_url,
        origin_host = excluded.origin_host,
        items_json = excluded.items_json,
        pages_scanned = excluded.pages_scanned,
        next_page_url = excluded.next_page_url,
        patreon_posts_url = excluded.patreon_posts_url,
        patreon_collections_json = excluded.patreon_collections_json,
        updated_at = excluded.updated_at
    `,
      [
        vault,
        authorKey,
        authorName,
        input.originUrl.trim(),
        originHost,
        JSON.stringify(cleanItems),
        Math.max(1, Math.round(input.pagesScanned || 1)),
        input.nextPageUrl ?? null,
        input.patreonPostsUrl ?? null,
        JSON.stringify(cleanCollections),
        updatedAt,
      ]
    );
    this.save();
    return this.getCreatorCatalogCache(authorKey)!;
  }

  getCreatorCatalogCache(authorKeyOrName: string): CreatorCatalogCacheRecord | null {
    const vault = this.getActiveVaultKey();
    const key = normalizeAuthorKey(authorKeyOrName);
    if (!key) return null;
    const row = this.queryOne(
      'SELECT * FROM creator_catalog_cache WHERE vault_dir = ? AND author_key = ?',
      [vault, key]
    );
    return row ? this.mapCreatorCatalogCache(row) : null;
  }

  listCreatorCatalogCaches(): CreatorCatalogCacheRecord[] {
    const vault = this.getActiveVaultKey();
    const rows = this.queryAll(
      'SELECT * FROM creator_catalog_cache WHERE vault_dir = ? ORDER BY updated_at DESC',
      [vault]
    );
    return rows.map((r) => this.mapCreatorCatalogCache(r));
  }

  deleteCreatorCatalogCache(authorKeyOrName: string): void {
    const vault = this.getActiveVaultKey();
    const key = normalizeAuthorKey(authorKeyOrName);
    if (!key) return;
    this.execute('DELETE FROM creator_catalog_cache WHERE vault_dir = ? AND author_key = ?', [
      vault,
      key,
    ]);
    this.save();
  }

  private mapCreatorCatalogCache(row: Record<string, unknown>): CreatorCatalogCacheRecord {
    let items: BrowserCatalogItem[] = [];
    try {
      const parsed = JSON.parse(String(row.items_json ?? '[]'));
      if (Array.isArray(parsed)) items = parsed as BrowserCatalogItem[];
    } catch {
      items = [];
    }
    let patreonCollections: PatreonCollectionLink[] = [];
    try {
      const parsedCols = JSON.parse(String(row.patreon_collections_json ?? '[]'));
      if (Array.isArray(parsedCols)) patreonCollections = parsedCols as PatreonCollectionLink[];
    } catch {
      patreonCollections = [];
    }
    return {
      authorKey: String(row.author_key),
      authorName: String(row.author_name),
      originUrl: String(row.origin_url ?? ''),
      originHost: String(row.origin_host ?? ''),
      items,
      pagesScanned: Number(row.pages_scanned ?? 1),
      nextPageUrl: row.next_page_url ? String(row.next_page_url) : null,
      patreonPostsUrl: row.patreon_posts_url ? String(row.patreon_posts_url) : null,
      patreonCollections,
      updatedAt: String(row.updated_at ?? ''),
    };
  }

  // -------------------- v0.8.2: Dismissed Compatibility Advisories --------------------

  listDismissedAdvisories(): string[] {
    const vault = this.getActiveVaultKey();
    const rows = this.queryAll<{ advisory_id: string }>(
      'SELECT advisory_id FROM dismissed_advisories WHERE vault_dir = ? ORDER BY dismissed_at DESC',
      [vault]
    );
    return rows.map((r) => String(r.advisory_id));
  }

  dismissAdvisory(advisoryId: string): string[] {
    const vault = this.getActiveVaultKey();
    const clean = advisoryId.trim();
    if (!clean) return this.listDismissedAdvisories();
    this.execute(
      `
      INSERT INTO dismissed_advisories (vault_dir, advisory_id, dismissed_at)
      VALUES (?, ?, ?)
      ON CONFLICT(vault_dir, advisory_id) DO UPDATE SET dismissed_at = excluded.dismissed_at
    `,
      [vault, clean, new Date().toISOString()]
    );
    this.save();
    return this.listDismissedAdvisories();
  }

  restoreDismissedAdvisory(advisoryId: string): string[] {
    const vault = this.getActiveVaultKey();
    this.execute('DELETE FROM dismissed_advisories WHERE vault_dir = ? AND advisory_id = ?', [
      vault,
      advisoryId.trim(),
    ]);
    this.save();
    return this.listDismissedAdvisories();
  }
}
