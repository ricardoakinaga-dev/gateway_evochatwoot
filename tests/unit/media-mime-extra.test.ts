import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateMediaMeta } from '../../src/infrastructure/media-store';

/**
 * §60: MIME hardening beyond allowlist — executable bodies, spoofed
 * declarations, oversize, missing type, corrupted signatures.
 */
const mzHead = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);
const elfHead = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]);
const mp4Head = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
const pdfHead = Buffer.from('%PDF-1.7 binary....');
const oggHead = Buffer.from('OggS....opus....');
const id3Head = Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00');

test('mime: .jpg with executable body rejected regardless of declaration', () => {
  const mz = validateMediaMeta({ declaredMime: 'image/jpeg', filename: 'photo.jpg', sizeBytes: 5000, head: mzHead });
  assert.equal(mz.ok, false);
  assert.equal(mz.reason, 'dangerous_signature');
  const elf = validateMediaMeta({ declaredMime: 'video/mp4', filename: 'clip.mp4', sizeBytes: 5000, head: elfHead });
  assert.equal(elf.ok, false);
  assert.equal(elf.reason, 'dangerous_signature');
});

test('mime: PDF declared as image rejected (mismatch)', () => {
  const r = validateMediaMeta({ declaredMime: 'image/jpeg', filename: 'doc.jpg', sizeBytes: 5000, head: pdfHead });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'mime_mismatch');
});

test('mime: declared PDF without %PDF signature rejected', () => {
  const r = validateMediaMeta({ declaredMime: 'application/pdf', filename: 'doc.pdf', sizeBytes: 5000, head: oggHead });
  assert.equal(r.ok, false);
});

test('mime: valid OGG / MP4 / MP3-with-ID3 accepted', () => {
  assert.equal(
    validateMediaMeta({ declaredMime: 'audio/ogg', filename: 'a.ogg', sizeBytes: 1000, head: oggHead }).ok,
    true,
  );
  const mp4 = validateMediaMeta({ declaredMime: 'video/mp4', filename: 'v.mp4', sizeBytes: 1000, head: mp4Head });
  assert.equal(mp4.ok, true);
  assert.equal(mp4.mimeType, 'video/mp4');
  // MP3 with ID3 tag: unknown signature but declared allowlisted type is honored
  const mp3 = validateMediaMeta({ declaredMime: 'audio/mpeg', filename: 'a.mp3', sizeBytes: 1000, head: id3Head });
  assert.equal(mp3.ok, true);
});

test('mime: oversize / missing type / corrupted signature handled', () => {
  const big = validateMediaMeta({
    declaredMime: 'video/mp4',
    filename: 'v.mp4',
    sizeBytes: 500_000_000,
    head: mp4Head,
  });
  assert.equal(big.ok, false);
  assert.match(big.reason ?? '', /oversize/);
  const none = validateMediaMeta({ filename: 'x', sizeBytes: 10 });
  assert.equal(none.ok, false);
  assert.equal(none.reason, 'unknown_mime');
  const corrupt = validateMediaMeta({
    declaredMime: 'image/jpeg',
    filename: 'x.jpg',
    sizeBytes: 10,
    head: Buffer.from([0x00, 0x01, 0x02, 0x03]),
  });
  // Unknown signature + allowlisted declaration: accepted at signature level
  // (documented residual: full-file parsing is out of scope without new deps).
  assert.equal(corrupt.ok, true);
});
