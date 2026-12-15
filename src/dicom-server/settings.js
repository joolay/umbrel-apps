"use strict";
// Small persisted settings file (/data/settings.json). Unknown keys are dropped, values are clamped, so a bad PUT can never break the app.
const fs = require("fs"), path = require("path");
const DEFAULTS = { watch: true, afterImport: "move", convertImages: true, keepDays: 30, overlayView: "stone" };
const CLEAN = {
  watch: v => v !== false,
  afterImport: v => (v === "delete" ? "delete" : "move"),
  convertImages: v => v !== false,
  keepDays: v => Math.max(1, Math.min(3650, Math.round(Number(v)) || 30)),
  overlayView: v => (["stone", "ohif", "volview"].includes(v) ? v : "stone"),
};
module.exports = function makeSettings(dataDir) {
  const file = path.join(dataDir, "settings.json");
  let cur = Object.assign({}, DEFAULTS);
  try { const j = JSON.parse(fs.readFileSync(file, "utf8")); for (const k of Object.keys(DEFAULTS)) if (k in j) cur[k] = CLEAN[k](j[k]); } catch { /* first start */ }
  return {
    get: () => Object.assign({}, cur),
    set(patch) {
      for (const k of Object.keys(DEFAULTS)) if (patch && k in patch) cur[k] = CLEAN[k](patch[k]);
      try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(cur, null, 2)); } catch { /* read-only data folder: kept until restart */ }
      return Object.assign({}, cur);
    },
  };
};
