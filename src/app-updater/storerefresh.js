'use strict';
// "Force App Store refresh": removes the JoolzApp community store from umbrelOS and adds it straight back, which makes umbrelOS clone the repo again at once
// instead of waiting for its own check (every few minutes). App Updater only offers this when the repo holds a release umbrelOS has not seen yet (repowatch.js);
// a person always taps it, it never runs by itself.
// Installed apps are not touched: only the store entry is removed and re-added. If the add fails after the remove, the store is marked as "removed"
// in the settings and `recover()` keeps trying to put it back, so a crash or restart in between can never leave the store missing.
const URL_OK = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const COOLDOWN_MS = 5 * 60e3, ADD_TRIES = 3, ADD_PAUSE_MS = 4000, SEEN_WAIT_MS = 90e3, SEEN_POLL_MS = 3000, RECOVER_EVERY_MS = 60e3;

module.exports = function makeStoreRefresh({
  umbrelCall, readRegistry, storeUrl, isMarked, mark, canRun = () => true, log = () => {}, onChange = () => {},
  now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), storePrefix = 'joolay-',
}) {
  const st = { phase: 'idle', at: 0, result: null, lastRecover: 0 };   // phase: idle | removing | adding | waiting
  let running = null;
  const fail = (note) => { st.result = { ok: false, note, at: now() }; st.phase = 'idle'; log('error', 'Force App Store refresh failed: ' + note); onChange(); return st.result; };
  const url = () => String(storeUrl() || '').trim().replace(/\.git$/, '').replace(/\/+$/, '');
  const seen = async () => { try { const m = await readRegistry(); return !!m && [...m.keys()].some((id) => id.startsWith(storePrefix)); } catch { return false; } };

  async function add(u) {
    let last;
    for (let i = 1; i <= ADD_TRIES; i++) {
      try { await umbrelCall('appStore.addRepository', 'mutation', { url: u }, 120e3); return null; }
      catch (e) { last = e; log('warn', 'Adding the store back failed (try ' + i + ' of ' + ADD_TRIES + '): ' + String(e.message || e).slice(0, 120)); if (i < ADD_TRIES) await sleep(ADD_PAUSE_MS); }
    }
    return last;
  }

  async function waitSeen() {
    st.phase = 'waiting'; onChange();
    for (let waited = 0; waited <= SEEN_WAIT_MS; waited += SEEN_POLL_MS) {
      if (await seen()) return true;
      await sleep(SEEN_POLL_MS);
    }
    return false;
  }

  async function go() {
    const u = url();
    if (!URL_OK.test(u)) return fail('The store address looks wrong: ' + (u || 'empty'));
    st.phase = 'removing'; onChange();
    try { await umbrelCall('appStore.removeRepository', 'mutation', { url: u }, 120e3); }
    catch (e) { return fail('umbrelOS would not remove the store, so nothing was changed (' + String(e.message || e).slice(0, 120) + ')'); }
    mark(true);                                     // from here on the store is out; recover() puts it back if anything below goes wrong
    st.phase = 'adding'; onChange();
    const err = await add(u);
    if (err) return fail('The store was removed but could not be added back yet (' + String(err.message || err).slice(0, 100) + '). App Updater keeps trying every minute.');
    mark(false);
    const ok = await waitSeen();
    st.phase = 'idle';
    st.result = ok ? { ok: true, note: 'The store was added again and umbrelOS lists its apps.', at: now() }
      : { ok: true, note: 'The store was added again; umbrelOS has not listed its apps yet (it can take a minute).', at: now() };
    log(ok ? 'ok' : 'warn', 'Force App Store refresh: ' + st.result.note);
    onChange();
    return st.result;
  }

  // Starts a refresh (not awaited by the caller: the page polls the state). Returns { ok, error? } about starting only.
  function start() {
    if (running) return { ok: false, error: 'A refresh is already running.' };
    if (st.at && now() - st.at < COOLDOWN_MS) return { ok: false, error: 'Refreshed a moment ago. Give umbrelOS a few minutes before trying again.' };
    const why = canRun(); if (why !== true && why) return { ok: false, error: String(why) };
    st.at = now(); st.result = null;
    log('info', 'Force App Store refresh started (removing and re-adding the JoolzApp store)');
    running = go().catch((e) => fail(String(e.message || e).slice(0, 160))).finally(() => { running = null; });
    return { ok: true };
  }

  // Called on every check: if the store was removed and never came back (a failed add, a restart in the middle), put it back.
  async function recover() {
    if (running || !isMarked() || now() - st.lastRecover < RECOVER_EVERY_MS) return;
    st.lastRecover = now();
    const u = url(); if (!URL_OK.test(u)) return;
    running = (async () => {
      st.phase = 'adding'; onChange();
      const err = await add(u);
      st.phase = 'idle';
      if (err) { log('error', 'Still cannot add the JoolzApp store back: ' + String(err.message || err).slice(0, 120)); return; }
      mark(false); log('ok', 'The JoolzApp store was added back'); onChange();
    })().catch(() => {}).finally(() => { running = null; st.phase = 'idle'; });
    await running;
  }

  const state = () => ({ phase: st.phase, running: !!running, result: st.result, removed: !!isMarked() });
  return { start, recover, state };
};
module.exports.URL_OK = URL_OK;
