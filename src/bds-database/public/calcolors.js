/* Calendar appointment colours and status icons (owner, 10/12/2026). One file for the page, the calendar inside it (via window.parent) and the server (require):
   - SETS: the ready-made colour sets; PALETTE: the colours a Custom set may use (12 clearly different hues, all light enough for black text)
   - a setting is "" (default: eMD's own colours, owner 11/12/2026), a set name ("glass" ...), or "custom:" + one palette colour per status in STATUS order; no two statuses may share a colour
   - ICONS: the status / flag icons drawn on the appointments and in the Legend (24px, stroked) */
(function (root) {
  "use strict";
  var STATUS = [["booked", "Booked", "Accepted appointment"], ["pending", "Online request", "Waiting for Accept or Decline"], ["present", "Present", "Patient arrived"], ["notkept", "Not kept", "Missed, not billed"], ["nkb", "Billed", "Claim submitted, or Not kept (billed)"], ["cancel", "Cancelled", "Shown when cancelled ones are asked for"]];
  var SETS = {
    glass: { name: "Glass", desc: "Clear, gentle colours by status", c: ["#a9c8ff", "#ffc078", "#9ee6b8", "#ff9e9e", "#e2b8ff", "#d5dae3"] },
    pastel: { name: "Pastel", desc: "Softest, most see-through", c: ["#d2e2ff", "#ffeab9", "#cff3da", "#ffd6d6", "#eddaff", "#e7eaf0"] },
    vivid: { name: "Vivid", desc: "Stronger, easy to tell apart", c: ["#79adff", "#ffc34f", "#62d690", "#ff8d8d", "#cc93ff", "#bcc4d0"] },
    earth: { name: "Earth", desc: "Warm, muted tones", c: ["#b9cfe0", "#efd39a", "#bfd8a8", "#e8afa0", "#d4b8d0", "#d9d2c5"] }
  };
  var PALETTE = ["#a9c8ff", "#9fdcf5", "#8fe0d6", "#9ee6b8", "#d4ed8e", "#ffe98a", "#ffc078", "#ff9e9e", "#ffb8dc", "#e2b8ff", "#c3c6ff", "#d5dae3"];
  var ICONS = {
    booked: '<rect x="4" y="5" width="16" height="15" rx="3"/><path d="M4 10h16M9 3v4M15 3v4M9 15l2 2 4-4"/>',
    pending: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    present: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    notkept: '<circle cx="12" cy="12" r="8"/><path d="M6.5 6.5l11 11"/>',
    nkb: '<path d="M6 3.5h12v17l-3-2-3 2-3-2-3 2z"/><path d="M9 8.5h6M9 12h6M9 15.5h3.5"/>',
    cancel: '<path d="M6 6l12 12M18 6L6 18"/>',
    sms: '<path d="M4 5.5h16v10H10l-4.5 4v-4H4z"/><path d="M8 10.5h.01M12 10.5h.01M16 10.5h.01"/>',
    ver: '<path d="M12 3l7.5 3v5.5c0 4.5-3.2 7.8-7.5 9.5-4.3-1.7-7.5-5-7.5-9.5V6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/>',
    unver: '<path d="M12 3l7.5 3v5.5c0 4.5-3.2 7.8-7.5 9.5-4.3-1.7-7.5-5-7.5-9.5V6z"/><path d="M12 8v4.5M12 16h.01"/>',
    virt: '<rect x="3" y="7" width="13" height="10" rx="2.5"/><path d="M16 11l5-3v8l-5-3"/>',
    online: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.6 3.5 5.4 3.5 8.5s-1 5.9-3.5 8.5c-2.5-2.6-3.5-5.4-3.5-8.5s1-5.9 3.5-8.5z"/>',
    np_new: '<circle cx="10" cy="8" r="3.6"/><path d="M3.5 20c.8-3.6 3.4-5.6 6.5-5.6"/><path d="M18 9v6M15 12h6"/>',
    np_auto: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M7 10h4M7 14h3"/><path d="M14.5 13l1.8 1.8 3-3.3"/>',
    np_self: '<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M10 8h4v4h-4z"/><path d="M11 17.5h2"/>'
  };
  var TINT = { booked: "#3b6df0", pending: "#c77700", present: "#1f9d55", notkept: "#d64545", nkb: "#8a3fd1", cancel: "#6b7488", sms: "#0f8f8a", ver: "#1f9d55", unver: "#c77700", virt: "#5a54d6", online: "#3b6df0" };
  var FLAGS = [["sms", "Reminder SMS sent"], ["ver", "Medical aid verified"], ["unver", "Medical aid not verified"], ["online", "Booked online"], ["virt", "Virtual consult"]];
  /* eMD's appointment_status word -> BDS status key */
  function statusKey(s) {
    s = String(s || "").trim();
    /* eMD's words vary ("Present", "Patient Present", "Appointment Not Kept", "Not Kept (Billed)", "Submitted" ...): matched loosely, the same way as the summary and the waiting list (11/12/2026) */
    var nk = /not\s*kept|no.?show|\bdna\b/i.test(s), billed = /bill|charg|invoic|submitted|claim/i.test(s);
    if (billed) return "nkb";      /* "Submitted" is billed (owner, 11/12/2026): purple, like Not kept (billed) */
    if (nk) return "notkept";
    if (/cancel|declin/i.test(s)) return "cancel";
    if (/^pending$/i.test(s)) return "pending";
    if (/present|arrived|attend/i.test(s)) return "present";
    return "booked";
  }
  /* is a setting allowed? (used by the server before saving) */
  function valid(v) {
    if (v === "" || Object.prototype.hasOwnProperty.call(SETS, v)) return true;
    var m = /^custom:((?:#[0-9a-f]{6},){5}#[0-9a-f]{6})$/.exec(String(v || "")); if (!m) return false;
    var c = m[1].split(",");
    return c.every(function (x) { return PALETTE.indexOf(x) >= 0; }) && new Set(c).size === c.length;
  }
  var EMD = { name: "eMD", desc: "eMD's own colours with the glass look (default)",      /* eMD's "Default Colours" legend (owner's screenshot, 11/12/2026); the calendar itself uses each appointment's colour as eMD sends it */
    legend: [["#8e5bbf", "New appointment"], ["#3f6a24", "New patient present for appointment"], ["#c0651f", "Appointment cancelled"], ["#000000", "Appointment not kept"], ["#3b6aa8", "Event"], ["#e35ce8", "Online booking"]] };
  /* the colour per status for a setting (an invalid one falls back to Glass); null = keep eMD's own colours */
  function colours(v) {
    if (!v || v === "emd") return null;
    var c = valid(v) && /^custom:/.test(v) ? v.slice(7).split(",") : (SETS[v] || SETS.glass).c, o = {};
    STATUS.forEach(function (s, i) { o[s[0]] = c[i]; });
    return o;
  }
  var api = { EMD: EMD, STATUS: STATUS, SETS: SETS, PALETTE: PALETTE, ICONS: ICONS, TINT: TINT, FLAGS: FLAGS, statusKey: statusKey, valid: valid, colours: colours };
  if (typeof module === "object" && module.exports) module.exports = api; else root.BDS_CC = api;
})(typeof window !== "undefined" ? window : this);
