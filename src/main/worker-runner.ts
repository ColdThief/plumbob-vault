import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type {
  HealthReport,
  ModsFolderPreview,
  ScanProgressEvent,
  ScanResult,
} from '../shared/types';
import type { AppDatabase } from './db';
import { communityDb } from './community-db';
import { evaluateCompatibilityAdvisories } from './compatibility';
import { buildScanResultFromDiscovered } from './scanner';
import {
  executeFingerprintJob,
  executeHealthJob,
  executePreviewJob,
  executeScanJob,
  type WorkerFingerprintOutput,
  type WorkerHealthOutput,
  type WorkerRequest,
  type WorkerScanOutput,
} from './scan-worker';

function resolveCompiledWorkerPath(): string | null {
  const toUnpacked = (p: string) => p.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1');
  const rawCandidates = [
    path.join(__dirname, 'scan-worker.cjs'),
    path.join(process.cwd(), 'dist-electron', 'scan-worker.cjs'),
  ];
  const candidates = rawCandidates.flatMap((c) => [toUnpacked(c), c]);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function runInProcessFallback<T>(
  req: WorkerRequest,
  onProgress?: (evt: ScanProgressEvent) => void
): Promise<T> {
  return Promise.resolve().then(() => {
    if (req.type === 'scan') return executeScanJob(req, onProgress) as unknown as T;
    if (req.type === 'health') return executeHealthJob(req, onProgress) as unknown as T;
    if (req.type === 'fingerprint') return executeFingerprintJob(req, onProgress) as unknown as T;
    return executePreviewJob(req, onProgress) as unknown as T;
  });
}

function runWorkerRequest<T>(
  req: WorkerRequest,
  onProgress?: (evt: ScanProgressEvent) => void
): Promise<T> {
  const workerPath = resolveCompiledWorkerPath();

  // In unit tests (Vitest running .ts directly without dist-electron), execute cleanly in-process
  if (!workerPath || process.env.VITEST === 'true') {
    return runInProcessFallback<T>(req, onProgress);
  }

  return new Promise<T>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(workerPath);
    } catch (spawnErr) {
      console.warn('[worker-runner] Failed to spawn scan worker; falling back in-process:', spawnErr);
      runInProcessFallback<T>(req, onProgress).then(resolve, reject);
      return;
    }
    let settled = false;
    let receivedAnyMessage = false;

    const cleanup = () => {
      void worker.terminate().catch(() => {});
    };

    worker.on(
      'message',
      (
        msg:
          | { kind: 'progress'; event: ScanProgressEvent }
          | { kind: 'result'; data: T }
          | { kind: 'error'; error: string }
      ) => {
        receivedAnyMessage = true;
        if (msg.kind === 'progress') {
          onProgress?.(msg.event);
        } else if (msg.kind === 'result') {
          settled = true;
          cleanup();
          resolve(msg.data);
        } else if (msg.kind === 'error') {
          settled = true;
          cleanup();
          reject(new Error(msg.error));
        }
      }
    );

    worker.on('error', (err) => {
      if (!settled) {
        settled = true;
        cleanup();
        // If the worker crashed during startup before sending any message (e.g. packaging/OS issue),
        // seamlessly fall back to in-process execution so the user's library always loads.
        if (!receivedAnyMessage) {
          console.warn('[worker-runner] Scan worker failed during startup; falling back in-process:', err);
          runInProcessFallback<T>(req, onProgress).then(resolve, reject);
          return;
        }
        reject(err);
      }
    });

    worker.on('exit', (code) => {
      if (!settled) {
        settled = true;
        if (!receivedAnyMessage) {
          console.warn(`[worker-runner] Scan worker exited early (code ${code}); falling back in-process.`);
          runInProcessFallback<T>(req, onProgress).then(resolve, reject);
          return;
        }
        reject(new Error(`Background scan worker exited unexpectedly (code ${code})`));
      }
    });

    worker.postMessage(req);
  });
}

/**
 * Non-blocking Mods/ directory scan running filesystem walk & DBPF categorization
 * in a background Worker Thread with streaming progress updates.
 */
