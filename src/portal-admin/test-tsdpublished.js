// node test-tsdpublished.js : change 014 publishes OpenClaw (the Umbrel store's) at https://openclaw.<tailnet>, tailnet only.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const ch = require('./changes/014-tsdproxy-published');
const mk = (apps) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tsd-')); fs.writeFileSync(path.join(d, 'tsdproxy.yaml'), 'lists:\n  joolz:\n    filename: /config/joolz-published.yaml\n'); return { tsdDir: d, installedApps: () => ({ apps }) }; };
(async () => {
  // not installed: nothing to do
  assert.deepStrictEqual(await ch.plan(mk([{ id: 'wallos', port: 8282 }])), []);
  let c = mk([{ id: 'openclaw', port: 18789 }]);
  assert.ok((await ch.plan(c)).some((x) => /gateway/.test(x)));
  await ch.apply(c);
  const f = fs.readFileSync(path.join(c.tsdDir, 'joolz-published.yaml'), 'utf8');
  assert.ok(/^openclaw:\n/m.test(f) && f.includes('http://openclaw_gateway_1:18789') && !f.includes('host.docker.internal') && f.includes('443/https'), f);
  assert.deepStrictEqual(await ch.plan(c), [], 'applied: nothing left to do');
  // a rewritten list with tsdproxy.yaml untouched still asks Services Manager for a TSDProxy restart
  fs.writeFileSync(path.join(c.tsdDir, 'joolz-published.yaml'), 'openclaw:\n  ports:\n    443/https:\n      targets:\n        - http://host.docker.internal:3927\n'); fs.rmSync(path.join(c.tsdDir, 'restart-tsdproxy'), { force: true });
  assert.ok((await ch.plan(c)).length, 'stale port is pending'); await ch.apply(c); assert.ok(fs.existsSync(path.join(c.tsdDir, 'restart-tsdproxy')), 'restart requested');
  // the earlier entry (via the host port) is pending too
  fs.writeFileSync(path.join(c.tsdDir, 'joolz-published.yaml'), 'openclaw:\n  ports:\n    443/https:\n      targets:\n        - http://host.docker.internal:18789\n'); assert.ok((await ch.plan(c)).length);
  console.log('tsdpublished ok');
})().catch((e) => { console.error(e); process.exit(1); });
