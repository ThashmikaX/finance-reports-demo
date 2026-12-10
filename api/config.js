// The browser needs the project URL and publishable key; both are safe to expose
// because RLS decides what each signed-in user can read.
export default function config(req, res) {
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(
    JSON.stringify({
      supabaseUrl: process.env.SUPABASE_URL,
      supabaseKey: process.env.SUPABASE_PUBLISHABLE_KEY,
    }),
  );
}
