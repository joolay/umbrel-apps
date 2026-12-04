// Welcome, POPIA notice, create account and sign in. Accounts belong to this app only.
(function () {
  "use strict";
  document.body.classList.add("jz-gate");
  // Remember the version running at sign-in, so the "Updated" mark shows if the app is updated during this session (jz.js reads the same key).
  try { fetch("api/version", { cache: "no-store" }).then(r => r.json()).then(j => { if (j && j.version) localStorage.setItem("jz.loginver:api/version", j.version); }).catch(() => {}); } catch (e) { /* no version feed */ }
  const view = document.getElementById("view"), sub = document.getElementById("sub");
  async function api(method, path, body) {
    const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.message || "Something went wrong."), { status: r.status });
    return j;
  }
  const QA = window.JZQuick ? JZQuick({ app: "neighbourhood-watch", name: "Neighbourly", request: api }) : null;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
  const enter = token => { try { localStorage.setItem("gd.token", token); } catch (e) {} location.replace("./"); };
  function field(form, label, type, auto, required) {
    const l = el("label", "", label), i = el("input"); i.type = type; i.autocomplete = auto; i.required = required !== false; l.appendChild(i); form.appendChild(l); return i;
  }
  function tick(form, text) { const l = el("label", "agree"), i = el("input"); i.type = "checkbox"; i.required = true; l.appendChild(i); l.appendChild(el("span", "", text)); form.appendChild(l); return i; }
  const button = (text, cls, fn) => { const b = el("button", cls, text); b.type = fn ? "button" : "submit"; if (fn) b.onclick = fn; return b; };
  function page(title) { view.textContent = ""; sub.textContent = title; scrollTo(0, 0); }
  function noticeBox(n) {
    const box = el("div", "jz-note notice"); box.tabIndex = 0;
    for (const [h, t] of n.sections) { box.appendChild(el("h3", "", h)); box.appendChild(el("p", "", t)); }
    return box;
  }
  function submit(form, err, fn) {
    form.onsubmit = async e => { e.preventDefault(); err.textContent = ""; const b = form.querySelector(".jz-go"); b.disabled = true; try { await fn(); } catch (x) { err.textContent = x.message; } b.disabled = false; };
  }

  function signIn() {
    page("Sign in");
    const f = el("form", "jz-form"), email = field(f, "Email", "email", "username"), pass = field(f, "Password", "password", "current-password"), err = el("p", "jz-err");
    f.append(err, button("Sign in", "jz-go")); view.appendChild(f);
    view.appendChild(button("New here? Create an account", "jz-alt", welcome));
    const foot = el("p", "jz-foot", "Forgot your password? Ask the master administrator for a temporary one."); view.appendChild(foot);
    api("GET", "api/public").then(p => { if (p.contact) foot.textContent += " Blocked, or need to report abuse? Contact " + p.contact + "."; }).catch(() => {});
    submit(f, err, async () => enter((await api("POST", "api/account/login", { email: email.value, password: pass.value })).token));
  }
  async function welcome() {
    const pub = await api("GET", "api/public");
    if (pub.first) return setup();
    page("Welcome. Please read how your information is used.");
    view.appendChild(noticeBox(pub.notice));
    const f = el("form", "jz-form"), a = tick(f, "I have read this notice and I agree"), adult = tick(f, "I am 18 or older");
    f.appendChild(button("Continue", "jz-go")); view.appendChild(f);
    view.appendChild(button("I already have an account", "jz-alt", signIn));
    f.onsubmit = e => { e.preventDefault(); account({ noticeVersion: pub.notice.version, agree: a.checked, adult: adult.checked }); };
  }
  function account(extra, kept) {
    page(extra.invite ? "Create your account" : "Step 1 of 2: create your account");
    const f = el("form", "jz-form"), name = field(f, "Full name", "text", "name"), email = field(f, "Email", "email", "username"), phone = field(f, "Phone", "tel", "tel"), pass = field(f, "Password (8 or more characters)", "password", "new-password"), err = el("p", "jz-err");
    pass.minLength = 8;
    if (kept) { name.value = kept.name; email.value = kept.email; phone.value = kept.phone; pass.value = kept.password; }
    f.append(err, button("Next", "jz-go")); view.appendChild(f);
    submit(f, err, async () => {
      if (phone.value.replace(/\D/g, "").length < 9) throw new Error("Give your full phone number.");
      home(extra, { name: name.value, email: email.value, phone: phone.value, password: pass.value });
    });
  }
  function choice(form, text, options) {
    const l = el("label", "", text), s = el("select"); s.required = true; s.add(new Option("Choose", ""));
    for (const [v, t] of options) s.add(new Option(t, v));
    l.appendChild(s); form.appendChild(l); return s;
  }
  // Where the person lives: asked of everyone who signs up.
  function home(extra, who) {
    page(extra.invite ? "Your home: " + extra.at : "Step 2 of 2: register where you live or own");
    const f = el("form", "jz-form"), err = el("p", "jz-err");
    let addr = null;
    if (!extra.invite) {
      addr = AddressBox("Address", api); f.appendChild(addr.node);
    }
    const kind = choice(f, "Dwelling type", [["house", "House"], ["business", "Business"], ["apartment", "Apartment"], ["outhouse", "Outhouse"]]);
    const unit = field(f, "Unit or flat number", "text", "address-line2", false); unit.maxLength = 20;
    const tenure = choice(f, "Resident type", [["owner", "Owner"], ["tenant", "Tenant"], ["employee", "Employee"]]);
    const use = choice(f, "Do you live there?", [["live", "Yes"], ["rented", "No, it's rented out"], ["nonres", "No, it's not residential"]]);
    const since = field(f, "Resident since", "date", "off"); since.max = new Date().toLocaleDateString("en-CA");
    const ask = () => {
      const owner = tenure.value === "owner", away = owner && (use.value === "rented" || use.value === "nonres");
      use.parentNode.hidden = !owner; use.required = owner;
      since.parentNode.firstChild.textContent = away ? "Owner since" : "Resident since";
      unit.parentNode.hidden = kind.value !== "apartment"; unit.required = kind.value === "apartment";
    };
    kind.onchange = tenure.onchange = use.onchange = ask; ask();
    f.append(err, button("Create account", "jz-go")); view.appendChild(f);
    view.appendChild(button("Back", "jz-alt", () => account(extra, who)));
    submit(f, err, async () => {
      const { at, ...base } = extra;
      enter((await api("POST", "api/register", { ...base, ...who, pid: addr ? addr.pid : "", kind: kind.value, unit: unit.value, tenure: tenure.value, use: use.value, since: since.value })).token);
    });
  }
  function setup() {
    page("Set up your master account");
    const f = el("form", "jz-form"), code = field(f, "Setup code (the app's password shown in umbrelOS)", "password", "off");
    const name = field(f, "Your full name (responsible party)", "text", "name"), contact = field(f, "Contact email (shown in the privacy notice)", "email", "email"), err = el("p", "jz-err");
    f.append(err, button("Show the privacy notice", "jz-go")); view.appendChild(f);
    submit(f, err, async () => {
      const base = { setupCode: code.value, party: { name: name.value, contact: contact.value } };
      const n = (await api("POST", "api/register", base)).review;
      page("This is the notice everyone will accept");
      view.appendChild(noticeBox(n));
      const g = el("form", "jz-form"), a = tick(g, "I have read this notice and I agree"), adult = tick(g, "I am 18 or older");
      g.appendChild(button("Continue", "jz-go")); view.appendChild(g);
      g.onsubmit = e => { e.preventDefault(); account({ ...base, noticeVersion: n.version, agree: a.checked, adult: adult.checked }); };
    });
  }
  async function invited(code) {
    let i;
    try { i = await api("POST", "api/invite/check", { code }); }
    catch (e) { page(e.message); view.appendChild(button("Sign in instead", "jz-alt", signIn)); return; }
    page(i.from + " invited you: " + i.address + (i.demo ? " (demo)" : ""));
    view.appendChild(noticeBox(i.notice));
    const f = el("form", "jz-form"), a = tick(f, "I have read this notice and I agree"), adult = tick(f, "I am 18 or older"), here = tick(f, "I live at or own " + i.address);
    f.appendChild(button("Continue", "jz-go")); view.appendChild(f);
    view.appendChild(button("I already have an account", "jz-alt", signIn));
    f.onsubmit = e => { e.preventDefault(); if (here.checked) account({ invite: code, at: i.address, noticeVersion: i.notice.version, agree: a.checked, adult: adult.checked }); };
  }
  (async () => {
    try {
      const code = (location.hash.match(/^#invite=([\w-]+)$/) || [])[1];
      if (code) return await invited(code);
      const pub = await api("GET", "api/public");
      if (pub.first) return setup();
      if (QA && QA.has()) { const r = await QA.signIn(); if (r) return enter(r.token); }
      let known = false; try { known = localStorage.getItem("nw.known") === "1"; } catch (e) {}
      return known ? signIn() : welcome();
    } catch (e) { page(e.message); }
  })();
})();
