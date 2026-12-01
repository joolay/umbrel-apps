'use strict';
const assert = require('assert'), make = require('./storerefresh');
(async () => {
  const URL = 'https://github.com/joolay/umbrel-apps';
  const build = (over = {}) => {
    const calls = [], logs = []; let marked = false, t = 1e6, listed = false;
    const ctl = {
      calls, logs, get marked() { return marked; }, tick: (ms) => { t += ms; },
      list: (v) => { listed = v; },
      r: make({
        umbrelCall: over.umbrelCall || (async (proc, type, input) => { calls.push([proc, type, input.url]); if (proc === 'appStore.addRepository') listed = true; }),
        readRegistry: async () => new Map(listed ? [['joolay-a', '1.0.0']] : []),
        storeUrl: () => over.url === undefined ? URL : over.url,
        isMarked: () => marked, mark: (v) => { marked = v; }, canRun: over.canRun, log: (l, m) => logs.push([l, m]),
        now: () => t, sleep: async (ms) => { t += ms; },
      }),
    };
    return ctl;
  };
  const settle = async (c) => { for (let i = 0; i < 50 && c.r.state().running; i++) await new Promise((r) => setImmediate(r)); };

  // happy path: remove, add, store listed
  let c = build();
  assert.deepStrictEqual(c.r.start(), { ok: true });
  assert.strictEqual(c.r.start().ok, false, 'second start while running is refused');
  await settle(c);
  assert.deepStrictEqual(c.calls.map((x) => x[0]), ['appStore.removeRepository', 'appStore.addRepository']);
  assert.ok(c.calls.every((x) => x[2] === URL));
  assert.strictEqual(c.marked, false); assert.strictEqual(c.r.state().result.ok, true);
  assert.strictEqual(c.r.start().ok, false, 'cooldown'); c.tick(6 * 60e3); assert.strictEqual(c.r.start().ok, true); await settle(c);

  // remove refused: nothing changed, nothing marked
  c = build({ umbrelCall: async (proc) => { if (proc === 'appStore.removeRepository') throw new Error('nope'); } });
  c.r.start(); await settle(c);
  assert.strictEqual(c.marked, false); assert.strictEqual(c.r.state().result.ok, false); assert.ok(/nothing was changed/.test(c.r.state().result.note));

  // add fails after remove: store stays marked, recover() puts it back later
  let addOk = false; const seq = [];
  c = build({ umbrelCall: async (proc) => { seq.push(proc); if (proc === 'appStore.addRepository' && !addOk) throw new Error('offline'); } });
  c.r.start(); await settle(c);
  assert.strictEqual(c.marked, true); assert.strictEqual(c.r.state().removed, true); assert.strictEqual(c.r.state().result.ok, false);
  assert.strictEqual(seq.filter((p) => p === 'appStore.addRepository').length, 3, 'three tries');
  addOk = true; c.tick(61e3); await c.r.recover();
  assert.strictEqual(c.marked, false, 'recover puts the store back');

  // recover does nothing when the store is not marked, and a bad address is never sent
  c = build(); await c.r.recover(); assert.strictEqual(c.calls.length, 0);
  c = build({ url: 'http://evil.example/x' }); c.r.start(); await settle(c);
  assert.strictEqual(c.calls.length, 0); assert.strictEqual(c.r.state().result.ok, false);

  // canRun veto
  c = build({ canRun: () => 'An update is running' }); assert.deepStrictEqual(c.r.start(), { ok: false, error: 'An update is running' });
  console.log('storerefresh ok');
})().catch((e) => { console.error(e); process.exit(1); });
