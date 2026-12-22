-- Sumesh ERP core schema. Runs on Supabase / PostgreSQL 15+ and on the embedded PGlite used for local development.
create table if not exists records (
  id uuid primary key default gen_random_uuid(),
  doctype text not null,
  company_id uuid references records(id),
  no text, date date, fy text,
  title text not null default '',
  party_id uuid, amount numeric(18,2) not null default 0,
  status text not null default 'active' check (status in ('active','draft','pending','submitted','cancelled')),
  data jsonb not null default '{}',
  rev int not null default 1,
  created_by uuid, created_at timestamptz not null default clock_timestamp(),
  updated_by uuid, updated_at timestamptz not null default now()
);
create index if not exists records_type on records (doctype, company_id, date desc);
create index if not exists records_party on records (party_id);
create index if not exists records_title on records (doctype, lower(title));
create unique index if not exists records_no on records (company_id, doctype, no) where no is not null;

create table if not exists links (from_id uuid not null references records(id) on delete cascade, to_id uuid not null references records(id), field text not null, primary key (from_id, to_id, field));
create index if not exists links_to on links (to_id);

create table if not exists gl (
  id bigint generated always as identity primary key,
  company_id uuid not null references records(id), record_id uuid not null references records(id),
  date date not null, ledger_id uuid not null references records(id),
  dr numeric(18,2) not null default 0, cr numeric(18,2) not null default 0,
  bill_ref text, due_date date, cost_centre_id uuid, narration text,
  check (dr >= 0 and cr >= 0)
);
create index if not exists gl_ledger on gl (company_id, ledger_id, date);
create index if not exists gl_record on gl (record_id);

create table if not exists stock (
  id bigint generated always as identity primary key,
  company_id uuid not null references records(id), record_id uuid not null references records(id),
  date date not null, item_id uuid not null references records(id), godown_id uuid not null references records(id),
  batch text, expiry date, qty numeric(18,4) not null, value numeric(18,2) not null
);
create index if not exists stock_item on stock (company_id, item_id, date);
create index if not exists stock_record on stock (record_id);

create table if not exists counters (company_id uuid not null, doctype text not null, fy text not null, next int not null, primary key (company_id, doctype, fy));

create table if not exists roles (name text primary key, perms jsonb not null default '{}', system boolean not null default false);
create table if not exists users (
  id uuid primary key default gen_random_uuid(), email text not null unique, name text not null,
  role text not null references roles(name), companies uuid[] not null default '{}',
  employee_id uuid references records(id), customer_id uuid references records(id),
  password text not null, password_at timestamptz not null default now(), must_change boolean not null default false,
  totp_secret text, totp_on boolean not null default false,
  failed int not null default 0, locked_until timestamptz, active boolean not null default true, created_at timestamptz not null default now()
);
create table if not exists sessions (token_hash text primary key, user_id uuid not null references users(id) on delete cascade, expires_at timestamptz not null, created_at timestamptz not null default now());
create table if not exists login_log (id bigint generated always as identity primary key, at timestamptz not null default now(), email text, user_id uuid, ok boolean not null, reason text, ip text, agent text);

create table if not exists audit (
  id bigint generated always as identity primary key, at timestamptz not null default now(),
  user_id text, tbl text not null, op text not null, row_id text, doctype text, old jsonb, new jsonb
);
create index if not exists audit_row on audit (row_id);
create index if not exists audit_at on audit (at);

create table if not exists settings (company_id uuid not null, key text not null, data jsonb not null default '{}', primary key (company_id, key));
create table if not exists attachments (id uuid primary key default gen_random_uuid(), record_id uuid not null references records(id), name text not null, mime text not null, size int not null, content bytea not null, created_by uuid, created_at timestamptz not null default now());
create index if not exists attachments_record on attachments (record_id);

