import { randomBytes } from 'node:crypto'
import type { Row } from '../../shared/calc.ts'
process.env.APP_SECRET = 'only-for-tests-only-for-tests'; process.env.ADMIN_EMAIL = 'admin@erp.local'; process.env.ADMIN_PASSWORD = 'Admin-pass-123'; process.env.DATABASE_URL = ''; process.env.RATE_FACTOR = '100'; process.env.ANTHROPIC_API_KEY = ''
export const PW = 'Admin-pass-123'
/** A complete server with its own empty database in memory, plus the engine for direct calls. */
export async function start(withDemo = true) {
  const { boot } = await import('../../api/src/main.ts'), D = await import('../../api/src/db.ts'), { demo } = await import('../../api/src/demo.ts'), comms = await import('../../api/src/comms.ts'), core = await import('../../api/src/core.ts'), E = await import('../../api/src/engine.ts'), L = await import('../../api/src/loaders.ts'), { DOCS } = await import('../../shared/docs.ts'), { hash } = await import('../../api/src/auth.ts')
  // TEST_PG=postgresql://user:pass@localhost/postgres runs the same tests on a real server, one new database per file.
  if (process.env.TEST_PG) { const pg = (await import('pg')).default, name = 'erp_test_' + randomBytes(5).toString('hex'), a = new pg.Client({ connectionString: process.env.TEST_PG }); await a.connect(); await a.query('create database ' + name); await a.end(); const u = new URL(process.env.TEST_PG); u.pathname = '/' + name; process.env.DATABASE_URL = u.href }
  const s = await boot({ memory: !process.env.TEST_PG, port: 0, jobs: false, quiet: true }), db = D.db; await db.q('update users set must_change=false')
  const cos = await db.q("select id,title from records where doctype='company_profile' order by created_at"), co = cos[0].id as string, x = (withDemo ? await demo(co) : {}) as Awaited<ReturnType<typeof demo>>
  const C = <T>(fn: (c: any) => Promise<T>, company = co) => comms.run(core.systemUser, company, fn)
  const make = (t: string, d: Row, company = co) => C(async c => { const r = await E.save(c, t, null, d); return DOCS[t].kind === 'doc' ? (await E.submit(c, r.id)).rec : r }, company)
  const next = (src: Row, to: string, p: Row = {}) => C(async c => { const { _labels, ...d } = await E.mapTo(c, await E.get(c, src.id), to); void _labels; const r = await E.save(c, to, null, { date: src.date, ...d, ...p }); return DOCS[to].kind === 'doc' ? (await E.submit(c, r.id)).rec : r })
  const load = (k: string, t: string, d: Row) => C(async c => { const { _message, _labels, ...o } = await L.runLoader(c, k, t, d); void _message; void _labels; return { ...d, ...o } as Row })
  const gl = async (id: string) => (await db.q("select r.title l, r.doctype t, r.data->>'code' code, g.dr::float8 dr, g.cr::float8 cr, g.bill_ref, g.date::text date from gl g join records r on r.id=g.ledger_id where record_id=$1", [id])) as Row[]
  const led = async (code: string) => (await db.one("select id from records where doctype='ledgers' and data->>'code'=$1", [code]))!.id as string, one = async (t: string, title: string) => (await db.one('select id from records where doctype=$1 and title=$2', [t, title]))!.id as string
  const client = async (email?: string, company = co) => {
    let cookie = ''
    const f = async (m: string, p: string, b?: any, h: Row = {}) => { const raw = Buffer.isBuffer(b), r = await fetch(`http://127.0.0.1:${s.port}/api/${p}`, { method: m, headers: { cookie, 'x-company': company, ...(b !== undefined ? { 'content-type': raw ? 'application/octet-stream' : 'application/json' } : {}), ...h }, body: b === undefined ? undefined : raw ? new Uint8Array(b) : JSON.stringify(b) }), c = r.headers.get('set-cookie'); if (c) cookie = c.split(';')[0]; const buf = Buffer.from(await r.arrayBuffer()), t = r.headers.get('content-type') ?? ''; return { s: r.status, h: r.headers, b: (t.includes('json') && !r.headers.get('content-disposition') ? JSON.parse(buf.toString() || 'null') : buf) as any } }
    if (email) { const r = await f('POST', 'auth/login', { email, password: PW }); if (r.s >= 300) throw new Error('login failed: ' + JSON.stringify(r.b)) }
    return Object.assign(f, { raw: (p: string) => fetch(`http://127.0.0.1:${s.port}/api/${p}`, { headers: { cookie } }) })
  }
  const user = async (email: string, role: string, o: { emp?: string; cust?: string; companies?: string[] } = {}) => { await db.q('insert into users(email,name,role,companies,password,employee_id,customer_id,must_change) values ($1,$2,$3,$4::uuid[],$5,$6,$7,false)', [email, role + ' user', role, o.companies ?? [co], await hash(PW), o.emp ?? null, o.cust ?? null]); return client(email, (o.companies ?? [co])[0]) }
  return { s, db, co, cos, x, C, make, next, load, gl, led, one, client, user, E, core, DOCS, close: () => s.close() }
}
export type Kit = Awaited<ReturnType<typeof start>>
export const sum = (r: Row[], k: string) => Math.round(r.reduce((a, x) => a + Number(x[k] ?? 0), 0) * 100) / 100
