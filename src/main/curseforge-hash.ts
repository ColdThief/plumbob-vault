import fs from 'node:fs';

const MULTIPLEX = 1540483477;
const CHUNK_SIZE = 64 * 1024;

function isWhitespaceByte(b: number): boolean {
  return b === 0x09 || b === 0x0a || b === 0x0d || b === 0x20;
}

/**
 * Compute CurseForge's official MurmurHash2 (seed 1, whitespace bytes 0x09/0x0A/0x0D/0x20 stripped)
 * 32-bit unsigned fingerprint from an in-memory Buffer.
 */
export function calculateCurseForgeFingerprintBuffer(buf: Buffer): number {
  let normalizedLen = 0;
  for (let i = 0; i < buf.length; i++) {
    if (!isWhitespaceByte(buf[i])) normalizedLen += 1;
  }

  let num2 = (1 ^ normalizedLen) >>> 0;
  let num3 = 0;
  let num4 = 0;

  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    if (!isWhitespaceByte(b)) {
      num3 = (num3 | (b << num4)) >>> 0;
      num4 += 8;
      if (num4 === 32) {
        const num6 = Math.imul(num3, MULTIPLEX) >>> 0;
        const num7 = Math.imul(num6 ^ (num6 >>> 24), MULTIPLEX) >>> 0;
        num2 = ((Math.imul(num2, MULTIPLEX) >>> 0) ^ num7) >>> 0;
        num3 = 0;
        num4 = 0;
      }
    }
  }

  if (num4 > 0) {
    num2 = Math.imul(num2 ^ num3, MULTIPLEX) >>> 0;
  }

  const num6 = Math.imul(num2 ^ (num2 >>> 13), MULTIPLEX) >>> 0;
  return (num6 ^ (num6 >>> 15)) >>> 0;
}

/**
 * Memory-safe 2-pass streaming CurseForge MurmurHash2 fingerprint calculation for files of any size
 * (reads in 64KB chunks so even multi-hundred-MB .package files use minimal RAM).
 */
export function calculateCurseForgeFingerprintFile(absPath: string): number {
  const chunk = Buffer.allocUnsafe(CHUNK_SIZE);
  const fd = fs.openSync(absPath, 'r');
  try {
    // Pass 1: count non-whitespace bytes
    let normalizedLen = 0;
    let offset = 0;
    while (true) {
      const bytesRead = fs.readSync(fd, chunk, 0, CHUNK_SIZE, offset);
      if (bytesRead <= 0) break;
      for (let i = 0; i < bytesRead; i++) {
        if (!isWhitespaceByte(chunk[i])) normalizedLen += 1;
      }
      offset += bytesRead;
    }

    // Pass 2: MurmurHash2 fold across chunks
    let num2 = (1 ^ normalizedLen) >>> 0;
    let num3 = 0;
    let num4 = 0;
    offset = 0;

    while (true) {
      const bytesRead = fs.readSync(fd, chunk, 0, CHUNK_SIZE, offset);
      if (bytesRead <= 0) break;
      for (let i = 0; i < bytesRead; i++) {
        const b = chunk[i];
        if (!isWhitespaceByte(b)) {
          num3 = (num3 | (b << num4)) >>> 0;
          num4 += 8;
          if (num4 === 32) {
            const num6 = Math.imul(num3, MULTIPLEX) >>> 0;
            const num7 = Math.imul(num6 ^ (num6 >>> 24), MULTIPLEX) >>> 0;
            num2 = ((Math.imul(num2, MULTIPLEX) >>> 0) ^ num7) >>> 0;
            num3 = 0;
            num4 = 0;
          }
        }
      }
      offset += bytesRead;
    }

    if (num4 > 0) {
      num2 = Math.imul(num2 ^ num3, MULTIPLEX) >>> 0;
    }

    const num6 = Math.imul(num2 ^ (num2 >>> 13), MULTIPLEX) >>> 0;
    return (num6 ^ (num6 >>> 15)) >>> 0;
  } finally {
    fs.closeSync(fd);
  }
}
