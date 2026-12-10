// Creates (or resets) the demo companies, accounts and figures.
// Safe to re-run: it restores demo passwords and removes any 2-step login a
// visitor may have added to a shared demo account.
import { readFile } from "node:fs/promises";
import { createClient } from "@supabase/supabase-js";

export const DEMO_PASSWORD = "DemoPass!2026";
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const must = ({ data, error }) => {
  if (error) throw error;
  return data;
};

async function company(name, limit) {
  const existing = must(await admin.from("companies").select("id").eq("name", name).maybeSingle());
  if (existing) return existing.id;
  return must(await admin.from("companies").insert({ name, ai_monthly_limit: limit }).select("id").single()).id;
}

async function listAllUsers() {
  const all = [];
  for (let page = 1; ; page++) {
    const { users } = must(await admin.auth.admin.listUsers({ page, perPage: 1000 }));
    all.push(...users);
    if (users.length < 1000) return all;
  }
}

async function user(email, existingUsers) {
  let u = existingUsers.find((x) => x.email === email);
  if (u) {
    u = must(await admin.auth.admin.updateUserById(u.id, { password: DEMO_PASSWORD, app_metadata: { demo: true } })).user;
  } else {
    u = must(await admin.auth.admin.createUser({ email, password: DEMO_PASSWORD, email_confirm: true, app_metadata: { demo: true } })).user;
  }
  const { factors } = must(await admin.auth.admin.mfa.listFactors({ userId: u.id }));
  for (const f of factors) must(await admin.auth.admin.mfa.deleteFactor({ userId: u.id, id: f.id }));
  return u.id;
}

async function profile(userId, companyId, email, role) {
  must(await admin.from("profiles").upsert({ user_id: userId, company_id: companyId, email, role }));
}

function csvRows(text) {
  const [, ...lines] = text.trim().split(/\r?\n/);
  return lines.map((l) => {
    const [section, line, amount] = l.split(",");
    return { section, line, amount: Number(amount) };
  });
}

// Scales the sample bakery figures to make an earlier month.
const scaled = (rows, f) => rows.map((r) => ({ ...r, amount: Math.round(r.amount * f) }));

const copperfield = [
  ["income", "Fitted kitchens", 38500], ["income", "Bespoke furniture", 12200], ["income", "Repairs", 3100],
  ["cost_of_sales", "Timber and sheet materials", 21800], ["cost_of_sales", "Hardware and fittings", 6450], ["cost_of_sales", "Subcontract fitters", 9900],
  ["expenses", "Workshop rent", 5200], ["expenses", "Staff (office)", 6100], ["expenses", "Van leases", 2300],
  ["expenses", "Tool hire and repairs", 1450], ["expenses", "Marketing", 2600], ["expenses", "Insurance", 980],
  ["assets", "Bank account", 9400], ["assets", "Machinery", 48000], ["assets", "Timber stock", 15600], ["assets", "Trade debtors", 18750],
  ["liabilities", "Trade creditors", 14300], ["liabilities", "VAT owed", 4900], ["liabilities", "Overdraft", 7500], ["liabilities", "Machinery loan", 21000],
  ["equity", "Share capital", 1000], ["equity", "Retained earnings", 43050],
  ["debtors", "Hilltop Homes Ltd", 11250], ["debtors", "Mr and Mrs Patel", 4300], ["debtors", "Brookside Lettings", 3200],
  ["creditors", "Northern Timber Merchants", 8900], ["creditors", "FixFast Hardware", 3150], ["creditors", "Ace Van Leasing", 2250],
].map(([section, line, amount]) => ({ section, line, amount }));

const harbour = csvRows(await readFile(new URL("../public/sample-figures.csv", import.meta.url), "utf8"));

const harbourId = await company("Harbour Lane Bakery", 20);
const copperId = await company("Copperfield Joinery", 20);
const users = await listAllUsers();

const ids = {
  hAdmin: await user("admin@harbourlane.example", users),
  hStaff: await user("staff@harbourlane.example", users),
  cAdmin: await user("admin@copperfield.example", users),
  owner: await user("owner@reports-demo.example", users),
};
await profile(ids.hAdmin, harbourId, "admin@harbourlane.example", "admin");
await profile(ids.hStaff, harbourId, "staff@harbourlane.example", "member");
await profile(ids.cAdmin, copperId, "admin@copperfield.example", "admin");
must(await admin.from("platform_admins").upsert({ user_id: ids.owner }));

for (const [companyId, rows] of [[harbourId, harbour], [copperId, copperfield]]) {
  must(await admin.from("figure_loads").delete().eq("company_id", companyId));
  must(await admin.from("figure_loads").insert([
    { company_id: companyId, as_at: "2026-10-31", figures: scaled(rows, 0.94), loaded_by: ids.owner },
    { company_id: companyId, as_at: "2026-11-30", figures: rows, loaded_by: ids.owner },
  ]));
}

// One saved report per company, so the isolation test has something to try to reach.
for (const [companyId, userId, name, rows] of [[harbourId, ids.hAdmin, "Harbour Lane Bakery", harbour], [copperId, ids.cAdmin, "Copperfield Joinery", copperfield]]) {
  must(await admin.from("reports").delete().eq("company_id", companyId).eq("title", "November 2026 board pack"));
  must(await admin.from("reports").insert({
    company_id: companyId, created_by: userId, title: "November 2026 board pack", as_at: "2026-11-30",
    content: { companyName: name, figures: rows, commentary: "" },
  }));
}

console.log("Demo data ready. Accounts use the password", DEMO_PASSWORD);
