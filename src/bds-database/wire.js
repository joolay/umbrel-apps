"use strict";
// What travels between BDS and the Gateway: Baileys messages hold bytes (media keys) and 64-bit numbers, which plain JSON would spoil.
// Own fields only, and no toJSON: WhatsApp's message classes would otherwise turn numbers into names and strings. Keep equal with src/bds-whatsapp-gateway/wire.js.
function enc(v, d = 0) {
  if (v === null || typeof v !== "object") return typeof v === "function" || v === undefined ? undefined : typeof v === "bigint" ? Number(v) : v;
  if (v instanceof Uint8Array) return { $b: Buffer.from(v).toString("base64") };
  if (typeof v.low === "number" && typeof v.high === "number" && "unsigned" in v) return v.high * 4294967296 + (v.low >>> 0);
  if (d > 40) return undefined;
  if (Array.isArray(v)) return v.map(x => enc(x, d + 1));
  const o = {}; for (const k of Object.keys(v)) { const x = enc(v[k], d + 1); if (x !== undefined && k !== "__proto__") o[k] = x; } return o;
}
const pack = v => JSON.stringify(enc(v) === undefined ? null : enc(v));
const unpack = s => JSON.parse(s, (k, v) => v && typeof v === "object" && typeof v.$b === "string" && Object.keys(v).length === 1 ? Buffer.from(v.$b, "base64") : v);
module.exports = { pack, unpack };
