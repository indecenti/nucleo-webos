/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Updates: the "Open Settings" button is painted by the inline script as soon as /api/status answers, while the module
// is still waiting for the language and the capability list. Its listener must not wait for either, or a click is lost.
// The part of the module before its first await is run for real, so a name used before its declaration fails here too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('the "Open Settings" button works while the language is still loading', async () => {
  const html = readFileSync(new URL('../../apps/updates/www/index.html', import.meta.url), 'utf8');
  const start = html.indexOf('<script type="module">') + '<script type="module">'.length;
  const code = html.slice(start, html.indexOf('</script>', start)).replace(/^\s*import .*$/gm, '');
  const clicks = {}, saved = {}, opened = [];
  const AsyncFunction = (async () => {}).constructor;
  const run = new AsyncFunction('document', 'localStorage', 'window', 'os', 'I18N', 'Caps', code);
  let failed = null;
  run(
    { getElementById: (id) => ({ addEventListener: (type, fn) => { if (type === 'click') clicks[id] = fn; } }) },
    { setItem: (k, v) => { saved[k] = v; } },
    {},
    { openApp: (id) => opened.push(id) },
    { init: () => new Promise(() => {}) },   // the language never arrives
    { has: () => new Promise(() => {}) },
  ).catch((e) => { failed = e; });
  await new Promise((r) => setImmediate(r));
  assert.equal(failed, null, 'the module runs up to its first await');
  assert.equal(typeof clicks['sd-open'], 'function', 'the button is already listening');
  clicks['sd-open']();
  assert.deepEqual(opened, ['settings']);
  assert.equal(saved['nucleo.settings.tab'], 'updates');
});
