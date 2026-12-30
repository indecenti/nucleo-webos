/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Settings > Updates, step 5 onwards: what the page says when the firmware upload does not end with a plain "ok".
// Before, every failure said "the device did not come back online", also when the upload had stopped halfway and the
// device had never been touched. The real fwupdate.js runs against a fake device and a clock that jumps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync, mkdtempSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'fwupdate-'));
writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
for (const f of ['update-core.js', 'sha256.js']) copyFileSync(join(ROOT, 'shell', f), join(dir, f));
writeFileSync(join(dir, 'fwupdate.js'), readFileSync(join(ROOT, 'apps/settings/www/fwupdate.js'), 'utf8')
  .replace("'/update-core.js'", "'./update-core.js'").replace("'/sha256.js'", "'./sha256.js'"));
const { initUpdatesTab } = await import(pathToFileURL(join(dir, 'fwupdate.js')).href);
const { LS_CACHE } = await import(pathToFileURL(join(dir, 'update-core.js')).href);
process.on('exit', () => { try { rmSync(dir, { recursive: true, force: true }); } catch {} });

const OLD = '0.8.13+1.gaaaaaaa', NEW = '0.8.14+1.gbbbbbbb', TAG = 'v0.8.14';
const image = Buffer.concat([Buffer.from([0xe9]), Buffer.alloc(999, 7)]);
const sums = crypto.createHash('sha256').update(image).digest('hex') + '  nucleoos-latest-ota.bin\n';

// post: what POST /api/ota does (a Response, or throws). status(sincePost): /api/status after it, null = no answer.
async function run({ post, status }) {
  const real = { now: Date.now, setTimeout: globalThis.setTimeout, fetch: globalThis.fetch, timeout: AbortSignal.timeout, ls: globalThis.localStorage, doc: globalThis.document };
  let clock = 1_800_000_000_000, posted = 0;
  const els = {}, store = new Map([[LS_CACHE, JSON.stringify({ tag: TAG, checkedAt: clock })]]);
  const $ = (id) => (els[id] ||= { hidden: false, disabled: false, textContent: '', style: {}, listeners: {},
    classList: { toggle() {}, add() {}, remove() {} }, addEventListener(e, f) { this.listeners[e] = f; }, scrollIntoView() {} });
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  Date.now = () => clock;
  globalThis.setTimeout = (fn, ms = 0) => real.setTimeout(() => { clock += ms; fn(); }, 0);   // time passes only when the page waits
  AbortSignal.timeout = () => new AbortController().signal;
  globalThis.fetch = async (url, o = {}) => {
    const u = String(url);
    if (u.endsWith('version.json')) return Response.json({ tag: TAG });
    if (u.endsWith('SHA256SUMS')) return new Response(sums);
    if (u.endsWith('-ota.bin')) return new Response(image);
    if (u === '/api/ota') { posted = clock; return post(o); }
    if (u === '/api/status') {
      const s = posted ? status((clock - posted) / 1000) : { version: OLD, uptime_s: 500, ota: { state: 'valid' } };
      if (!s) throw new TypeError('network');
      return Response.json(s);
    }
    return new Response('{}', { status: 404 });
  };
  try {
    initUpdatesTab({ $, T: (k) => k, getStatus: () => ({ version: OLD }), pausePoller() {}, resumePoller() {} });
    const click = els['up-flash'].listeners.click;
    await click(); await click();                                  // two steps: install, confirm
    for (let i = 0; i < 2000 && els['up-flash'].disabled; i++) await new Promise((r) => real.setTimeout(r, 0));
    return { said: els['up-state'].textContent, after: posted ? (clock - posted) / 1000 : 0 };
  } finally {
    Date.now = real.now; globalThis.setTimeout = real.setTimeout; globalThis.fetch = real.fetch; AbortSignal.timeout = real.timeout;
    globalThis.localStorage = real.ls;
  }
}
const cut = () => { throw new TypeError('Failed to fetch'); };
const ok = () => Response.json({ ok: true, reboot: true });
const oldFw = (uptime) => ({ version: OLD, uptime_s: uptime, ota: { state: 'valid' } });
const newFw = { version: NEW, uptime_s: 30, ota: { state: 'valid' } };

test('the upload stops halfway: the device never restarted, and the page says so at once', async () => {
  const r = await run({ post: cut, status: (t) => oldFw(500 + t) });
  assert.equal(r.said, 'upInterrupted');
  assert.ok(r.after <= 10, 'verdict after ' + r.after + ' s');
});
test('the same on a device that does not report its uptime', async () => {
  const r = await run({ post: cut, status: () => ({ version: OLD, ota: { state: 'valid' } }) });
  assert.equal(r.said, 'upInterrupted');
});
test('the device stays silent for minutes waiting for the rest of the upload, then answers', async () => {
  const r = await run({ post: cut, status: (t) => (t < 300 ? null : oldFw(500 + t)) });
  assert.equal(r.said, 'upInterrupted');
});
test('only the answer was lost: the device restarts into the new firmware', async () => {
  const r = await run({ post: cut, status: (t) => (t < 4 ? oldFw(2) : t < 20 ? null : newFw) });
  assert.equal(r.said, 'upDone');
});
test('the device never answers again: the only case that says it did not come back', async () => {
  for (const post of [cut, ok]) assert.equal((await run({ post, status: () => null })).said, 'upFailTimeout');
});
test('refused by the device (unsigned, damaged, write error): not changed', async () => {
  for (const status of [400, 403, 500]) {
    const r = await run({ post: () => new Response('{"error":"signature"}', { status }), status: (t) => oldFw(500 + t) });
    assert.equal(r.said, 'upRefused');
  }
});
test('the plain path, and a new firmware that does not hold', async () => {
  assert.equal((await run({ post: ok, status: (t) => (t < 20 ? null : newFw) })).said, 'upDone');
  assert.equal((await run({ post: ok, status: (t) => (t < 20 ? null : t < 40 ? { version: NEW, uptime_s: 9, ota: { state: 'pending' } } : oldFw(5)) })).said, 'upRolledBack');
});
test('the new messages exist in the six languages', () => {
  for (const l of ['it', 'en', 'es', 'fr', 'de', 'zh']) {
    const c = JSON.parse(readFileSync(join(ROOT, 'apps/settings/www/i18n.' + l + '.json'), 'utf8'));
    for (const k of ['upCheckingDevice', 'upInterrupted', 'upRefused']) assert.ok(c[k], l + ' ' + k);
  }
});
