import { handler, requireUser, send } from "./_lib.js";

// Tells the page which screens to show. Each API still checks roles itself.
export default handler(async (req, res) => {
  const { profile, isPlatformAdmin } = await requireUser(req);
  send(res, 200, { role: profile?.role ?? null, isPlatformAdmin });
});
