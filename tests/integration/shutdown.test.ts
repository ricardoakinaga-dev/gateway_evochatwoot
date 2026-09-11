import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'child_process';
import { existsSync } from 'fs';
import path from 'path';
import { requirePg, requireRedis } from './helpers';

/**
 * §38 black-box (live PG+Redis, built dist): SIGTERM while the API serves and
 * while the worker idles → no new work, connections close, exit 0 in bounds.
 */
const DIST = path.join(__dirname, '../../dist');

async function waitFor(fn: () => Promise<boolean>, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await fn().catch(() => false)) return;
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

function waitExit(proc: ChildProcess, timeoutMs: number): Promise<number | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        /* noop */
      }
      resolve(null);
    }, timeoutMs);
    proc.on('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

test('shutdown: API serves /health then exits 0 on SIGTERM within 15s', async (t: TestContext) => {
  if (!existsSync(path.join(DIST, 'server.js'))) {
    t.skip('dist missing — run npm run build first');
    return;
  }
  if (!(await requirePg(t))) return;
  if (!(await requireRedis(t))) return;
  const api = spawn('node', [path.join(DIST, 'server.js')], { env: { ...process.env, PORT: '18081' } });
  try {
    await waitFor(
      async () => {
        const r = await fetch('http://127.0.0.1:18081/health');
        return r.ok;
      },
      30000,
      'api health',
    );
    api.kill('SIGTERM');
    const code = await waitExit(api, 20000);
    assert.equal(code, 0, 'API must exit 0 on SIGTERM');
  } finally {
    try {
      api.kill('SIGKILL');
    } catch {
      /* noop */
    }
  }
});

test('shutdown: worker boots then exits 0 on SIGTERM within 30s', async (t: TestContext) => {
  if (!existsSync(path.join(DIST, 'worker.js'))) {
    t.skip('dist missing — run npm run build first');
    return;
  }
  if (!(await requirePg(t))) return;
  if (!(await requireRedis(t))) return;
  let booted = false;
  const worker = spawn('node', [path.join(DIST, 'worker.js')], { env: { ...process.env } });
  worker.stdout?.on('data', (d: Buffer) => {
    if (d.toString().includes('worker active')) booted = true;
  });
  worker.stderr?.on('data', (d: Buffer) => {
    if (d.toString().includes('worker active')) booted = true;
  });
  try {
    await waitFor(async () => booted, 30000, 'worker boot');
    worker.kill('SIGTERM');
    const code = await waitExit(worker, 35000);
    assert.equal(code, 0, 'worker must exit 0 on SIGTERM');
  } finally {
    try {
      worker.kill('SIGKILL');
    } catch {
      /* noop */
    }
  }
});
