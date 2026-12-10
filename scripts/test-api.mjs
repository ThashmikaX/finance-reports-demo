// Checks the server functions' role checks over HTTP. Needs the app running
// (vercel dev, or a deployed URL) at APP_URL, and the demo data from "npm run seed".
import { createClient } from "@supabase/supabase-js";

const APP = (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");
const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, opts);

let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failed++;
};

async function token(email) {
  const c = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_PUBLISHABLE_KEY, opts);
  const { data, error } = await c.auth.signInWithPassword({ email, password: "DemoPass!2026" });
  if (error) throw error;
  return data.session.access_token;
}

async function call(path, tok, init = {}) {
  const res = await fetch(APP + path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

const hAdmin = await token("admin@harbourlane.example");
const hStaff = await token("staff@harbourlane.example");
const cAdmin = await token("admin@copperfield.example");
const owner = await token("owner@reports-demo.example");
const { data: companies } = await admin.from("companies").select("id, name");
const harbour = companies.find((c) => c.name === "Harbour Lane Bakery");

// Users screen
let r = await call("/api/users", null);
check("users: signed-out request is refused", r.status === 401, r.status);
r = await call("/api/users", "not-a-real-token");
check("users: forged token is refused", r.status === 401, r.status);
r = await call("/api/users", hStaff);
check("users: a member (not admin) is refused", r.status === 403, r.status);
r = await call("/api/users", hAdmin);
const emails = (r.body.users || []).map((u) => u.email);
check("users: admin sees only own company's users", r.status === 200 && emails.length > 0 && emails.every((e) => e.endsWith("@harbourlane.example")), emails.join(", "));

const copperAdminId = (await admin.from("profiles").select("user_id").eq("email", "admin@copperfield.example").single()).data.user_id;
r = await call(`/api/users?id=${copperAdminId}`, hAdmin, { method: "DELETE" });
check("users: can't remove a user from another company", r.status === 404, r.status);

const newEmail = `api-test-${Date.now()}@harbourlane.example`;
r = await call("/api/users", hAdmin, { method: "POST", body: JSON.stringify({ email: newEmail, role: "member" }) });
check("users: admin can add a user", r.status === 201 && r.body.tempPassword, r.status);
const c2 = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_PUBLISHABLE_KEY, opts);
const { error: loginErr } = await c2.auth.signInWithPassword({ email: newEmail, password: r.body.tempPassword });
check("users: the new user can sign in with the one-time password", !loginErr, loginErr?.message);
r = await call(`/api/users?id=${r.body.user_id}`, hAdmin, { method: "DELETE" });
check("users: admin can remove that user", r.status === 200, r.status);
const hStaffId = (await admin.from("profiles").select("user_id").eq("email", "staff@harbourlane.example").single()).data.user_id;
r = await call(`/api/users?id=${hStaffId}`, hAdmin, { method: "DELETE" });
check("users: shared demo accounts can't be removed", r.status === 403, r.status);

// Figures loading
r = await call("/api/figures", hAdmin);
check("figures: a company admin can't load figures", r.status === 403, r.status);
r = await call("/api/figures", owner);
check("figures: platform admin sees every client", r.status === 200 && r.body.companies.length >= 2, r.status);
r = await call("/api/figures", owner, { method: "POST", body: JSON.stringify({ company_id: harbour.id, as_at: "2026-11-30", rows: [{ section: "income", line: "x", amount: "abc" }] }) });
check("figures: a bad amount is rejected with the row number", r.status === 400 && /Row 2/.test(r.body.error), r.body.error);
r = await call("/api/figures", owner, { method: "POST", body: JSON.stringify({ company_id: harbour.id, as_at: "2026-13-45", rows: [{ section: "income", line: "x", amount: 1 }] }) });
check("figures: an invalid date is rejected", r.status === 400, r.body.error);

// AI commentary
const { data: copperLoad } = await admin.from("figure_loads").select("id").neq("company_id", harbour.id).limit(1).single();
r = await call("/api/commentary", hAdmin, { method: "POST", body: JSON.stringify({ figure_load_id: copperLoad.id }) });
check("commentary: can't request another company's figures", r.status === 404 || r.status === 503, `${r.status} ${r.body.error}`);
r = await call("/api/commentary", cAdmin, { method: "POST", body: JSON.stringify({ figure_load_id: copperLoad.id }) });
check("commentary: own figures work (or AI is not configured)", r.status === 200 || r.status === 503, `${r.status} ${r.body.error || (r.body.commentary || "").slice(0, 60)}`);

console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
process.exit(failed ? 1 : 0);
