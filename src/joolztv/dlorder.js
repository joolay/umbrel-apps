// The order the download queue runs in: the title being watched right now first (always), then downloads already running, then the rest in the order they were added.
"use strict";
const LIVE = ["queued", "downloading", "paused"];
const RANK = { downloading: 1, paused: 1, queued: 2 };
/* jobs: [{status, created, infoHash, fileIdx}], isPlaying(job) -> bool; returns the live jobs in running order (a new array) */
function order(jobs, isPlaying) {
  return jobs.filter(j => LIVE.includes(j.status)).map(j => ({ j, p: isPlaying(j) ? 0 : RANK[j.status] || 3 }))
    .sort((a, b) => (a.p - b.p) || (a.j.created - b.j.created)).map(x => x.j);
}
/* which queued jobs may start now: every queued job of the title being watched (even when the lanes are full), then others while a lane is free */
function startable(jobs, isPlaying, active, max) {
  const q = order(jobs, isPlaying).filter(j => j.status === "queued"), out = []; let lanes = Math.max(0, max - active);
  for (const j of q) { if (isPlaying(j)) out.push(j); else if (lanes > 0) { out.push(j); lanes--; } }
  return out;
}
module.exports = { order, startable, LIVE };
