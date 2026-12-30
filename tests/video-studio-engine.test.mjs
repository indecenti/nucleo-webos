/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Video Studio's engine (apps/video-studio/www/engine.js): where the 32 MB ffmpeg core comes from, and that only the
// vendored build is ever run. NucleoOs issue 21: the SD release has no core, and nothing else provided it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { coreBytes, CORE } from '../apps/video-studio/www/engine.js';
import { sha256Hex } from '../shell/sha256.js';

const GOOD = new Uint8Array(300000).map((_, i) => (i * 7) & 255);
const core = { file: 'x.wasm', bytes: GOOD.length, sha256: createHash('sha256').update(GOOD).digest('hex'), cdn: 'https://cdn.test/x.wasm' };
const LOCAL = 'http://device.test/x.wasm';

function rig({ device, internet, kept = null }) {
  const log = { urls: [], locked: 0, put: [], progress: [] };
  const answer = (v) => { if (v instanceof Error) throw v; return typeof v === 'number' ? new Response('no', { status: v }) : new Response(v); };
  return { log, args: {
    core, localUrl: LOCAL, sha256Hex,
    fetch: async (u) => { log.urls.push(u); return answer(u === LOCAL ? device : internet); },
    cache: { get: async () => kept, put: async (k, b) => { log.put.push([k, b.length]); } },
    lock: async (fn) => { log.locked++; return fn(); },
    onProgress: (from, p) => log.progress.push([from, p]),
  } };
}

test('a device without the core (404): downloaded, checked, kept for next time', async () => {
  const { log, args } = rig({ device: 404, internet: GOOD });
  assert.deepEqual(await coreBytes(args), GOOD);
  assert.deepEqual(log.urls, [LOCAL, core.cdn]);
  assert.deepEqual(log.put, [[core.sha256, GOOD.length]]);
  assert.deepEqual(log.progress.at(-1), ['internet', 1]);
});

test('a device that has it: no internet, and the read goes through the OS-wide download gate', async () => {
  const { log, args } = rig({ device: GOOD, internet: new Error('must not be asked') });
  assert.deepEqual(await coreBytes(args), GOOD);
  assert.deepEqual(log.urls, [LOCAL]);
  assert.equal(log.locked, 1);
});

test('kept by this browser: nothing is fetched', async () => {
  const { log, args } = rig({ device: 404, internet: 500, kept: GOOD });
  assert.deepEqual(await coreBytes(args), GOOD);
  assert.deepEqual(log.urls, []);
});

test('a cut, longer, altered or refused device copy is passed over, and so is a damaged kept one', async () => {
  const altered = GOOD.slice(); altered[1234] ^= 1;
  const longer = new Uint8Array(GOOD.length + 1);
  for (const device of [GOOD.slice(0, 1000), longer, altered, 503, new Error('connection reset')]) {
    const { log, args } = rig({ device, internet: GOOD, kept: altered });
    assert.deepEqual(await coreBytes(args), GOOD);
    assert.deepEqual(log.urls, [LOCAL, core.cdn]);
  }
});

test('nowhere to be found, or a wrong file on the CDN: one clear error, nothing kept', async () => {
  const altered = GOOD.slice(); altered[0] ^= 1;
  for (const internet of [new Error('offline'), 404, altered]) {
    const { log, args } = rig({ device: 404, internet });
    await assert.rejects(coreBytes(args), { code: 'engine_unavailable' });
    assert.deepEqual(log.put, []);
  }
});

test('the pinned core is the vendored one, from the version the app ships the glue of', () => {
  const rd = (p) => JSON.parse(readFileSync(new URL('../' + p, import.meta.url), 'utf8'));
  const ext = rd('docs/migration/external-resources.json').resources.find((r) => r.app === 'video-studio' && r.path.endsWith(CORE.file));
  assert.equal(CORE.bytes, ext.size);
  assert.equal(CORE.sha256, ext.sha256);
  assert.ok(CORE.cdn.includes(`@ffmpeg/core@${rd('apps/video-studio/www/vendor/ffmpeg/manifest.json').core}/`));
});
