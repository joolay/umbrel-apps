// A searchable address box. Ends with the map's own property id (pid), never free text.
(function () {
  "use strict";
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
  window.AddressBox = function (text, request, noDetect) {
    const node = el("div", "addr"), label = el("label", "", text), input = el("input"), list = el("div", "addr-list"), note = el("p", "addr-note"), more = el("button", "addr-more", "Search OpenStreetMap");
    more.type = "button"; more.hidden = true;
    input.type = "search"; input.autocomplete = "off"; input.placeholder = "Start typing your street address";
    label.appendChild(input); const here = el("button", "addr-more", "Detect my location"); here.type = "button"; here.hidden = !!noDetect;
    node.append(label, here, list, note, more);
    let pid = "", required = true, timer, turn = 0;
    const valid = () => input.setCustomValidity(required && !pid ? "Choose the address from the list." : "");
    const clear = () => { list.textContent = ""; note.textContent = ""; more.hidden = true; };
    function set(id, shown) { turn++; clearTimeout(timer); pid = id || ""; input.value = pid ? shown || "" : ""; clear(); valid(); }
    async function search(osm) {
      const mine = ++turn, q = input.value.trim();
      if (q.length < 3) return clear();
      try {
        const j = await request("POST", "api/address/search", { q, osm });
        if (mine !== turn) return;
        clear();
        offer(j.results);
        if (j.osm) note.textContent = (j.results.length ? "" : "Not found on these streets. ") + "© OpenStreetMap contributors";
        else { more.hidden = !j.canOsm; if (!j.results.length) note.textContent = "No matching address yet."; }
      } catch (e) { if (mine === turn) { clear(); note.textContent = e.message; } }
    }
    more.onclick = () => search(true);
    function offer(results) {
      for (const r of results) { const b = el("button", "addr-item", r.text); b.type = "button"; b.onclick = () => set(r.pid, r.text); list.appendChild(b); }
    }
    here.onclick = () => {
      set(""); const mine = turn;
      if (!window.isSecureContext || !navigator.geolocation) return (note.textContent = "Location works only on the https address. Type your address instead.");
      note.textContent = "Finding you…";
      navigator.geolocation.getCurrentPosition(async pos => {
        try {
          const j = await request("POST", "api/address/locate", { lat: pos.coords.latitude, lon: pos.coords.longitude });
          if (mine !== turn) return;
          clear(); offer(j.results);
          const rough = pos.coords.accuracy > 50 ? " Your location is only accurate to about " + Math.round(pos.coords.accuracy) + " m." : "";
          note.textContent = j.results.length ? "Tap your address." + rough : "No property on these streets is near you." + rough;
        } catch (e) { if (mine === turn) note.textContent = e.message; }
      }, e => { if (mine === turn) note.textContent = e.code === 1 ? "Location is blocked. Allow it for this site, or type your address." : "Couldn't find you. Type your address instead."; }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
    };
    input.oninput = () => { pid = ""; valid(); turn++; clearTimeout(timer); timer = setTimeout(() => search(false), 300); };
    input.onkeydown = e => {
      if (e.key !== "Enter" || pid) return;
      e.preventDefault(); clearTimeout(timer);
      const all = list.querySelectorAll("button"); if (all.length === 1) all[0].click(); else search(true);
    };
    valid();
    return { node, input, set, get pid() { return pid; }, require(on) { required = on; valid(); } };
  };
})();