export async function scanModsDirectoryAsync(
  db: AppDatabase,
  modsDir: string,
  onProgress?: (evt: ScanProgressEvent) => void
): Promise<ScanResult> {
  const existingCatMeta = db.getExistingScanMetaMap();
  const existingEntries: Array<
    [string, { sizeBytes: number; mtimeMs: number; detectedCategory: import('../shared/types').ModCategory | null }]
  > = [];
  for (const [k, v] of existingCatMeta.entries()) {
    existingEntries.push([
      k,
      {
        sizeBytes: v.sizeBytes,
        mtimeMs: v.mtimeMs,
        detectedCategory: v.detectedCategory,
      },
    ]);
  }

  const workerOut = await runWorkerRequest<WorkerScanOutput>(
    {
      type: 'scan',
      modsDir,
      existingMeta: existingEntries,
    },
    onProgress
  );

  onProgress?.({
    job: 'scan',
    phase: 'Updating vault index...',
    current: workerOut.discovered.length,
    total: workerOut.discovered.length,
  });

  return buildScanResultFromDiscovered(
    db,
    workerOut.discovered,
    new Set(workerOut.allDirs),
    {
      maxScriptDepth: workerOut.maxScriptDepth,
      maxPackageDepth: workerOut.maxPackageDepth,
    }
  );
}

/**
 * Non-blocking Full Health Scan (depth guard, SHA-256 duplicates, DBPF TGI conflicts,
 * empty folders) running off Electron's main thread with streaming progress updates.
 */
export async function runHealthScanAsync(
  db: AppDatabase,
  modsDir: string,
  onProgress?: (evt: ScanProgressEvent) => void
): Promise<HealthReport> {
  const scan = await scanModsDirectoryAsync(db, modsDir, (evt) =>
    onProgress?.({ ...evt, job: 'health' })
  );

  const healthOut = await runWorkerRequest<WorkerHealthOutput>(
    {
      type: 'health',
      modsDir,
      files: scan.files,
      maxScriptDepth: scan.maxScriptDepth,
      maxPackageDepth: scan.maxPackageDepth,
    },
    onProgress
  );

  if (healthOut.computedHashes.length > 0) {
    db.bulkUpdateFileHashes(healthOut.computedHashes);
  }

  const compatibilityAdvisories = evaluateCompatibilityAdvisories(
    scan.files,
    healthOut.conflictGroups,
    communityDb.getCompatibilityRules()
  );

  return {
    depthIssues: healthOut.depthIssues,
    duplicateGroups: healthOut.duplicateGroups,
    conflictGroups: healthOut.conflictGroups,
    compatibilityAdvisories,
    emptyFolders: healthOut.emptyFolders,
    maxScriptDepth: scan.maxScriptDepth,
    maxPackageDepth: scan.maxPackageDepth,
    scannedAt: new Date().toISOString(),
  };
}

/**
 * Read-only dry-run preview of a Mods folder before connecting it (never modifies files or SQLite).
 */
export async function previewModsFolderAsync(
  modsDir: string,
  onProgress?: (evt: ScanProgressEvent) => void
): Promise<ModsFolderPreview> {
  return runWorkerRequest<ModsFolderPreview>({ type: 'preview', modsDir }, onProgress);
}

/**
 * Compute & cache CurseForge MurmurHash2 fingerprints across all files in the active vault
 * inside the background Worker Thread.
 */
export async function computeCurseForgeFingerprintsAsync(
  db: AppDatabase,
  modsDir: string,
  onProgress?: (evt: ScanProgressEvent) => void
): Promise<WorkerFingerprintOutput> {
  const files = db.listModFiles();
  const out = await runWorkerRequest<WorkerFingerprintOutput>(
    {
      type: 'fingerprint',
      modsDir,
      files: files.map((f) => ({
        fileId: f.id,
        relPath: f.relPath,
        fileName: f.fileName,
        cfFingerprint: f.cfFingerprint ?? null,
      })),
    },
    onProgress
  );

  if (out.newlyComputed.length > 0) {
    db.bulkUpdateCfFingerprints(out.newlyComputed);
  }
  return out;
}
