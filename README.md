# Sumesh Petroleum ERP & CRM

One system for both companies (Sumesh Petroleum Pvt Ltd and Sumesh Petroleum) covering CRM, tenders, sales, production, purchase, stores, rental, service and AMC, accounts, GST/TDS, payroll, Tally migration, Claude AI and a customer portal: 29 modules, 116 sub-modules, 383 sidebar entries, as in the specification.

## Try it

Needs Node.js 22 or newer, and Chrome or Chromium for PDFs. No database to install: an embedded PostgreSQL is kept in `./data`.

```bash
npm install
```

```bash
npm run demo
```

```bash
npm run dev
```

`npm run demo` is optional and adds invented sample data; it prints the first login. Open http://localhost:5173. To start clean, stop the ERP and delete `./data`.

## Put it on a server

1. Copy `.env.example` to `.env` and fill it. Keep a safe copy of `APP_SECRET`: saved API keys open only with it.
2. Point your domain at the server, open ports 80 and 443, then get a free Let's Encrypt certificate with `sh deploy/ssl.sh erp.example.com you@example.com`. Add `sh deploy/ssl.sh renew` to a weekly cron. (Or put your own `fullchain.pem` and `privkey.pem` in `deploy/certs`.)
3. Start:

```bash
docker compose up -d --build
```

4. Read the first login (only if `ADMIN_PASSWORD` was empty):

```bash
docker compose logs erp
```

5. Add `deploy/backup.sh` to a nightly cron. Set `BACKUP_REMOTE` (an rclone remote) so each backup is also copied off-site.
6. Optional: `docker compose --profile monitor up -d` starts Uptime Kuma on port 3001 of the server itself; let it watch `<PUBLIC_URL>/api/health`. Set `SENTRY_DSN` for error tracking; only the error type and code position are sent, never business data.
7. Optional: the GitHub action *Deploy* updates the server when you press Run. It needs the repository secrets `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_PATH`, `DEPLOY_KEY` and `DEPLOY_HOST_KEY` (the line from `ssh-keyscan`, checked by you).

**Supabase:** put its connection string in `DATABASE_URL`. The ERP creates its own tables from `supabase/migrations`. Row level security is on with no public rules, so the tables cannot be read with the Supabase anon key; only this server reaches them.

Run one ERP container. Jobs are protected against running twice, but login limits are counted per container.

## First steps in the ERP

1. **Company Profile**: GSTIN, PAN and bank details of both companies. They are blank on purpose.
2. **GST Rates, HSN, TDS and TCS masters, salary structures**: have your accountant confirm every rate (see *Check before use*).
3. **Users** and **Roles & Permissions**; switch on two-step login for administrators.
4. **Tally Migration**: check file > import masters > opening balances > bills > stock > vouchers, then compare trial balance, stock and outstanding with Tally before *Go-Live Sign-off*. Use a copy of the company first.

## Outside services

Each works only after its account details are entered in the ERP. Until then the rest works without it.

| Service | Where | What you need |
|---|---|---|
| Claude | API Key Management | API key from the Claude Console |
| Gmail, Calendar | Gmail Connect | Google Cloud OAuth client; redirect `<PUBLIC_URL>/api/oauth/google` |
| Outlook mail and calendar | Outlook / Microsoft 365 | Microsoft Entra app with Mail.ReadWrite, Mail.Send, Calendars.ReadWrite; redirect `<PUBLIC_URL>/api/oauth/ms` |
| WhatsApp | Business Number Setup | Meta WhatsApp Cloud API; webhook `<PUBLIC_URL>/api/hooks/whatsapp` |
| E-invoice, e-way bill | E-Invoice / E-Way Bill Settings | A GSP. Without one: download JSON, upload on the portal, enter the number |
| IndiaMART, TradeIndia | Portal Lead Auto-Capture | CRM keys from their seller panels |
| Tally direct sync | Tally 9 Bridge | Tally with port 9000 reachable from the server (VPN). File import needs nothing |
| n8n, website forms | API Key Management | `POST <PUBLIC_URL>/api/hooks/lead` with header `x-api-key` |

For local development Claude can also use the environment: `ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart`. The server itself reads `ANTHROPIC_API_KEY` or the key saved in the ERP.

AI rules built in: Claude can only read; mail, WhatsApp and documents wait in *Human Approval Before Sending*; the office chatbot has no access to accounts or salary unless an administrator allows it; every question is logged; employees get WhatsApp tasks only after consent is on the register.

## Check before use

These figures are editable masters, filled with what was generally known for FY 2026-27. They are not legal advice:

- TDS and TCS sections, rates and limits; the new form numbers from 1 April 2026; GST rates and the B2C-large limit.
- EPF wage ceiling (₹25,000 from 17 September 2026), ESI limit and Gujarat professional tax slabs.
- GSTR JSON, ECR and bank payment files: test the first file on the portal's own offline tool.

## Differences from the specification

| Specification | Here | Why |
|---|---|---|
| Supabase Auth and Storage | Own login (scrypt, lockout, two-step) and files inside PostgreSQL | Works the same on Supabase and on your own server, and one backup holds everything |
| pg_cron | Scheduler inside the server | No database extension needed |
| shadcn/ui, TanStack Table, React Hook Form | Own small components with the same look; forms are generated from one definition file | 331 screens share one tested form |
| Supabase Realtime | Server-sent "something changed" signal; screens then reload their own figures | Same effect, on any PostgreSQL |
| Row level security rules per role | Database closed to everyone but the server; role and company checks are made in the server | One place for all rights |
| NIC e-way bill API directly | Through the GSP, or JSON upload by hand | One account for both services |
| TDS/TCS forms 26Q, 24Q, 27Q, 27EQ, 16, 16A | Figures as reports and Excel, not the .fvu file | The .fvu file comes only from the government's own utility |

## For developers

- `shared/docs.ts` describes every document: fields, lines, what it creates next, its posting. `shared/catalog.ts` is the sidebar. Add a field there and form, list, Excel, print and API follow.
- `api/src/engine.ts` saves, submits, cancels and maps; `posting.ts` writes ledger and stock; `reports.ts` reports. Money and stock change only on submit.
- Inside `run(user, company, c => …)` use `c.t`, never `db`; the embedded database has one connection and raises an error otherwise.

```bash
npm test
```

```bash
npm run build && npm run e2e
```

`npm test` uses a database in memory. Set `TEST_PG=postgresql://user:pass@host/postgres` to run it on a real server.
