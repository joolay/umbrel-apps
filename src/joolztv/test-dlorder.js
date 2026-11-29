// node test-dlorder.js : the title being watched always goes first in the download queue and may start even when the lanes are full.
"use strict";
const D = require("./dlorder");
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("FAIL", m); } else console.log("ok  ", m); };
const J = (id, status, created) => ({ id, status, created, infoHash: id, fileIdx: 0 });
const jobs = [J("a", "downloading", 1), J("b", "queued", 2), J("c", "queued", 3), J("d", "ready", 0), J("e", "paused", 4)];
const none = () => false, watch = j => j.id === "c";
ok(D.order(jobs, none).map(j => j.id).join("") === "aebc" && !D.order(jobs, none).some(j => j.id === "d"), "no one watching: running ones first, then in the order added; finished ones are not in the queue");
ok(D.order(jobs, watch).map(j => j.id).join("") === "caeb", "the title being watched moves to the top");
ok(D.startable(jobs, none, 2, 2).length === 0, "lanes full and nobody watching: nothing starts");
ok(D.startable(jobs, watch, 2, 2).map(j => j.id).join("") === "c", "lanes full: the watched title still starts");
ok(D.startable(jobs, watch, 1, 2).map(j => j.id).join("") === "cb", "a free lane goes to the watched title first, then the next in line");
ok(D.startable([], none, 0, 2).length === 0, "empty queue");
console.log(fails ? fails + " FAILED" : "ALL PASSED"); process.exit(fails ? 1 : 0);
