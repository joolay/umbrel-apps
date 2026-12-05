// Reading eThekwini (or any WGS84) GeoJSON: outlines of Musgrave only, with a stable id per property.
(function (root) {
  const AREA = [30.975, -29.870, 31.025, -29.825];   // west, south, east, north
  const centre = r => { let x = 0, y = 0; for (const p of r) { x += p[0]; y += p[1]; } return [x / r.length, y / r.length]; };
  const inside = (p, r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > p[1]) !== (r[j][1] > p[1]) && p[0] < (r[j][0] - r[i][0]) * (p[1] - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) c = !c; return c; };
  const idOf = r => { const c = centre(r); return "p" + Math.round((c[0] + 180) * 1e5).toString(36) + "-" + Math.round((c[1] + 90) * 1e5).toString(36); };
  // A building has no number of its own: it is known by where its middle is (about a metre), and belongs to the property that middle is in.
  const buildingKey = r => centre(r).map(n => n.toFixed(5)).join(",");
  const buildingsOn = (parcel, buildings) => (parcel ? buildings.filter(r => inside(centre(r), parcel.ring)) : []);
  function rings(json, area) {
    const a = area || AREA, out = [];
    for (const f of (json && json.features) || []) {
      const g = f.geometry; if (!g) continue;
      const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
      for (const poly of polys) { const r = poly[0]; if (!r || r.length < 3) continue; const c = centre(r); if (c[0] >= a[0] && c[0] <= a[2] && c[1] >= a[1] && c[1] <= a[3]) out.push(r.map(p => [p[0], p[1]])); }
    }
    return out;
  }
  const api = { rings, centre, inside, idOf, buildingKey, buildingsOn, AREA };
  if (typeof module === "object") module.exports = api; else root.Geo = api;
})(this);
