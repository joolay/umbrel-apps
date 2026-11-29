'use strict';
/* One-off tidy-up: removes the old standalone "app-proxy" Caddy container left over from before TSDProxy.
   Deliberately narrow: exact name "app-proxy", image caddy, NOT stopped by anything but exited, and no compose labels
   (so never an Umbrel app's own app_proxy, which is a compose service of that app). Nothing else is ever removed. */
function isLeftover(c) {
  const names = (c.Names || []).map((n) => String(n).replace(/^\//, ''));
  const labels = c.Labels || {};
  return names.length === 1 && names[0] === 'app-proxy' && /^(docker\.io\/library\/)?caddy(:|$)/.test(c.Image || '') &&
    c.State === 'exited' && !labels['com.docker.compose.project'] && !labels['com.docker.compose.service'];
}
function makeTidy({ docker, log = () => {} }) {
  let done = false;
  return async function tidy() {
    if (done) return;
    const list = await docker('GET', '/containers/json?all=1');
    const hit = (Array.isArray(list) ? list : []).filter(isLeftover);
    for (const c of hit) { await docker('DELETE', '/containers/' + c.Id); log('[tidy] removed leftover app-proxy (caddy) container'); }
    done = true;
  };
}
module.exports = { makeTidy, isLeftover };
