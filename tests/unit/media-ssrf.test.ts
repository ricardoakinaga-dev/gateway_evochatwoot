import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertSafeMediaUrl } from '../../src/infrastructure/media-store';

/**
 * §59: SSRF guard must reject private destinations WITHOUT needing DNS.
 * (DNS-dependent names are covered by the integration suite; here we pin the
 * pre-resolution rejections plus scheme validation.)
 */
async function rejects(url: string, pattern: RegExp): Promise<void> {
  await assert.rejects(assertSafeMediaUrl(url), pattern, url);
}

test('ssrf: IPv4 private ranges rejected pre-DNS', async () => {
  await rejects('http://127.0.0.1/x', /ERR_MEDIA_URL_PRIVATE/);
  await rejects('http://10.0.0.5/x', /ERR_MEDIA_URL_PRIVATE/);
  await rejects('http://172.16.4.9/x', /ERR_MEDIA_URL_PRIVATE/);
  await rejects('http://172.31.255.1/x', /ERR_MEDIA_URL_PRIVATE/);
  await rejects('http://192.168.1.1/x', /ERR_MEDIA_URL_PRIVATE/);
  await rejects('http://169.254.169.254/latest/meta-data/', /ERR_MEDIA_URL_PRIVATE/);
  await rejects('http://0.0.0.0/x', /ERR_MEDIA_URL_PRIVATE/);
});

test('ssrf: IPv6 loopback/local rejected (bracketed hostnames)', async () => {
  await rejects('http://[::1]/x', /ERR_MEDIA_URL_PRIVATE/);
  await rejects('http://[::ffff:127.0.0.1]/x', /ERR_MEDIA_URL_PRIVATE/);
  await rejects('http://[fd00::1]/x', /ERR_MEDIA_URL_PRIVATE/);
  await rejects('http://[fe80::1]/x', /ERR_MEDIA_URL_PRIVATE/);
});

test('ssrf: non-http schemes and garbage rejected', async () => {
  await rejects('file:///etc/passwd', /ERR_MEDIA_URL_SCHEME/);
  await rejects('ftp://example.com/x', /ERR_MEDIA_URL_SCHEME/);
  await rejects('not-a-url', /ERR_INVALID_MEDIA_URL/);
  await rejects('', /ERR_INVALID_MEDIA_URL/);
});
