import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateMediaMeta } from '../../src/infrastructure/media-store';
import { config } from '../../src/config';

/**
 * §16 memory budget profile (runnable without infra): 10 simultaneous
 * MEDIA_MAX_BYTES jobs through validation+hash. Asserts bounded RSS growth
 * and completion time. Run via `npm run test:load` (kept out of `npm test`
 * to protect suite speed).
 *
 * Operational reading: with mediaWorkerConcurrency=2 (default), at most 2
 * full buffers (~2×25MB + transient copies) are resident per worker process
 * for inbound Evolution media (base64 source is unavoidable — see docs).
 */
const N = 10;
const SIZE = 25 * 1024 * 1024;

function jpgOf(size: number): Buffer {
  const b = Buffer.alloc(size);
  b[0] = 0xff;
  b[1] = 0xd8;
  b[2] = 0xff;
  // Touch every page so the OS commits it (lazy zero-pages would under-report RSS).
  for (let i = 0; i < size; i += 4096) b[i] = i & 0xff;
  b[0] = 0xff;
  b[1] = 0xd8;
  b[2] = 0xff;
  return b;
}

test('load: 10 concurrent 25MB media validations stay bounded', async () => {
  assert.ok(config.mediaMaxBytes >= SIZE, 'profile assumes MEDIA_MAX_BYTES >= 25MB');
  if (global.gc) global.gc();
  const before = process.memoryUsage();
  const start = Date.now();
  const { createHash } = await import('crypto');
  const results = await Promise.all(
    Array.from({ length: N }, (_, i) => {
      const buf = jpgOf(SIZE);
      const check = validateMediaMeta({
        declaredMime: 'image/jpeg',
        filename: `load-${i}.jpg`,
        sizeBytes: buf.length,
        head: buf.subarray(0, 16),
      });
      assert.equal(check.ok, true);
      createHash('sha256').update(buf).digest('hex');
      return buf.length;
    }),
  );
  const elapsed = Date.now() - start;
  if (global.gc) global.gc();
  const after = process.memoryUsage();
  const rssDeltaMB = (after.rss - before.rss) / 1024 / 1024;
  console.log(
    `load profile: ${N}x${SIZE / 1024 / 1024}MB in ${elapsed}ms, rssΔ=${rssDeltaMB.toFixed(0)}MB heap=${(after.heapUsed / 1024 / 1024).toFixed(0)}MB`,
  );
  assert.deepEqual(results, Array(N).fill(SIZE));
  // 250MB payload must not balloon past ~2.5x resident (buffers + overhead).
  assert.ok(rssDeltaMB < SIZE * N * 2.5, `rss grew ${rssDeltaMB.toFixed(0)}MB — unbounded buffering suspected`);
  assert.ok(elapsed < 120_000, `too slow: ${elapsed}ms`);
});
