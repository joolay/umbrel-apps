"use strict";
// Makes the hub's own certificate (RSA 2048, self-signed). Each PC is given its fingerprint in the pairing code and accepts only this certificate,
// so patient data is encrypted on the practice network without a public certificate. Plain DER, no extra packages.
const crypto = require("crypto"), fs = require("fs"), path = require("path");
const len = n => n < 128 ? Buffer.from([n]) : n < 256 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 255]);
const der = (tag, ...parts) => { const b = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag]), len(b.length), b]); };
const oid = hex => der(6, Buffer.from(hex, "hex"));
const utc = d => der(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, "").slice(2, 14) + "Z"));
const gen = d => der(0x18, Buffer.from(d.toISOString().replace(/[-:T]/g, "").slice(0, 14) + "Z"));
function make(cn) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const alg = der(0x30, oid("2a864886f70d01010b"), Buffer.from([5, 0])), name = der(0x30, der(0x31, der(0x30, oid("550403"), der(0x0c, Buffer.from(cn)))));
  const serial = crypto.randomBytes(12); serial[0] = (serial[0] & 0x3f) | 0x40;
  const end = new Date(); end.setUTCFullYear(end.getUTCFullYear() + 30);
  const tbs = der(0x30, der(0xa0, der(2, Buffer.from([2]))), der(2, serial), alg, name, der(0x30, utc(new Date(Date.now() - 864e5)), gen(end)), name, publicKey.export({ type: "spki", format: "der" }));
  const cert = der(0x30, tbs, alg, der(3, Buffer.from([0]), crypto.sign("sha256", tbs, privateKey)));
  return { key: privateKey.export({ type: "pkcs8", format: "pem" }), cert: "-----BEGIN CERTIFICATE-----\n" + cert.toString("base64").replace(/(.{64})/g, "$1\n").trim() + "\n-----END CERTIFICATE-----\n" };
}
module.exports = function selfCert(dir, cn = "DS Viewer Sync") {
  const f = path.join(dir, "tls.json"); let o;
  if (fs.existsSync(f)) o = JSON.parse(fs.readFileSync(f, "utf8")); // a damaged file must stop the hub: a silent new certificate would lock every PC out
  else { o = make(cn); fs.writeFileSync(f + ".tmp", JSON.stringify(o), { mode: 0o600 }); fs.renameSync(f + ".tmp", f); }
  return { key: o.key, cert: o.cert, fingerprint: new crypto.X509Certificate(o.cert).fingerprint256.replace(/:/g, "").toLowerCase() };
};