create table if not exists outbox (
  id uuid primary key default gen_random_uuid(), company_id uuid, channel text not null check (channel in ('Email','WhatsApp')),
  to_addr text not null, to_name text, subject text, body text not null, template text, params jsonb,
  attach_record_id uuid, record_id uuid, source text not null default 'person', task_id uuid,
  status text not null default 'waiting' check (status in ('waiting','approved','sending','sent','failed','rejected')),
  created_by uuid, created_at timestamptz not null default now(), decided_by uuid, decided_at timestamptz, sent_at timestamptz, external_id text, error text
);
create table if not exists inbox (
  id uuid primary key default gen_random_uuid(), channel text not null, external_id text not null, thread_id text,
  from_addr text not null, from_name text, subject text, body text not null default '', at timestamptz not null, replied boolean not null default false,
  party_id uuid, record_id uuid, class text, enquiry boolean, summary text, draft text, draft_id text, unique (channel, external_id)
);
create table if not exists notifications (id uuid primary key default gen_random_uuid(), key text unique, company_id uuid, module int not null default 1, user_id uuid, title text not null, detail text, link text, level text not null default 'info', created_at timestamptz not null default now());
create table if not exists notification_reads (notification_id uuid references notifications(id) on delete cascade, user_id uuid, primary key (notification_id, user_id));
create table if not exists logs (id bigint generated always as identity primary key, at timestamptz not null default now(), kind text not null, service text, status text, summary text, detail jsonb, user_id uuid, company_id uuid);
create index if not exists logs_kind on logs (kind, at desc);
create table if not exists job_runs (name text, slot text, at timestamptz not null default now(), primary key (name, slot));

-- ===== Edit log (MCA rule 3(1)): written by the database itself, cannot be switched off or changed from the application =====
create or replace function audit_row() returns trigger language plpgsql as $$
declare o jsonb; w jsonb; k text;
begin
  if tg_op <> 'INSERT' then o := to_jsonb(old) - 'content' - 'password' - 'totp_secret'; end if;
  if tg_op <> 'DELETE' then w := to_jsonb(new) - 'content' - 'password' - 'totp_secret'; end if;
  if tg_table_name = 'settings' then o := case when o is null then null else jsonb_build_object('key', o->>'key') end; w := case when w is null then null else jsonb_build_object('key', w->>'key') end; end if;
  k := coalesce(w->>'id', o->>'id', w->>'key', o->>'key', w->>'name', o->>'name');
  if tg_op = 'UPDATE' and o = w and tg_table_name <> 'settings' then return new; end if;
  insert into audit (user_id, tbl, op, row_id, doctype, old, new)
  values (nullif(current_setting('app.user', true), ''), tg_table_name, tg_op, k, coalesce(w->>'doctype', o->>'doctype'), o, w);
  return coalesce(new, old);
end $$;
create or replace function audit_locked() returns trigger language plpgsql as $$ begin raise exception 'The edit log cannot be changed'; end $$;
do $$ declare t text; begin
  foreach t in array array['records','roles','users','settings','attachments','outbox'] loop
    execute format('drop trigger if exists audit_%1$s on %1$s', t);
    execute format('create trigger audit_%1$s after insert or update or delete on %1$s for each row execute function audit_row()', t);
  end loop;
end $$;
drop trigger if exists audit_guard on audit;
create trigger audit_guard before update or delete on audit for each row execute function audit_locked();
drop trigger if exists audit_guard_t on audit;
create trigger audit_guard_t before truncate on audit for each statement execute function audit_locked();

-- ===== Row Level Security =====
-- On Supabase every public table is reachable with the anon key unless RLS is on. No policies are created, so the
-- only way to the data is this ERP's API, which connects as the table owner and applies role and company rules.
do $$ declare t text; begin
  foreach t in array array['records','links','gl','stock','counters','roles','users','sessions','login_log','audit','settings','attachments','outbox','inbox','notifications','notification_reads','logs','job_runs'] loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;
