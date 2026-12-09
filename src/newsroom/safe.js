"use strict";
// Keeps the app's fetching on the public internet: an address a page or a person supplies must never reach the
// Umbrel itself or other machines on the home network or tailnet.
const dns = require("dns").promises;
const net = require("net");

const block = new net.BlockList();
for (const [a, n] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16], ["224.0.0.0", 3]]) block.addSubnet(a, n, "ipv4");
block.addAddress("::", "ipv6"); block.addAddress("::1", "ipv6");
for (const [a, n] of [["fc00::", 7], ["fe80::", 10], ["ff00::", 8]]) block.addSubnet(a, n, "ipv6");
const isPrivate = ip => block.check(ip, net.isIP(ip) === 6 ? "ipv6" : "ipv4");

async function publicUrl(u, lookup = h => dns.lookup(h, { all: true })) {
  let url;
  try { url = new URL(u); } catch { return false; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host)) return !isPrivate(host);
  if (!host.includes(".") || /\.(local|internal|lan|home|ts\.net)$/i.test(host)) return false;
  try { return (await lookup(host)).every(a => !isPrivate(a.address)); } catch { return true; }   // does not resolve: the fetch will fail by itself
}
// fetch() that checks every redirect hop.
async function fetchPublic(u, opts, hops = 4) {
  if (!(await publicUrl(u))) throw Object.assign(new Error("address not allowed"), { blocked: true });
  const r = await fetch(u, { ...opts, redirect: "manual" });
  const to = r.status >= 300 && r.status < 400 && r.headers.get("location");
  if (!to) return r;
  if (!hops) throw new Error("too many redirects");
  return fetchPublic(new URL(to, u).href, opts, hops - 1);
}
module.exports = { publicUrl, fetchPublic };
