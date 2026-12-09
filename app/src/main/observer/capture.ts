// Full-screen capture of the primary display via desktopCapturer.
// Used by the observer loop and by the computer-use executor.
import { desktopCapturer, screen, type NativeImage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

export interface Capture {
  png: Buffer;
  /** Saved file path (null if not persisted). */
  path: string | null;
  /** Image size in px (what the model sees). */
  width: number;
  height: number;
  /** Multiply image px by this to get screen points (for input injection). */
  pxToPoints: number;
  /** 64-bit average hash for cheap "did the screen change?" checks. */
  hash: string;
}

export async function captureScreen(opts: {
  maxEdge: number;
  saveDir?: string;
}): Promise<Capture> {
  const display = screen.getPrimaryDisplay();
  const { width: wPt, height: hPt } = display.size;
  const scale = Math.min(1, opts.maxEdge / Math.max(wPt, hPt));
  const thumb = {
    width: Math.round(wPt * scale),
    height: Math.round(hPt * scale),
  };

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: thumb,
  });
  const src =
    sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
  if (!src || src.thumbnail.isEmpty()) {
    throw new Error(
      'screen capture failed (is Screen Recording permission granted?)',
    );
  }
  const img = src.thumbnail;
  const { width, height } = img.getSize();
  const png = img.toPNG();

  let filePath: string | null = null;
  if (opts.saveDir) {
    fs.mkdirSync(opts.saveDir, { recursive: true });
    filePath = path.join(
      opts.saveDir,
      `${new Date().toISOString().replace(/[:.]/g, '-')}.png`,
    );
    fs.writeFileSync(filePath, png);
  }
  return {
    png,
    path: filePath,
    width,
    height,
    pxToPoints: wPt / width,
    hash: aHash(img),
  };
}

function aHash(img: NativeImage): string {
  const small = img.resize({ width: 8, height: 8, quality: 'good' }).toBitmap(); // BGRA
  const lum: number[] = [];
  for (let i = 0; i < small.length; i += 4) {
    lum.push(0.114 * small[i] + 0.587 * small[i + 1] + 0.299 * small[i + 2]);
  }
  const mean = lum.reduce((a, b) => a + b, 0) / lum.length;
  let bits = 0n;
  for (const l of lum) bits = (bits << 1n) | (l > mean ? 1n : 0n);
  return bits.toString(16).padStart(16, '0');
}

/** Hamming distance between two hashes from aHash. */
export function hashDistance(a: string, b: string): number {
  let x = BigInt('0x' + a) ^ BigInt('0x' + b);
  let n = 0;
  while (x) {
    n += Number(x & 1n);
    x >>= 1n;
  }
  return n;
}
