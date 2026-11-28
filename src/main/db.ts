import fs from 'node:fs';
import path from 'node:path';
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import type {
  AppSettings,
  DirectDownloadStatus,
  ModCategory,
  ModFileRecord,
  OwnershipMode,
  SourceSite,
  TrackedModRecord,
  TrackModInput,
  UpdateDiffSummary,
  UpdateHistoryRecord,
  UpdateStatus,
} from '../shared/types';

let sqlJsPromise: Promise<SqlJsStatic> | null = null;

function normalizeVaultDir(dir: string | null | undefined): string {
  if (!dir || !dir.trim()) return '';
  return path.resolve(dir).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function getSqlJs(): Promise<SqlJsStatic> {
  if (!sqlJsPromise) {
    sqlJsPromise = initSqlJs({
      locateFile: (file: string) => {
        // Resolve sql-wasm.wasm reliably in both dev, tests, and packaged Electron
        const candidates = [
          path.join(__dirname, '..', 'node_modules', 'sql.js', 'dist', file),
          path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', file),
        ];
        for (const candidate of candidates) {
          if (fs.existsSync(candidate)) return candidate;
        }
        return require.resolve(`sql.js/dist/${file}`);
      },
    });
  }
  return sqlJsPromise;
}

export class AppDatabase {
  private db: Database;
  private dbPath: string;
  private dirty = false;

  private constructor(db: Database, dbPath: string) {
    this.db = db;
    this.dbPath = dbPath;
  }

  static async open(dbPath: string): Promise<AppDatabase> {
    const SQL = await getSqlJs();
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });

    let db: Database;
    if (fs.existsSync(dbPath)) {
      const fileBytes = fs.readFileSync(dbPath);
      db = new SQL.Database(fileBytes);
    } else {
      db = new SQL.Database();
    }

    const instance = new AppDatabase(db, dbPath);
    instance.migrate();
    instance.save();
    return instance;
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
        installed_version TEXT,
        remote_version TEXT,
        remote_updated_at TEXT,
        last_checked_at TEXT,
        update_status TEXT NOT NULL DEFAULT 'unknown',
        direct_download_status TEXT NOT NULL DEFAULT 'unknown',
        last_error TEXT,
        is_disabled INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT ''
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
    // Upgrade any previously saved generic Patreon URLs to first-class 'patreon' source_site
    this.db.run(
      "UPDATE tracked_mods SET source_site = 'patreon' WHERE source_site = 'generic' AND lower(source_url) LIKE '%patreon.com%'"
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

  save(): void {
    if (!this.dirty && fs.existsSync(this.dbPath)) return;
    const data = this.db.export();
    const tmpPath = `${this.dbPath}.tmp`;
    fs.writeFileSync(tmpPath, Buffer.from(data));
    fs.renameSync(tmpPath, this.dbPath);
    this.dirty = false;
  }

  close(): void {
    this.save();
    this.db.close();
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

  getSettings(): AppSettings {
    const rows = this.queryAll<{ key: string; value: string }>('SELECT key, value FROM settings');
    const map = new Map(rows.map((r) => [r.key, r.value]));
    return {
      modsDir: map.get('modsDir') || null,
      gameDataDir: map.get('gameDataDir') || null,
      sandboxModsDir: map.get('sandboxModsDir') || null,
      curseforgeApiKey: map.get('curseforgeApiKey') || '',
      autoFlattenArchives: map.get('autoFlattenArchives') !== 'false',
      sandboxMode: map.get('sandboxMode') === 'true',
      adBlockerEnabled: map.get('adBlockerEnabled') !== 'false',
    };
  }

  updateSettings(partial: Partial<AppSettings>): AppSettings {
    const entries: Array<[string, string]> = [];
    if (partial.modsDir !== undefined) entries.push(['modsDir', partial.modsDir ?? '']);
    if (partial.gameDataDir !== undefined) entries.push(['gameDataDir', partial.gameDataDir ?? '']);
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
    if (partial.adBlockerEnabled !== undefined) {
      entries.push(['adBlockerEnabled', String(partial.adBlockerEnabled)]);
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
    return {
      id: Number(row.id),
      name: String(row.name),
      author: String(row.author ?? ''),
      installRelDir: String(row.install_rel_dir ?? ''),
      ownershipMode: (row.ownership_mode as OwnershipMode) || 'folder',
      sourceSite: (row.source_site as SourceSite) || 'generic',
      sourceUrl: String(row.source_url ?? ''),
      sourceExternalId: row.source_external_id ? String(row.source_external_id) : null,
      installedVersion: row.installed_version ? String(row.installed_version) : null,
      remoteVersion: row.remote_version ? String(row.remote_version) : null,
      remoteUpdatedAt: row.remote_updated_at ? String(row.remote_updated_at) : null,
      lastCheckedAt: row.last_checked_at ? String(row.last_checked_at) : null,
      updateStatus: (row.update_status as UpdateStatus) || 'unknown',
      directDownloadStatus: (row.direct_download_status as DirectDownloadStatus) || 'unknown',
      lastError: row.last_error ? String(row.last_error) : null,
      isDisabled: Number(row.is_disabled) === 1,
      notes: String(row.notes ?? ''),
      filesCount: Number(row.files_count ?? 0),
      disabledFilesCount: Number(row.disabled_files_count ?? 0),
    };
  }

  listTrackedMods(): TrackedModRecord[] {
    const vault = this.getActiveVaultKey();
    const rows = this.queryAll(
      `
      SELECT
        tm.*,
        COUNT(mf.id) AS files_count,
        COALESCE(SUM(CASE WHEN mf.is_disabled = 1 THEN 1 ELSE 0 END), 0) AS disabled_files_count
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
        COALESCE(SUM(CASE WHEN mf.is_disabled = 1 THEN 1 ELSE 0 END), 0) AS disabled_files_count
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
    const id = this.execute(
      `
      INSERT INTO tracked_mods (
        vault_dir, name, author, install_rel_dir, ownership_mode, source_site, source_url,
        source_external_id, installed_version, remote_version, remote_updated_at,
        direct_download_status, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        input.installedVersion ?? null,
        input.remoteVersion ?? null,
        input.remoteUpdatedAt ?? null,
        input.directDownloadStatus ?? 'unknown',
        input.notes ?? '',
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
      installedVersion: string | null;
      remoteVersion: string | null;
      remoteUpdatedAt: string | null;
      lastCheckedAt: string | null;
      updateStatus: UpdateStatus;
      directDownloadStatus: DirectDownloadStatus;
      lastError: string | null;
      isDisabled: boolean;
      notes: string;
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
    if (patch.installedVersion !== undefined) add('installed_version', patch.installedVersion);
    if (patch.remoteVersion !== undefined) add('remote_version', patch.remoteVersion);
    if (patch.remoteUpdatedAt !== undefined) add('remote_updated_at', patch.remoteUpdatedAt);
    if (patch.lastCheckedAt !== undefined) add('last_checked_at', patch.lastCheckedAt);
    if (patch.updateStatus !== undefined) add('update_status', patch.updateStatus);
    if (patch.directDownloadStatus !== undefined) {
      add('direct_download_status', patch.directDownloadStatus);
    }
    if (patch.lastError !== undefined) add('last_error', patch.lastError);
    if (patch.isDisabled !== undefined) add('is_disabled', patch.isDisabled ? 1 : 0);
    if (patch.notes !== undefined) add('notes', patch.notes);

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
}
