// Checks, against the real database, that one company can't read or change
// another company's data, and that 2-step login is enforced by the database.
// Run after "npm run seed". Exits with code 1 if any check fails.
import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const URL_ = process.env.SUPABASE_URL;
const PUB = process.env.SUPABASE_PUBLISHABLE_KEY;
const PASSWORD = "DemoPass!2026";
const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(URL_, process.env.SUPABASE_SECRET_KEY, opts);

let failed = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failed++;
}

async function signIn(email, password = PASSWORD) {
  const c = createClient(URL_, PUB, opts);
  const { error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw new Error(`Sign-in failed for ${email}: ${error.message}`);
  return c;
}

const { data: companies } = await admin.from("companies").select("id, name");
const harbour = companies.find((c) => c.name === "Harbour Lane Bakery");
const copper = companies.find((c) => c.name === "Copperfield Joinery");

// --- a Harbour Lane user tries to reach Copperfield's data ---
const h = await signIn("admin@harbourlane.example");

for (const table of ["companies", "profiles", "figure_loads", "reports", "ai_usage"]) {
  const col = table === "companies" ? "id" : "company_id";
  const { data, error } = await h.from(table).select(col);
  const foreign = (data || []).filter((r) => r[col] !== harbour.id);
  check(`${table}: only own company's rows are visible`, !error && foreign.length === 0, error?.message || `${data.length} rows, ${foreign.length} foreign`);
}

{
  const { data, error } = await h.from("figure_loads").select("id").eq("company_id", copper.id);
  check("asking for the other company's figures by id returns nothing", !error && data.length === 0, error?.message);
}
{
  const { error } = await h.from("reports").insert({ company_id: copper.id, title: "planted", as_at: "2026-11-30", content: {} });
  check("can't save a report into the other company", /row-level security/i.test(error?.message || ""), error?.message);
  const { error: ownErr } = await h.from("reports").insert({ title: "own company test", as_at: "2026-11-30", content: {} });
  check("can save a report into own company", !ownErr, ownErr?.message);
  await admin.from("reports").delete().eq("title", "own company test");
}
{
  const { data: target } = await admin.from("reports").select("id").eq("company_id", copper.id).limit(1).single();
  await h.from("reports").delete().eq("id", target.id);
  const { data: still } = await admin.from("reports").select("id").eq("id", target.id).maybeSingle();
  check("can't delete the other company's report", Boolean(still));
}
{
  const { error } = await h.from("figure_loads").insert({ company_id: harbour.id, as_at: "2026-12-31", figures: [] });
  check("users can't load figures directly (server only)", Boolean(error), error?.message);
}
{
  const { error } = await h.from("profiles").update({ role: "admin", company_id: copper.id }).eq("user_id", (await h.auth.getUser()).data.user.id).select();
  const { data: p } = await admin.from("profiles").select("company_id").eq("email", "admin@harbourlane.example").single();
  check("users can't move themselves to another company", p.company_id === harbour.id, error?.message || "update ignored");
}
{
  const { error } = await h.rpc("try_consume_ai_call", { p_company: copper.id, p_month: "2026-12" });
  check("users can't call the AI usage counter directly", Boolean(error), error?.message);
}
{
  const { data } = await h.from("platform_admins").select("user_id");
  check("the platform admin list is hidden", (data || []).length === 0);
}

// --- not signed in at all ---
{
  const anon = createClient(URL_, PUB, opts);
  const { data } = await anon.from("figure_loads").select("id");
  check("signed-out visitors see no figures", (data || []).length === 0);
}

// --- 2-step login: a session that skipped the code can't read figures ---
function totp(secretBase32) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of secretBase32.replace(/=+$/, "").toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const hmac = crypto.createHmac("sha1", key).update(counter).digest();
  const o = hmac[hmac.length - 1] & 0xf;
  return String((hmac.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

const tempEmail = `mfa-test-${Date.now()}@harbourlane.example`;
const { data: created } = await admin.auth.admin.createUser({ email: tempEmail, password: PASSWORD, email_confirm: true });
const tempId = created.user.id;
try {
  await admin.from("profiles").insert({ user_id: tempId, company_id: harbour.id, email: tempEmail, role: "member" });

  const t1 = await signIn(tempEmail);
  const { data: enr, error: enrErr } = await t1.auth.mfa.enroll({ factorType: "totp" });
  if (enrErr) throw enrErr;
  const { error: vErr } = await t1.auth.mfa.challengeAndVerify({ factorId: enr.id, code: totp(enr.totp.secret) });
  check("2-step login can be turned on", !vErr, vErr?.message);

  const t2 = await signIn(tempEmail); // password only: aal1
  const { data: before, error: bErr } = await t2.from("figure_loads").select("id");
  check("with 2-step login on, password alone shows no figures", !bErr && before.length === 0, bErr?.message || `${before.length} rows`);

  const { error: cErr } = await t2.auth.mfa.challengeAndVerify({ factorId: enr.id, code: totp(enr.totp.secret) });
  const { data: after, error: aErr } = await t2.from("figure_loads").select("id");
  check("after entering the code, figures are visible", !cErr && !aErr && after.length > 0, cErr?.message || aErr?.message || `${after.length} rows`);
} finally {
  await admin.auth.admin.deleteUser(tempId);
}

console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
process.exit(failed ? 1 : 0);
