'use strict';
const assert = require('assert'), { makeTidy, isLeftover } = require('./leftover');
const caddy = { Id: 'a1', Names: ['/app-proxy'], Image: 'caddy:2', State: 'exited', Labels: {} };
assert(isLeftover(caddy));
assert(!isLeftover({ ...caddy, State: 'running' }));
assert(!isLeftover({ ...caddy, Names: ['/immich_app_proxy_1'] }));
assert(!isLeftover({ ...caddy, Image: 'getumbrel/app-proxy:1.0.0' }));
assert(!isLeftover({ ...caddy, Labels: { 'com.docker.compose.project': 'x' } }));
(async () => {
  const calls = [];
  const docker = async (m, p) => { calls.push(m + ' ' + p); return m === 'GET' ? [caddy, { ...caddy, Id: 'b2', Names: ['/openclaw_app_proxy_1'], Image: 'getumbrel/app-proxy:1' }] : ''; };
  const t = makeTidy({ docker }); await t(); await t();
  assert.deepStrictEqual(calls, ['GET /containers/json?all=1', 'DELETE /containers/a1']);
  console.log('leftover ok');
})();
