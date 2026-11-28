import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AppDatabase } from './db';
import { extractPackageThumbnail } from './dbpf';

/**
 * Extracts and caches 2D thumbnails for .package files (with localthumbcache.package fallback),
 * returning a base64 data URL ready for <img> rendering in React.
 */
export class ThumbnailService {
  constructor(
    private db: AppDatabase,
    private cacheDir: string
  ) {
    fs.mkdirSync(cacheDir, { recursive: true });
  }

  getThumbnailDataUrl(
    modsDir: string,
    gameDataDir: string | null,
    fileId: number
  ): string | null {
    const file = this.db.getModFile(fileId);
    if (!file || file.fileType !== 'package') return null;

    const cached = this.db.getCachedThumbnail(file.activeRelPath, file.mtimeMs, file.sizeBytes);
    if (cached.found) {
      if (!cached.thumbPath) return null;
      return fileToDataUrl(cached.thumbPath);
    }

    const absPath = path.join(modsDir, file.relPath);
    if (!fs.existsSync(absPath)) return null;

    const thumbCachePkg = gameDataDir
      ? path.join(gameDataDir, 'localthumbcache.package')
      : path.join(path.dirname(modsDir), 'localthumbcache.package');

    const extracted = extractPackageThumbnail(absPath, thumbCachePkg);
    if (!extracted) {
      this.db.setCachedThumbnail(file.activeRelPath, file.mtimeMs, file.sizeBytes, null);
      return null;
    }

    const hash = crypto.createHash('sha1').update(file.activeRelPath).digest('hex');
    const ext = extracted.mimeType === 'image/png' ? 'png' : 'jpg';
    const outPath = path.join(this.cacheDir, `${hash}.${ext}`);
    fs.writeFileSync(outPath, extracted.buffer);

    this.db.setCachedThumbnail(file.activeRelPath, file.mtimeMs, file.sizeBytes, outPath);
    return `data:${extracted.mimeType};base64,${extracted.buffer.toString('base64')}`;
  }
}

function fileToDataUrl(filePath: string): string | null {
  try {
    const buf = fs.readFileSync(filePath);
    const mime = filePath.endsWith('.png') ? 'image/png' : 'image/jpeg';
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}
