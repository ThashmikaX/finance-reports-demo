import crypto from "node:crypto";
import { admin, handler, HttpError, requireUser, send } from "./_lib.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Company admins manage users in their own company only.
export default handler(async (req, res) => {
  const { user, profile } = await requireUser(req);
  if (!profile || profile.role !== "admin") throw new HttpError(403, "Only company admins can manage users");
  const companyId = profile.company_id;

  if (req.method === "GET") {
    const { data, error } = await admin
      .from("profiles")
      .select("user_id, email, role, created_at")
      .eq("company_id", companyId)
      .order("created_at");
    if (error) throw error;
    return send(res, 200, { users: data });
  }

  if (req.method === "POST") {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const role = req.body?.role === "admin" ? "admin" : "member";
    if (!EMAIL_RE.test(email)) throw new HttpError(400, "Enter a valid email address");
    const { count } = await admin
      .from("profiles")
      .select("user_id", { count: "exact", head: true })
      .eq("company_id", companyId);
    if ((count ?? 0) >= 10) throw new HttpError(400, "This demo allows up to 10 users per company");

    // A one-time password the admin passes on. With custom SMTP set up in
    // Supabase, admin.inviteUserByEmail can send an invite link instead.
    const tempPassword = crypto.randomBytes(12).toString("base64url");
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password: tempPassword,
      email_confirm: true,
    });
    if (error) throw new HttpError(400, error.message);

    const { error: pErr } = await admin
      .from("profiles")
      .insert({ user_id: data.user.id, company_id: companyId, email, role });
    if (pErr) {
      await admin.auth.admin.deleteUser(data.user.id);
      throw pErr;
    }
    return send(res, 201, { user_id: data.user.id, email, role, tempPassword });
  }

  if (req.method === "DELETE") {
    const target = String(req.query?.id || "");
    if (target === user.id) throw new HttpError(400, "You can't remove yourself");
    const { data: tp } = await admin.from("profiles").select("company_id").eq("user_id", target).maybeSingle();
    // Same answer for "not found" and "other company", so admins can't probe other companies' users.
    if (!tp || tp.company_id !== companyId) throw new HttpError(404, "User not found");
    const { data: tu } = await admin.auth.admin.getUserById(target);
    if (tu?.user?.app_metadata?.demo) throw new HttpError(403, "The shared demo accounts can't be removed");
    const { error } = await admin.auth.admin.deleteUser(target);
    if (error) throw error;
    return send(res, 200, { removed: target });
  }

  res.setHeader("Allow", "GET, POST, DELETE");
  send(res, 405, { error: "Method not allowed" });
});
