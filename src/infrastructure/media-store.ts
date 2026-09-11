/**
 * Media policy + safe storage.
 * - MIME allowlist + extension/MIME consistency + magic-byte sniffing
 * - Size caps, safe internal storage keys (never external filenames)
 * - SSRF guard: untrusted URLs are validated (no private-network destinations)
 */
import { promises as fs, createWriteStream, existsSync, mkdirSync } from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { createHash } from 'crypto';
import { lookup as dnsLookup } from 'dns/promises';
import { config, getAllowedMimeList } from '../config';
import { sanitizeFilename, buildStorageKey } from '../domain/identifiers';

export const EXTENSION_BY_MIME: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'audio/ogg': '.ogg',
  'audio/mpeg': '.mp3',
  'video/mp4': '.mp4',
  'application/pdf': '.pdf',
};

function sniffMime(buf: Buffer): string | null {
  if (buf.length < 4) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46) return 'image/webp';
  if (buf.subarray(0, 4).toString('utf8') === 'OggS') return 'audio/ogg';
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) return 'audio/mpeg';
  if (buf.subarray(4, 8).toString('utf8') === 'ftyp') return 'video/mp4';
  if (buf.subarray(0, 4).toString('utf8') === '%PDF') return 'application/pdf';
  return null;
}

export interface MediaValidation {
  ok: boolean;
  mimeType: string;
  filename: string;
  reason?: string;
}

export function validateMediaMeta(opts: {
  declaredMime?: string;
  filename?: string;
  sizeBytes?: number;
  head?: Buffer;
}): MediaValidation {
  const allowed = getAllowedMimeList();
  const size = opts.sizeBytes ?? 0;
  if (size > config.mediaMaxBytes) {
    return { ok: false, mimeType: '', filename: '', reason: `oversize:${size}` };
  }
  const sniffed = opts.head && opts.head.length >= 4 ? sniffMime(opts.head) : null;
  const declared = (opts.declaredMime ?? '').toLowerCase().split(';')[0]?.trim() ?? '';
  const mime = sniffed ?? declared;
  if (!mime) return { ok: false, mimeType: '', filename: '', reason: 'unknown_mime' };
  if (!allowed.includes(mime)) return { ok: false, mimeType: mime, filename: '', reason: 'mime_not_allowed' };
  if (declared && sniffed && declared !== sniffed) {
    return { ok: false, mimeType: sniffed, filename: '', reason: 'mime_mismatch' };
  }
  const ext = EXTENSION_BY_MIME[mime] ?? '';
  let filename = sanitizeFilename(opts.filename, `file${ext}`);
  if (ext && !filename.toLowerCase().endsWith(ext)) filename = `${filename}${ext}`;
  return { ok: true, mimeType: mime, filename };
}

function isPrivateIp(ip: string): boolean {
  if (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1') return true;
  if (/^10\./.test(ip)) return true;
  if (/^192\.168\./.test(ip)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
  if (/^169\.254\./.test(ip)) return true;
  if (/^(fc|fd)[0-9a-f:]*/i.test(ip)) return true;
  if (/^fe80:/i.test(ip)) return true;
  if (/^0\.0\.0\.0/.test(ip)) return true;
  return false;
}

/** SSRF guard for untrusted media URLs: https/http only, limited redirects handled by caller, no private destinations. */
export async function assertSafeMediaUrl(rawUrl: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('ERR_INVALID_MEDIA_URL');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('ERR_MEDIA_URL_SCHEME');
  if (!url.hostname) throw new Error('ERR_INVALID_MEDIA_URL');
  if (isPrivateIp(url.hostname)) throw new Error('ERR_MEDIA_URL_PRIVATE');
  try {
    const addrs = await dnsLookup(url.hostname, { all: true });
    for (const a of addrs) {
      if (isPrivateIp(a.address)) throw new Error('ERR_MEDIA_URL_PRIVATE');
    }
  } catch (e) {
    if (e instanceof Error && e.message === 'ERR_MEDIA_URL_PRIVATE') throw e;
    throw new Error('ERR_MEDIA_URL_DNS');
  }
  return url;
}

export interface StoredMedia {
  storageKey: string;
  absolutePath: string;
  sizeBytes: number;
  sha256: string;
}

function storageRoot(): string {
  const dir = config.mediaStoragePath;
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

function resolveInsideRoot(key: string): string {
  const abs = path.resolve(storageRoot(), key);
  const root = path.resolve(storageRoot());
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('ERR_STORAGE_TRAVERSAL');
  return abs;
}

/** Stream-safe store: writes without holding the whole file twice; hashes on the fly. */
export async function storeBuffer(buffer: Buffer): Promise<StoredMedia> {
  if (buffer.length > config.mediaMaxBytes) throw new Error('ERR_MEDIA_OVERSIZE');
  const key = buildStorageKey();
  const abs = resolveInsideRoot(key);
  mkdirSync(path.dirname(abs), { recursive: true });
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  await fs.writeFile(abs, buffer);
  return { storageKey: key, absolutePath: abs, sizeBytes: buffer.length, sha256 };
}

export async function storeStream(stream: Readable): Promise<StoredMedia> {
  const key = buildStorageKey();
  const abs = resolveInsideRoot(key);
  mkdirSync(path.dirname(abs), { recursive: true });
  const hash = createHash('sha256');
  let size = 0;
  stream.on('data', (chunk: Buffer) => {
    size += chunk.length;
    hash.update(chunk);
    if (size > config.mediaMaxBytes) {
      stream.destroy(new Error('ERR_MEDIA_OVERSIZE'));
    }
  });
  await pipeline(stream, createWriteStream(abs, { mode: 0o600 }));
  return { storageKey: key, absolutePath: abs, sizeBytes: size, sha256: hash.digest('hex') };
}

export async function readStored(key: string): Promise<Buffer> {
  return fs.readFile(resolveInsideRoot(key));
}

/** Remove orphaned tmp files older than maxAgeMs (crash cleanup). */
export async function cleanupTempFiles(tmpDir: string, maxAgeMs: number): Promise<{ removed: number }> {
  let removed = 0;
  let entries: string[] = [];
  try {
    entries = await fs.readdir(tmpDir);
  } catch {
    return { removed: 0 };
  }
  const now = Date.now();
  for (const e of entries) {
    const abs = path.join(tmpDir, e);
    try {
      const st = await fs.stat(abs);
      if (now - st.mtimeMs > maxAgeMs) {
        await fs.unlink(abs);
        removed += 1;
      }
    } catch {
      /* best effort */
    }
  }
  return { removed };
}
