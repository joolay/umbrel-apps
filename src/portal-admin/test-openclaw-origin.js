// node test-openclaw-origin.js : change 016 sets OpenClaw's public origin without touching anything else.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const ch = require('./changes/016-openclaw-public-origin');
const mk = (cfgText, installed = true) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-')); const dir = path.join(d, 'openclaw', 'data', '.openclaw'); fs.mkdirSync(dir, { recursive: true }); if (cfgText != null) fs.writeFileSync(path.join(dir, 'openclaw.json'), cfgText); const tsd = path.join(d, 'tsd'); fs.mkdirSync(tsd); return { appsDir: d, tsdDir: tsd, file: path.join(dir, 'openclaw.json'), installedApps: () => ({ apps: installed ? [{ id: 'openclaw', port: 18789 }] : [] }) }; };
(async () => {
  assert.deepStrictEqual(await ch.plan(mk('{}', false)), []);
  assert.ok(/Can't find/.test((await ch.plan(mk(null)))[0]));
  assert.ok(/NOT be changed/.test((await ch.plan(mk('{ gateway: { port: 1 } }')))[0]));
  const c = mk(JSON.stringify({ agents: { a: 1 }, gateway: { port: 18789, controlUi: { allowedOrigins: ['http://x'] } } }));
  assert.strictEqual((await ch.plan(c)).length, 1);
  await ch.apply(c);
  const r = JSON.parse(fs.readFileSync(c.file, 'utf8'));
  assert.deepStrictEqual(r.agents, { a: 1 }); assert.strictEqual(r.gateway.port, 18789);
  assert.strictEqual(r.gateway.publicOrigin, ch.ORIGIN); assert.deepStrictEqual(r.gateway.controlUi.allowedOrigins, ['http://x', ch.ORIGIN]);
  assert.ok(fs.existsSync(c.file + '.joolz.bak')); assert.ok(fs.existsSync(path.join(c.tsdDir, 'restart-openclaw')), 'restart requested');
  assert.deepStrictEqual(await ch.plan(c), [], 'applied: nothing left');
  console.log('openclaw origin ok');
})().catch((e) => { console.error(e); process.exit(1); });
