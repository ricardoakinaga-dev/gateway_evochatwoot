/**
 * Outbound media helper: fetch a Chatwoot attachment over HTTP with the same
 * SSRF + size + MIME policy as inbound media. Chatwoot is trusted infra, but
 * attachment URLs still pass the guard (defense in depth, redirect-bounded).
 */
import axios from 'axios';
import { createHash } from 'crypto';
import { config } from '../config';
import { assertSafeMediaUrl, validateMediaMeta } from '../infrastructure/media-store';
import { sanitizeFilename } from '../domain/identifiers';

export interface FetchedAttachment {
  buffer: Buffer;
  mimeType: string;
  filename: string;
  sizeBytes: number;
  sha256: string;
}

function pickUrl(a: Record<string, unknown>): string | null {
  for (const k of ['data_url', 'dataUrl', 'url', 'thumb_url']) {
    const v = a[k];
    if (typeof v === 'string' && v.startsWith('http')) return v;
  }
  return null;
}

export async function downloadChatwootAttachment(
  attachment: Record<string, unknown>,
  correlationId: string,
): Promise<FetchedAttachment> {
  const url = pickUrl(attachment);
  if (!url) throw new Error('ERR_ATTACHMENT_NO_URL');
  await assertSafeMediaUrl(url);
  const declared = typeof attachment['file_type'] === 'string' ? String(attachment['file_type']) : undefined;
  const res = await axios.get<ArrayBuffer>(url, {
    responseType: 'arraybuffer',
    timeout: config.mediaDownloadTimeoutMs,
    maxRedirects: 2,
    maxBodyLength: config.mediaMaxBytes,
    headers: { 'x-correlation-id': correlationId, api_access_token: config.chatwootApiToken },
  });
  const buffer = Buffer.from(res.data);
  const contentType = String(res.headers?.['content-type'] ?? declared ?? '')
    .split(';')[0]
    ?.trim();
  const check = validateMediaMeta({
    declaredMime: contentType || declared,
    filename: typeof attachment['name'] === 'string' ? String(attachment['name']) : 'attachment',
    sizeBytes: buffer.length,
    head: buffer.subarray(0, 16),
  });
  if (!check.ok) throw new Error(`ERR_MEDIA_POLICY: ${check.reason}`);
  return {
    buffer,
    mimeType: check.mimeType,
    filename: sanitizeFilename(check.filename),
    sizeBytes: buffer.length,
    sha256: createHash('sha256').update(buffer).digest('hex'),
  };
}
