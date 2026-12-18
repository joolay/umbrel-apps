"use strict";
// "Tidy names" (owner, 18/12/2026): lists the people here whose name is not written the practice's way (tidyname.js) and, when asked, corrects them.
// Nothing is changed by itself in what is already stored: the list is shown first and only the people ticked are corrected, one at a time, through the same safe steps BDS Database uses to correct a name
// (DS Viewer records through the hub, so every PC gets the change and the history keeps the old name; the DICOM engine's studies are copied under the new name before the old ones go).
const tidy = require("./tidyname");

module.exports = function makeTidyNames({ link }) {
  let job = { running: false, total: 0, done: 0, fixed: 0, failed: [], at: 0 };
  async function list() {
    const { people } = await link.people(true), items = [];
    for (const p of people) { const first = tidy(p.first), last = tidy(p.last); if (first !== p.first || last !== p.last) items.push({ key: p.key, from: p.from, old: { first: p.first, last: p.last }, to: { first, last } }); }
    items.sort((a, b) => (a.to.last + a.to.first).localeCompare(b.to.last + b.to.first)); return items;
  }
  const state = () => ({ ...job, failed: job.failed.slice(0, 20) });
  async function apply(keys) {
    if (job.running) { const e = new Error("a correction is already running"); e.status = 409; throw e; }
    const want = new Set((Array.isArray(keys) ? keys : []).map(String)), todo = (await list()).filter(i => want.has(i.key));
    job = { running: true, total: todo.length, done: 0, fixed: 0, failed: [], at: Date.now() };
    (async () => {
      for (const i of todo) {
        try { await link.rename({ key: i.key, old: i.old, first: i.to.first, last: i.to.last }); job.fixed++; }
        catch (e) { job.failed.push({ key: i.key, name: (i.old.first + " " + i.old.last).trim(), why: String(e.message || e).slice(0, 160) }); }
        job.done++;
      }
      job.running = false;
    })().catch(e => { job.running = false; job.failed.push({ key: "", name: "", why: String(e.message || e).slice(0, 160) }); });
    return state();
  }
  return { list, apply, state };
};
