import { admin, handler, HttpError, requireUser, send } from "./_lib.js";

export const SECTIONS = [
  "income",
  "cost_of_sales",
  "expenses",
  "assets",
  "liabilities",
  "equity",
  "debtors",
  "creditors",
];
const MAX_ROWS = 500;

// Loading figures is for platform admins (the accountant), across all clients.
export default handler(async (req, res) => {
  const { user, isPlatformAdmin } = await requireUser(req);
  if (!isPlatformAdmin) throw new HttpError(403, "Only the platform admin can load figures");

  if (req.method === "GET") {
    const { data, error } = await admin.from("companies").select("id, name").order("name");
    if (error) throw error;
    const { data: latest } = await admin
      .from("figure_loads")
      .select("company_id, as_at, loaded_at")
      .order("as_at", { ascending: false });
    const lastByCompany = {};
    for (const l of latest || []) lastByCompany[l.company_id] ??= l;
    return send(res, 200, {
      companies: data.map((c) => ({ ...c, latest: lastByCompany[c.id] || null })),
    });
  }

  if (req.method === "POST") {
    const { company_id, as_at, rows } = req.body || {};
    const { data: company } = await admin.from("companies").select("id").eq("id", String(company_id)).maybeSingle();
    if (!company) throw new HttpError(400, "Choose a company");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(as_at)) || Number.isNaN(Date.parse(as_at)))
      throw new HttpError(400, "Enter the 'figures as at' date as YYYY-MM-DD");
    if (!Array.isArray(rows) || rows.length === 0) throw new HttpError(400, "The file has no rows");
    if (rows.length > MAX_ROWS) throw new HttpError(400, `The file has more than ${MAX_ROWS} rows`);

    const figures = [];
    rows.forEach((r, i) => {
      const n = i + 2; // row 1 is the header in the CSV
      const section = String(r.section || "").trim().toLowerCase();
      const line = String(r.line || "").trim();
      const amount = Number(r.amount);
      if (!SECTIONS.includes(section)) throw new HttpError(400, `Row ${n}: unknown section "${r.section}"`);
      if (!line || line.length > 120) throw new HttpError(400, `Row ${n}: line name is missing or too long`);
      if (!Number.isFinite(amount)) throw new HttpError(400, `Row ${n}: amount "${r.amount}" is not a number`);
      figures.push({ section, line, amount: Math.round(amount * 100) / 100 });
    });

    const { data, error } = await admin
      .from("figure_loads")
      .insert({ company_id: company.id, as_at, figures, loaded_by: user.id })
      .select("id, as_at, loaded_at")
      .single();
    if (error) throw error;
    return send(res, 201, { load: data, rows: figures.length });
  }

  res.setHeader("Allow", "GET, POST");
  send(res, 405, { error: "Method not allowed" });
});
