import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm";

const $ = (id) => document.getElementById(id);
const VIEWS = ["view-signin", "view-forgot", "view-newpass", "view-mfa", "view-app"];

// Builds DOM nodes with textContent only, so names from uploaded files can't inject HTML.
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

const money = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", maximumFractionDigits: 0 });
const fmt = (n) => money.format(n);
const fmtDate = (d) => new Date(d + (d.length === 10 ? "T00:00:00" : "")).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

let toastTimer;
function toast(msg, isError = false) {
  const t = $("toast");
  t.textContent = msg;
  t.className = "toast" + (isError ? " error" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hidden"), 5000);
}

function show(view) {
  for (const v of VIEWS) $(v).classList.toggle("hidden", v !== view);
}

async function busy(button, fn) {
  button.disabled = true;
  try {
    await fn();
  } catch (err) {
    toast(err.message || String(err), true);
  } finally {
    button.disabled = false;
  }
}

// ---------- setup ----------
const cfg = await fetch("/api/config").then((r) => r.json());
const supabase = createClient(cfg.supabaseUrl, cfg.supabaseKey);

const state = { session: null, profile: null, isPlatformAdmin: false, latestLoad: null, charts: [] };

async function api(path, options = {}) {
  const { data } = await supabase.auth.getSession();
  const res = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${data.session?.access_token}`,
      ...(options.headers || {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error || `Request failed (${res.status})`), { status: res.status });
  return body;
}

// ---------- auth ----------
$("form-signin").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  busy(e.submitter, async () => {
    const { error } = await supabase.auth.signInWithPassword({ email: f.get("email"), password: f.get("password") });
    if (error) throw new Error("Email or password is incorrect");
    await afterSignIn();
  });
});

$("show-forgot").addEventListener("click", () => show("view-forgot"));
for (const b of document.querySelectorAll(".back-to-signin")) b.addEventListener("click", () => show("view-signin"));

$("form-forgot").addEventListener("submit", (e) => {
  e.preventDefault();
  const email = new FormData(e.target).get("email");
  busy(e.submitter, async () => {
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: location.origin });
    if (error) throw error;
    // Same message whether or not the account exists, so the form can't be used to find accounts.
    toast("If that email has an account, a reset link is on its way.");
    show("view-signin");
  });
});

$("form-newpass").addEventListener("submit", (e) => {
  e.preventDefault();
  const password = new FormData(e.target).get("password");
  busy(e.submitter, async () => {
    const { error } = await supabase.auth.updateUser({ password });
    if (error) throw error;
    toast("Password saved.");
    await afterSignIn();
  });
});

$("form-mfa").addEventListener("submit", (e) => {
  e.preventDefault();
  const code = new FormData(e.target).get("code");
  busy(e.submitter, async () => {
    const { data } = await supabase.auth.mfa.listFactors();
    const factor = data.totp.find((f) => f.status === "verified");
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
    if (error) throw new Error("That code didn't work. Check your app and try again.");
    e.target.reset();
    await afterSignIn();
  });
});

async function signOut() {
  await supabase.auth.signOut();
  location.reload();
}
$("signout").addEventListener("click", signOut);
for (const b of document.querySelectorAll(".signout-inline")) b.addEventListener("click", signOut);

supabase.auth.onAuthStateChange((event) => {
  if (event === "PASSWORD_RECOVERY") show("view-newpass");
});

async function afterSignIn() {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return show("view-signin");
  state.session = session;

  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal.nextLevel === "aal2" && aal.currentLevel !== "aal2") return show("view-mfa");

  const [{ data: profile }, platform] = await Promise.all([
    supabase.from("profiles").select("company_id, role, email, companies(name, ai_monthly_limit)").eq("user_id", session.user.id).maybeSingle(),
    api("/api/me").then((me) => me.isPlatformAdmin),
  ]);
  state.profile = profile;
  state.isPlatformAdmin = platform;

  $("who").classList.remove("hidden");
  $("who-text").textContent = session.user.email + (profile ? ` - ${profile.companies.name}` : " - platform admin");
  buildTabs();
  show("view-app");
}

// ---------- tabs ----------
function buildTabs() {
  const tabs = [];
  if (state.profile) tabs.push(["report", "Report"], ["saved", "Saved reports"]);
  if (state.profile?.role === "admin") tabs.push(["users", "Users"]);
  if (state.isPlatformAdmin) tabs.push(["load", "Load figures"]);
  tabs.push(["security", "Security"]);

  const nav = $("tabs");
  nav.replaceChildren(...tabs.map(([key, label]) => el("button", { "data-tab": key, onclick: () => openTab(key) }, label)));
  openTab(tabs[0][0]);
}

const loaders = { report: loadReport, saved: loadSaved, users: loadUsers, security: loadSecurity, load: loadFigureAdmin };
function openTab(key) {
  for (const b of $("tabs").children) b.classList.toggle("active", b.dataset.tab === key);
  for (const t of document.querySelectorAll(".tab")) t.classList.toggle("hidden", t.id !== `tab-${key}`);
  loaders[key]().catch((err) => toast(err.message, true));
}

// ---------- report ----------
const sum = (rows, section) => rows.filter((r) => r.section === section).reduce((a, r) => a + r.amount, 0);

function sectionTable(title, rows, section, totalLabel) {
  const lines = rows.filter((r) => r.section === section);
  return el("table", {},
    el("thead", {}, el("tr", {}, el("th", {}, title), el("th", { class: "num" }, ""))),
    el("tbody", {},
      lines.map((r) => el("tr", {}, el("td", {}, r.line), el("td", { class: "num" }, fmt(r.amount)))),
      el("tr", { class: "total" }, el("td", {}, totalLabel), el("td", { class: "num" }, fmt(sum(rows, section))))));
}

function kpi(label, value) {
  return el("div", { class: "kpi" }, el("div", { class: "label" }, label),
    el("div", { class: "value " + (value < 0 ? "neg" : "") }, fmt(value)));
}

// Renders a report from figures; used for the live report and for saved ones.
function renderReport(container, { companyName, asAt, figures, commentary }, opts = {}) {
  for (const c of state.charts) c.destroy();
  state.charts = [];

  const income = sum(figures, "income");
  const cos = sum(figures, "cost_of_sales");
  const expenses = sum(figures, "expenses");
  const gross = income - cos;
  const net = gross - expenses;
  const assets = sum(figures, "assets");
  const liabilities = sum(figures, "liabilities");

  const canvas = el("canvas", { "aria-label": "Income, costs and profit chart", role: "img" });
  const commentaryBox = el("div", { class: "commentary" }, commentary || "");

  container.replaceChildren(
    el("div", { class: "card" },
      el("h2", {}, `${companyName} - monthly management report`),
      el("div", { class: "asat" }, `Figures as at ${fmtDate(asAt)}`),
      el("div", { class: "kpis" },
        kpi("Income", income), kpi("Gross profit", gross), kpi("Net profit", net), kpi("Net assets", assets - liabilities)),
      el("div", { class: "grid2" },
        el("div", {},
          el("h3", {}, "Profit and loss"),
          sectionTable("Income", figures, "income", "Total income"),
          sectionTable("Cost of sales", figures, "cost_of_sales", "Total cost of sales"),
          el("table", {}, el("tbody", {}, el("tr", { class: "total" }, el("td", {}, "Gross profit"), el("td", { class: "num" }, fmt(gross))))),
          sectionTable("Expenses", figures, "expenses", "Total expenses"),
          el("table", {}, el("tbody", {}, el("tr", { class: "total" }, el("td", {}, "Net profit"), el("td", { class: "num " + (net < 0 ? "neg" : "pos") }, fmt(net)))))),
        el("div", {},
          el("h3", {}, "Income and costs"),
          el("div", { class: "chart-wrap" }, canvas),
          el("h3", {}, "Balance sheet"),
          sectionTable("Assets", figures, "assets", "Total assets"),
          sectionTable("Liabilities", figures, "liabilities", "Total liabilities"),
          sectionTable("Equity", figures, "equity", "Total equity"))),
      el("div", { class: "grid2" },
        el("div", {}, el("h3", {}, "Debtors (owed to you)"), sectionTable("Customer", figures, "debtors", "Total debtors")),
        el("div", {}, el("h3", {}, "Creditors (you owe)"), sectionTable("Supplier", figures, "creditors", "Total creditors")))),
    el("div", { class: "card" },
      el("h3", {}, "Commentary"),
      commentaryBox,
      opts.actions ? opts.actions(commentaryBox) : null),
  );

  state.charts.push(new Chart(canvas, {
    type: "bar",
    data: {
      labels: ["Income", "Cost of sales", "Expenses", "Net profit"],
      datasets: [{ data: [income, cos, expenses, net], backgroundColor: ["#1f5f8b", "#8aa9c1", "#c0a062", net < 0 ? "#b3261e" : "#1d7a46"] }],
    },
    options: { animation: false, maintainAspectRatio: false, plugins: { legend: { display: false } },
      scales: { y: { ticks: { callback: (v) => fmt(v) } } } },
  }));
}

async function loadReport() {
  const container = $("report");
  const { data: load, error } = await supabase
    .from("figure_loads").select("id, as_at, figures, loaded_at")
    .order("as_at", { ascending: false }).order("loaded_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw error;
  if (!load) {
    container.replaceChildren(el("div", { class: "card" }, "No figures have been loaded for your company yet."));
    return;
  }
  state.latestLoad = load;

  renderReport(container, { companyName: state.profile.companies.name, asAt: load.as_at, figures: load.figures, commentary: "" }, {
    actions: (box) => {
      const usage = el("span", { class: "muted" });
      const aiBtn = el("button", { class: "secondary" }, "Write AI commentary");
      aiBtn.addEventListener("click", () => busy(aiBtn, async () => {
        box.textContent = "Writing commentary...";
        try {
          const r = await api("/api/commentary", { method: "POST", body: JSON.stringify({ figure_load_id: load.id }) });
          box.textContent = r.commentary;
          usage.textContent = `${r.used} of ${r.limit} AI commentaries used this month`;
        } catch (err) {
          box.textContent = "";
          throw err;
        }
      }));
      const title = el("input", { value: `Report as at ${fmtDate(load.as_at)}`, "aria-label": "Report title", maxlength: "200" });
      const saveBtn = el("button", {}, "Save report");
      saveBtn.addEventListener("click", () => busy(saveBtn, async () => {
        const { error } = await supabase.from("reports").insert({
          title: title.value.trim() || "Untitled report",
          as_at: load.as_at,
          content: { companyName: state.profile.companies.name, figures: load.figures, commentary: box.textContent },
        });
        if (error) throw error;
        toast("Report saved.");
      }));
      const printBtn = el("button", { class: "secondary", onclick: () => print() }, "Print / PDF");
      return el("div", { class: "actions" }, aiBtn, usage, el("span", { class: "spacer" }), title, saveBtn, printBtn);
    },
  });
}

// ---------- saved reports ----------
async function loadSaved() {
  $("saved-view").replaceChildren();
  const { data, error } = await supabase.from("reports").select("id, title, as_at, created_at").order("created_at", { ascending: false });
  if (error) throw error;
  const body = $("saved-list");
  if (!data.length) return body.replaceChildren(el("tr", {}, el("td", { colspan: "4", class: "muted" }, "No saved reports yet.")));
  body.replaceChildren(...data.map((r) => el("tr", {},
    el("td", {}, r.title),
    el("td", {}, fmtDate(r.as_at)),
    el("td", {}, new Date(r.created_at).toLocaleString("en-GB")),
    el("td", { class: "num" },
      el("button", { class: "secondary", onclick: () => openSaved(r.id) }, "Open"), " ",
      el("button", { class: "danger", onclick: (e) => deleteSaved(r.id, e.target) }, "Delete")))));
}

async function openSaved(id) {
  const { data, error } = await supabase.from("reports").select("as_at, content").eq("id", id).single();
  if (error) return toast(error.message, true);
  renderReport($("saved-view"), { ...data.content, asAt: data.as_at });
  $("saved-view").scrollIntoView({ behavior: "smooth" });
}

function deleteSaved(id, btn) {
  if (!confirm("Delete this saved report?")) return;
  busy(btn, async () => {
    const { error } = await supabase.from("reports").delete().eq("id", id);
    if (error) throw error;
    await loadSaved();
  });
}

// ---------- users (company admin) ----------
async function loadUsers() {
  $("users-company").textContent = state.profile.companies.name;
  const { users } = await api("/api/users");
  $("users-list").replaceChildren(...users.map((u) => el("tr", {},
    el("td", {}, u.email),
    el("td", {}, u.role === "admin" ? "Admin" : "Member"),
    el("td", { class: "num" }, u.user_id === state.session.user.id ? el("span", { class: "muted" }, "you")
      : el("button", { class: "danger", onclick: (e) => removeUser(u, e.target) }, "Remove")))));
}

function removeUser(u, btn) {
  if (!confirm(`Remove ${u.email}? They will no longer be able to sign in.`)) return;
  busy(btn, async () => {
    await api(`/api/users?id=${encodeURIComponent(u.user_id)}`, { method: "DELETE" });
    toast("User removed.");
    await loadUsers();
  });
}

$("form-adduser").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  busy(e.submitter, async () => {
    const r = await api("/api/users", { method: "POST", body: JSON.stringify({ email: f.get("email"), role: f.get("role") }) });
    const box = $("newuser-result");
    box.replaceChildren(
      el("div", {}, `${r.email} can now sign in with this one-time password: `, el("code", {}, r.tempPassword)),
      el("div", { class: "muted" }, "It's shown only once. In production this would be an emailed invite link instead."));
    box.classList.remove("hidden");
    e.target.reset();
    await loadUsers();
  });
});

// ---------- security (2-step login) ----------
let enrollingFactorId = null;

async function loadSecurity() {
  const isDemo = state.session.user.app_metadata?.demo;
  const { data } = await supabase.auth.mfa.listFactors();
  const verified = data.totp.filter((f) => f.status === "verified");
  const status = $("mfa-status");
  $("mfa-enroll").classList.add("hidden");

  if (verified.length) {
    const off = el("button", { class: "danger" }, "Turn off 2-step login");
    off.addEventListener("click", () => busy(off, async () => {
      const { error } = await supabase.auth.mfa.unenroll({ factorId: verified[0].id });
      if (error) throw error;
      await supabase.auth.refreshSession();
      toast("2-step login turned off.");
      await loadSecurity();
    }));
    status.replaceChildren(el("p", { class: "pos" }, "2-step login is on. You'll need a code from your app each time you sign in."), off);
  } else if (isDemo) {
    status.replaceChildren(el("p", {}, "2-step login is off for the shared demo accounts, so one visitor can't lock out the next. Accounts you add from the Users tab can turn it on here."));
  } else {
    const on = el("button", {}, "Set up 2-step login");
    on.addEventListener("click", () => busy(on, async () => {
      // Clear a half-finished setup from earlier, otherwise enroll can fail.
      for (const f of data.totp.filter((f) => f.status !== "verified")) await supabase.auth.mfa.unenroll({ factorId: f.id });
      const { data: enr, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: "Authenticator app" });
      if (error) throw error;
      enrollingFactorId = enr.id;
      $("mfa-qr").src = enr.totp.qr_code;
      $("mfa-secret").textContent = enr.totp.secret;
      $("mfa-enroll").classList.remove("hidden");
    }));
    status.replaceChildren(el("p", {}, "2-step login is off. Turn it on so a stolen password alone isn't enough to see your figures."), on);
  }
}

$("form-mfa-enroll").addEventListener("submit", (e) => {
  e.preventDefault();
  const code = new FormData(e.target).get("code");
  busy(e.submitter, async () => {
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: enrollingFactorId, code });
    if (error) throw new Error("That code didn't work. Check the time on your phone and try again.");
    e.target.reset();
    toast("2-step login is on.");
    await loadSecurity();
  });
});

// ---------- load figures (platform admin) ----------
async function loadFigureAdmin() {
  const { companies } = await api("/api/figures");
  $("load-company").replaceChildren(el("option", { value: "" }, "Choose a client"), ...companies.map((c) => el("option", { value: c.id }, c.name)));
  $("load-status").replaceChildren(...companies.map((c) => el("tr", {},
    el("td", {}, c.name),
    el("td", {}, c.latest ? fmtDate(c.latest.as_at) : "none yet"),
    el("td", {}, c.latest ? new Date(c.latest.loaded_at).toLocaleString("en-GB") : ""))));
}

// Small CSV parser: handles quoted fields with commas and doubled quotes.
function parseCsv(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const nonEmpty = rows.filter((r) => r.some((c) => c.trim()));
  const header = nonEmpty.shift()?.map((h) => h.trim().toLowerCase().replace(/^﻿/, "")) || [];
  for (const col of ["section", "line", "amount"])
    if (!header.includes(col)) throw new Error(`The CSV needs a "${col}" column`);
  return nonEmpty.map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? "").trim()])))
    .map((r) => ({ ...r, amount: r.amount.replace(/[£$,\s]/g, "").replace(/^\((.*)\)$/, "-$1") }));
}

let parsedRows = null;
$("form-load").elements.file.addEventListener("change", async (e) => {
  parsedRows = null;
  const file = e.target.files[0];
  const preview = $("load-preview");
  if (!file) return (preview.textContent = "");
  try {
    parsedRows = parseCsv(await file.text());
    preview.textContent = `${parsedRows.length} rows ready to load.`;
  } catch (err) {
    preview.textContent = "";
    toast(err.message, true);
  }
});

$("form-load").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  busy(e.submitter, async () => {
    if (!parsedRows) throw new Error("Choose a CSV file first");
    const r = await api("/api/figures", { method: "POST", body: JSON.stringify({ company_id: f.get("company_id"), as_at: f.get("as_at"), rows: parsedRows }) });
    toast(`Loaded ${r.rows} rows, figures as at ${fmtDate(r.load.as_at)}.`);
    e.target.reset();
    parsedRows = null;
    $("load-preview").textContent = "";
    await loadFigureAdmin();
  });
});

// ---------- start ----------
const { data: { session } } = await supabase.auth.getSession();
if (location.hash.includes("type=recovery")) show("view-newpass");
else if (session) afterSignIn().catch((err) => { toast(err.message, true); show("view-signin"); });
else show("view-signin");
