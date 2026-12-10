-- Multi-company finance reports demo.
-- Company separation is enforced here with Row Level Security, so a bug in the
-- browser code can't expose another company's rows. Writes that need more
-- trust (adding users, loading figures, AI usage) go through /api functions
-- that use the secret key and check the caller first.

create extension if not exists pgcrypto;

create table if not exists companies (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  ai_monthly_limit int not null default 20 check (ai_monthly_limit >= 0),
  created_at timestamptz not null default now()
);

create table if not exists profiles (
  user_id uuid primary key references auth.users on delete cascade,
  company_id uuid not null references companies on delete cascade,
  email text not null,
  role text not null default 'member' check (role in ('admin', 'member')),
  created_at timestamptz not null default now()
);

-- People who load figures for every client (the accountant running the service).
-- No policies: only the server can read it.
create table if not exists platform_admins (
  user_id uuid primary key references auth.users on delete cascade
);

-- security definer so policies on profiles can call it without recursing into RLS.
create or replace function my_company_id() returns uuid
language sql stable security definer set search_path = public as $$
  select company_id from profiles where user_id = auth.uid()
$$;

create table if not exists figure_loads (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies on delete cascade,
  as_at date not null,
  figures jsonb not null,
  loaded_by uuid references auth.users on delete set null,
  loaded_at timestamptz not null default now()
);
create index if not exists figure_loads_company_asat on figure_loads (company_id, as_at desc);

create table if not exists reports (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default my_company_id() references companies on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  as_at date not null,
  content jsonb not null,
  created_by uuid not null default auth.uid() references auth.users on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists reports_company on reports (company_id, created_at desc);

create table if not exists ai_usage (
  company_id uuid not null references companies on delete cascade,
  month text not null,
  calls int not null default 0,
  primary key (company_id, month)
);

alter table companies       enable row level security;
alter table profiles        enable row level security;
alter table platform_admins enable row level security;
alter table figure_loads    enable row level security;
alter table reports         enable row level security;
alter table ai_usage        enable row level security;

drop policy if exists "own company" on companies;
create policy "own company" on companies for select to authenticated
  using (id = my_company_id());

drop policy if exists "same company profiles" on profiles;
create policy "same company profiles" on profiles for select to authenticated
  using (company_id = my_company_id());

drop policy if exists "own company figures" on figure_loads;
create policy "own company figures" on figure_loads for select to authenticated
  using (company_id = my_company_id());

drop policy if exists "own company reports read" on reports;
create policy "own company reports read" on reports for select to authenticated
  using (company_id = my_company_id());

drop policy if exists "own company reports insert" on reports;
create policy "own company reports insert" on reports for insert to authenticated
  with check (company_id = my_company_id() and created_by = auth.uid());

drop policy if exists "own company reports delete" on reports;
create policy "own company reports delete" on reports for delete to authenticated
  using (company_id = my_company_id());

drop policy if exists "own company usage" on ai_usage;
create policy "own company usage" on ai_usage for select to authenticated
  using (company_id = my_company_id());

-- Once a user has turned on 2-step login, a session that skipped the code (aal1)
-- can't read financial data. security definer because signed-in users can't
-- read auth.mfa_factors themselves.
create or replace function mfa_satisfied() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(auth.jwt()->>'aal', '') = 'aal2'
      or not exists (select 1 from auth.mfa_factors f
                     where f.user_id = auth.uid() and f.status = 'verified')
$$;

drop policy if exists "require mfa when enrolled" on figure_loads;
create policy "require mfa when enrolled" on figure_loads as restrictive for all to authenticated
  using (mfa_satisfied());

drop policy if exists "require mfa when enrolled" on reports;
create policy "require mfa when enrolled" on reports as restrictive for all to authenticated
  using (mfa_satisfied());

-- Counts one AI call against the company's monthly limit in a single statement,
-- so two requests at once can't both slip past the limit.
create or replace function try_consume_ai_call(p_company uuid, p_month text)
returns int language plpgsql security definer set search_path = public as $$
declare
  lim int;
  used int;
begin
  select ai_monthly_limit into lim from companies where id = p_company;
  if lim is null or lim <= 0 then
    return null;
  end if;
  insert into ai_usage (company_id, month, calls) values (p_company, p_month, 1)
  on conflict (company_id, month) do update set calls = ai_usage.calls + 1
    where ai_usage.calls < lim
  returning calls into used;
  return used;  -- null means the limit is reached
end $$;

create or replace function refund_ai_call(p_company uuid, p_month text)
returns void language sql security definer set search_path = public as $$
  update ai_usage set calls = greatest(calls - 1, 0) where company_id = p_company and month = p_month
$$;

revoke execute on function try_consume_ai_call(uuid, text) from public, anon, authenticated;
revoke execute on function refund_ai_call(uuid, text) from public, anon, authenticated;

-- Table privileges, granted explicitly (least privilege). Signed-out visitors
-- (anon) get nothing; signed-in users can read their own company's data (RLS
-- above narrows the rows) and manage their own company's saved reports.
revoke all on all tables in schema public from anon, authenticated;
grant usage on schema public to anon, authenticated, service_role;
grant select on companies, profiles, figure_loads, ai_usage to authenticated;
grant select, insert, delete on reports to authenticated;
grant all on all tables in schema public to service_role;
grant execute on function my_company_id() to authenticated, service_role;
grant execute on function mfa_satisfied() to authenticated, service_role;
grant execute on function try_consume_ai_call(uuid, text) to service_role;
grant execute on function refund_ai_call(uuid, text) to service_role;
