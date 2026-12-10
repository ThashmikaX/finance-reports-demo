# Monthly Reports Portal (demo)

A small multi-company finance reporting portal, built to show how a single-file
HTML/JavaScript report app can become a hosted product for several client
companies, with each company's data kept separate.

**Live demo:** https://finance-reports-demo.vercel.app

| Account | Password | What it shows |
|---|---|---|
| `admin@harbourlane.example` | `DemoPass!2026` | Harbour Lane Bakery, company admin (can manage users) |
| `staff@harbourlane.example` | `DemoPass!2026` | Harbour Lane Bakery, member |
| `admin@copperfield.example` | `DemoPass!2026` | Copperfield Joinery, a second company that can't see Harbour Lane's data |
| `owner@reports-demo.example` | `DemoPass!2026` | The accountant, who loads each client's monthly figures |

All companies and figures are made up.

## Features

- Email and password login, password reset, and optional 2-step login (authenticator app codes)
- Each user sees only their own company's data, enforced in the database
- Company admins add and remove users from a simple Users screen
- Reports saved on the server, so they appear on any computer
- AI commentary written by Claude on the server, with a monthly limit per company
- An upload screen where the accountant loads each client's monthly figures from a CSV file
- A "Figures as at [date]" label on every report, taken from the latest data load
- P&L, balance sheet, debtors and creditors, a chart, and print or save as PDF

## How client data is kept secure and separate

1. **Separation is enforced by the database, not the browser.** Every table has
   PostgreSQL Row Level Security turned on. Policies only return rows whose
   `company_id` matches the signed-in user's company. Even if the browser code
   had a bug, or someone edited requests by hand, the database would not return
   another company's rows. See `supabase/schema.sql`.
2. **Riskier actions run only on the server.** Adding or removing users, loading
   figures and counting AI usage are done by `/api` functions. Each one checks who
   is calling and what role they have before doing anything. Ordinary users have
   no write access to those tables at all.
3. **2-step login is enforced by the database too.** Once a user turns it on, a
   session that signed in with only a password can't read figures or reports
   until the code is entered.
4. **Secrets never reach the browser.** The Anthropic API key and the Supabase
   secret key exist only as server environment variables. The browser only gets
   the publishable key, which can't bypass Row Level Security.
5. **AI usage has limits.** Each call is counted against the company's monthly
   limit in a single database statement, so two requests arriving together can't
   both get past it. Failed calls are refunded.
6. **Browser hardening.** A strict Content Security Policy, HTTPS only (HSTS), and
   report text built with `textContent`, so names in uploaded files can't inject
   HTML or scripts.

### Tested, not assumed

`npm run test:isolation` signs in as one company against the real database and
tries to read, insert into, delete from and move into the other company. It also
checks that a password-only session can't read figures once 2-step login is on.

```
PASS  companies: only own company's rows are visible
PASS  figure_loads: only own company's rows are visible
PASS  can't save a report into the other company  (new row violates row-level security policy)
PASS  can't delete the other company's report
PASS  users can't move themselves to another company
PASS  with 2-step login on, password alone shows no figures  (0 rows)
PASS  after entering the code, figures are visible
...
All checks passed
```

`npm run test:api` (with the app running at `APP_URL`) checks the server functions
over HTTP: signed-out and forged-token requests are refused, members can't manage
users, admins can't touch another company's users, and only the platform admin
can load figures.

## Stack

- Front end: plain HTML, CSS and JavaScript (no build step), Chart.js
- Logins and database: Supabase (Auth + PostgreSQL with Row Level Security)
- Server functions and hosting: Vercel
- AI commentary: Claude through the Anthropic API (`@anthropic-ai/sdk`)

## Run it yourself

1. Create a Supabase project. Copy `.env.example` to `.env` and fill in the values.
2. `npm install`
3. `npm run db:apply` creates the tables and security policies.
4. `npm run seed` adds the demo companies, accounts and figures. Re-run it to reset the demo.
5. `npm run test:isolation` runs the database security checks; `APP_URL=http://localhost:3000 npm run test:api` checks the server functions.
6. `vercel dev` runs it locally, or `vercel deploy` hosts it. Set the same variables in the Vercel project.

For production you'd also set up a custom email sender (SMTP) in Supabase, so
password resets and invites go to any address. The built-in sender only reaches
the project's own team.
