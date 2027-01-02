import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../src/modules/01c-view-sync.js', import.meta.url), 'utf8');
const ctx = { window: {}, console, Promise, Object, Array, String };
ctx.globalThis = ctx.window;
vm.runInNewContext(src, ctx);

const { createViewSyncDispatcher } = ctx.window;
assert.equal(typeof createViewSyncDispatcher, 'function');

let busy = false;
const calls = [];
let queued = [];
const vs = createViewSyncDispatcher({
  isMotionBusy: () => busy,
  schedule: (fn) => queued.push(fn),
  handlers: {
    overview: (o) => calls.push(['overview', o]),
    tools: (o) => calls.push(['tools', o]),
    gwPulse: (o) => calls.push(['gwPulse', o]),
  },
});

// 1. Coalesce multiple markDirty calls in same tick
vs.markDirty('overview', { fromFilter: false });
vs.markDirty('overview', { force: true });
vs.markDirty(['tools', 'gwPulse']);
assert.equal(queued.length, 1);
queued.shift()();
assert.equal(calls.length, 3);
assert.deepEqual(calls.map((c) => c[0]), ['overview', 'tools', 'gwPulse']);
assert.equal(vs.getDirty().length, 0);

// 2. Defer while motion is busy, then flush when idle
calls.length = 0;
busy = true;
vs.markDirty('overview');
queued.shift()();
assert.equal(calls.length, 0);
assert.deepEqual(vs.getDirty(), ['overview']);
busy = false;
assert.equal(vs.flush(), 1);
assert.equal(calls.length, 1);
assert.equal(vs.getDirty().length, 0);

console.log('view-sync-dispatcher 2/2');
