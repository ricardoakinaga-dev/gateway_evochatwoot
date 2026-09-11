import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateMediaMeta } from '../../src/infrastructure/media-store';

const jpgHead = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00,
]);
const pdfHead = Buffer.from('%PDF-1.7 faker header ....');
const oggHead = Buffer.from('OggS....fake....');

test('validateMediaMeta accepts declared + sniffed consistent media', () => {
  const r = validateMediaMeta({ declaredMime: 'image/jpeg', filename: 'foto.jpg', sizeBytes: 1000, head: jpgHead });
  assert.equal(r.ok, true);
  assert.equal(r.mimeType, 'image/jpeg');
});

test('validateMediaMeta rejects dangerous MIME mismatch', () => {
  const r = validateMediaMeta({ declaredMime: 'image/jpeg', filename: 'evil.jpg', sizeBytes: 1000, head: pdfHead });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'mime_mismatch');
});

test('validateMediaMeta enforces allowlist + size cap', () => {
  const exe = validateMediaMeta({ declaredMime: 'application/x-msdownload', filename: 'evil.exe', sizeBytes: 100 });
  assert.equal(exe.ok, false);
  const big = validateMediaMeta({
    declaredMime: 'image/jpeg',
    filename: 'big.jpg',
    sizeBytes: 500_000_000,
    head: jpgHead,
  });
  assert.equal(big.ok, false);
  assert.match(big.reason ?? '', /oversize/);
});

test('validateMediaMeta trusts sniffing over missing declaration', () => {
  const r = validateMediaMeta({ filename: 'voice', sizeBytes: 500, head: oggHead });
  assert.equal(r.ok, true);
  assert.equal(r.mimeType, 'audio/ogg');
  assert.match(r.filename, /\.ogg$/);
});

test('validateMediaMeta sanitizes filenames and appends extension', () => {
  const r = validateMediaMeta({
    declaredMime: 'application/pdf',
    filename: '../../secret',
    sizeBytes: 100,
    head: pdfHead,
  });
  assert.equal(r.ok, true);
  assert.ok(!r.filename.includes('/'));
  assert.match(r.filename, /\.pdf$/);
});
