#!/usr/bin/env node
// The page's in-browser backend (page/wasm.js) under node, with the page's
// globals and IndexedDB stood in for: a step, a save and a second reboot
// request that arrive while a boot is still loading the project store must
// wait for that boot. Exits 1 on a failed check.
//
//   node restart-check.mjs [wasm.js] [module.js]
//   (defaults: page/wasm.js, out/wasm/node/hostsim.js)
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pagePath = path.resolve(process.argv[2] || path.join(here, '..', 'page', 'wasm.js'));
const modPath = path.resolve(process.argv[3] || path.join(here, '..', 'out', 'wasm', 'node', 'hostsim.js'));
const create = createRequire(import.meta.url)(modPath);
const modDir = path.dirname(modPath);

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

let instances = 0, onPopulate = null, writesBeforeLoad = 0, loading = false;
const win = { addEventListener: () => {} };
const doc = {
  querySelector: sel => (sel.includes('single-file') ? { content: '1' } : null),
  querySelectorAll: () => [],
  getElementById: () => null,
};
/* The node module with IndexedDB stood in for: mounting does nothing and a
 * sync answers after 30 ms, as a browser's would after its transaction. */
const createHostsim = async opts => {
  const M = await create({ ...opts, locateFile: f => path.join(modDir, f), print: () => {} });
  instances++;
  M.IDBFS = {};
  const mount = M.FS.mount.bind(M.FS);
  M.FS.mount = (type, o, at) => (type === M.IDBFS ? null : mount(type, o, at));
  M.FS.syncfs = (populate, done) => {
    if (populate) { loading = true; if (onPopulate) onPopulate(); }
    else if (loading) writesBeforeLoad++;
    setTimeout(() => { if (populate) loading = false; done(null); }, 30);
  };
  return M;
};
/* The page's globals are arguments here: a global `window` would make the
 * node module take itself for a browser. */
new Function('window', 'document', 'createHostsim', 'BroadcastChannel', fs.readFileSync(pagePath, 'utf8'))(
  win, doc, createHostsim, undefined);
const E = win.EMU_WASM;

const first = await E.step(1, []);
check(instances === 1 && first.frame, 'first step boots the device and answers a frame');

let raced = null;
onPopulate = () => {
  onPopulate = null;
  raced = E.step(1, []).then(st => ({ st }), err => ({ err }));
  E.persist().catch(() => {});
};
const reboot = await E.restart().then(st => ({ st }), err => ({ err }));
check(instances === 2, 'reboot makes a second instance');
check(!reboot.err, `reboot answers${reboot.err ? ': ' + String(reboot.err.message || reboot.err).split('\n')[0] : ''}`);
const r = raced ? await raced : { err: new Error('no step was sent while the store loaded') };
check(!r.err, `a step sent while the project store loads answers${r.err ? ': ' + String(r.err.message || r.err).split('\n')[0] : ''}`);
const after = await E.step(1, []).then(st => ({ st }), err => ({ err }));
check(!after.err, 'the device steps after the reboot');

const twice = await Promise.all([E.restart(), E.restart()]).then(st => ({ st }), err => ({ err }));
check(!twice.err && instances === 3, `two reboot requests at once make one reboot (${instances - 2} made${twice.err ? ', ' + String(twice.err.message || twice.err).split('\n')[0] : ''})`);
const early = await (async () => {
  const fresh = {}; new Function('window', 'document', 'createHostsim', 'BroadcastChannel', fs.readFileSync(pagePath, 'utf8'))(
    Object.assign(fresh, win), doc, createHostsim, undefined);
  const before = instances;
  const out = await Promise.all([fresh.EMU_WASM.step(1, []), fresh.EMU_WASM.restart()]).then(st => ({ st }), err => ({ err }));
  return { out, made: instances - before };
})();
check(!early.out.err, `a reboot asked for during the first boot answers${early.out.err ? ': ' + String(early.out.err.message || early.out.err).split('\n')[0] : ''}`);
check(writesBeforeLoad === 0, `no write-back to the browser store while it loads (${writesBeforeLoad})`);
process.exit(failed ? 1 : 0);
