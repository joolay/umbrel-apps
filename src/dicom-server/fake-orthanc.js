"use strict";
// Test double for Orthanc: just enough of its REST API to run the importer and the server without the real engine.
const http = require("http"), crypto = require("crypto");
module.exports = function fakeOrthanc() {
  const instances = new Map(), studies = new Map(); const calls = [];
  // two demo studies for UI work and the tests of the study list
  const sid = n => (n.repeat(8).slice(0, 8) + "-").repeat(4) + n.repeat(8).slice(0, 8);
  const mkStudy = (n, name, pid, date, desc, mod, count) => ({ study: { ID: sid(n), ParentPatient: sid(n === "a" ? "e" : "f"), LastUpdate: "20261215T101500", MainDicomTags: { StudyDate: date, StudyDescription: desc, StudyInstanceUID: "1.2.3." + n, AccessionNumber: "" }, PatientMainDicomTags: { PatientName: name, PatientID: pid, PatientBirthDate: "19800101" }, Series: [sid(n === "a" ? "c" : "d")] }, series: [{ ID: sid(n === "a" ? "c" : "d"), Instances: Array.from({ length: count }, (_, i) => sid(String(i + 1))), MainDicomTags: { Modality: mod, SeriesNumber: "1", SeriesDescription: desc } }] });
  const demo = [mkStudy("a", "Smith^John", "12345", "20261201", "Bitewing right", "IO", 4), mkStudy("b", "Naidoo^Priya", "20988", "20261128", "Panoramic", "PX", 1)];
  const names = new Map(), from = new Map(), state = { short: false };      // what the files of a study say (the engine's list can lag behind), copies, and a copy that misses an image
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const mk = () => [1, 2, 3, 4, 5].map(() => crypto.randomBytes(4).toString("hex")).join("-");
  const server = http.createServer((req, res) => {
    const c = []; req.on("data", d => c.push(d)); req.on("end", () => {
      const body = Buffer.concat(c), u = req.url.split("?")[0]; calls.push(req.method + " " + u);
      const j = (code, o) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
      if (u === "/system") return j(200, { Version: "1.12.9", DicomAet: "UMBRELPACS", DicomPort: 4242, Name: "fake" });
      if (u === "/statistics") return j(200, { CountPatients: 1, CountStudies: studies.size, CountSeries: 1, CountInstances: instances.size, TotalDiskSizeMB: 1 });
      if (req.method === "POST" && u === "/instances") {
        // a "good" file is one that has the DICM marker; anything else Orthanc refuses, like the real engine for broken exports
        if (body.length < 132 || body.slice(128, 132).toString() !== "DICM" || body.slice(132, 140).every(x => x === 0)) return j(400, { HttpError: "Bad Request", Message: "Error in the DICOM file" });
        const sop = crypto.createHash("sha1").update(body).digest("hex").slice(0, 8), id = [sop, sop, sop, sop, sop].join("-"), study = ("s" + sop.slice(0, 7) + "-").repeat(4) + "s0000000";
        const dup = instances.has(id); instances.set(id, { study, body }); studies.set(study, true);
        return j(200, { ID: id, Status: dup ? "AlreadyStored" : "Success", ParentStudy: study, ParentSeries: id });
      }
      if (req.method === "POST" && u === "/tools/create-dicom") { const b = JSON.parse(body); const id = mk(), study = b.Parent ? "00000000-00000000-00000000-00000000-0000000p" : mk(); instances.set(id, { study, tags: b.Tags }); studies.set(study, true); return j(200, { ID: id, Path: "/instances/" + id }); }
      const f = /^\/instances\/([\w-]+)\/file$/.exec(u); if (f && req.method === "GET") { const i = instances.get(f[1]); if (!i || !i.body) return j(404, {}); res.writeHead(200, { "content-type": "application/dicom" }); return res.end(i.body); }
      const del = /^\/instances\/([\w-]+)$/.exec(u); if (del && req.method === "DELETE") return instances.delete(del[1]) ? j(200, {}) : j(404, {});
      if (req.method === "GET" && u === "/instances") return j(200, [...instances.keys()]);
      if (req.method === "GET" && /^\/instances\/[\w-]+$/.test(u)) return j(200, { ParentSeries: "00000000-00000000-00000000-00000000-0000000p", ParentStudy: "00000000-00000000-00000000-00000000-0000000p" });
      if (req.url === "/studies?expand") return j(200, demo.map(d => d.study));
      if (/^\/instances\/[\w-]+\/patient$/.test(u)) return j(200, { ID: sid(u.includes("11111111") ? "e" : "f") });
      let k; if ((k = /^\/patients\/([\w-]+)\/(studies|modify|reconstruct)$/.exec(u))) {
        const own = demo.filter(d => d.study.ParentPatient === k[1]); if (!own.length) return j(404, {}); if (k[2] === "studies") return j(200, own.map(d => d.study));
        if (k[2] === "reconstruct") { for (const d of own) d.study.PatientMainDicomTags.PatientName = names.get(own[0].study.ID) || d.study.PatientMainDicomTags.PatientName; return j(200, {}); }
        const b = JSON.parse(body); if (!b.KeepSource || !b.Force || b.Replace.PatientID !== own[0].study.PatientMainDicomTags.PatientID) return j(400, {}); for (const d of own) { const id = mk(), s = JSON.parse(JSON.stringify(d)); s.study.ID = id; s.study.MainDicomTags.StudyInstanceUID = "2.25." + id.replace(/\D/g, ""); names.set(id, b.Replace.PatientName); from.set(id, d.study.ID); s.count = (d.count || 6) - (state.short ? 1 : 0); demo.push(s); } return j(200, { ID: k[1] });
      }
      if ((k = /^\/studies\/([\w-]+)\/(shared-tags|metadata\/ModifiedFrom)$/.exec(u))) { const d = demo.find(x => x.study.ID === k[1]); if (!d) return j(404, {}); if (k[2] === "shared-tags") return j(200, { PatientName: names.get(k[1]) || d.study.PatientMainDicomTags.PatientName }); if (!from.has(k[1])) return j(404, {}); res.writeHead(200, { "content-type": "text/plain" }); return res.end(from.get(k[1])); }
      if (req.method === "DELETE" && (k = /^\/studies\/([\w-]+)$/.exec(u))) { const i = demo.findIndex(x => x.study.ID === k[1]); if (i < 0) return j(404, {}); demo.splice(i, 1); return j(200, {}); }
      if (u === "/studies") return j(200, [...studies.keys()]);
      if (req.method === "POST" && u === "/tools/find") return j(200, demo.map(d => d.study));
      let m;
      if ((m = /^\/studies\/([\w-]+)\/series$/.exec(u))) { const d = demo.find(x => x.study.ID === m[1]); return d ? j(200, d.series) : j(404, {}); }
      if ((m = /^\/studies\/([\w-]+)\/statistics$/.exec(u))) { const d = demo.find(x => x.study.ID === m[1]); return j(200, { CountInstances: d && d.count || 6, DiskSize: 5242880 }); }
      if ((m = /^\/studies\/([\w-]+)$/.exec(u))) { const d = demo.find(x => x.study.ID === m[1]); return d ? j(200, d.study) : j(404, {}); }
      if (/^\/instances\/[\w-]+\/preview$/.test(u)) { res.writeHead(200, { "content-type": "image/png" }); return res.end(PNG); }
      if (/^\/instances\/[\w-]+\/simplified-tags$/.test(u)) return j(200, { PatientName: "Smith^John", PatientID: "12345", StudyDate: "20261201", Modality: "IO", Columns: "1200", Rows: "800", PixelSpacing: "0.03\\0.03" });
      if (u === "/changes") return j(200, { Changes: demo.map((d, i) => ({ ChangeType: "NewStudy", ResourceType: "Study", ID: d.study.ID, Seq: i + 1 })), Done: true, Last: demo.length });
      if (u === "/plugins") return j(200, ["dicom-web", "stone-webviewer"]);
      if (u === "/modalities") return j(200, { handy: { AET: "HANDY", Host: "192.168.1.50", Port: 104 } });
      return j(404, { Message: "unknown" });
    });
  });
  return { server, instances, studies, calls, demo, names, from, state, listen: () => new Promise(r => server.listen(0, "127.0.0.1", () => r(server.address().port))), close: () => server.close() };
};
