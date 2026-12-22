import { readdirSync, readFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { AsyncLocalStorage } from 'node:async_hooks'
export interface Q { q<T = any>(sql: string, params?: unknown[]): Promise<T[]>; one<T = any>(sql: string, params?: unknown[]): Promise<T | undefined> }
export interface Db extends Q { tx<T>(userId: string | null, fn: (t: Q) => Promise<T>): Promise<T>; close(): Promise<void>; kind: string }
const wrap = (run: (s: string, p?: unknown[]) => Promise<any[]>): Q => ({ q: (s, p) => run(s, p), one: async (s, p) => (await run(s, p))[0] })
const setUser = "select set_config('app.user', $1, true)"
export let db: Db
/** The embedded database has one connection: asking it for more while a transaction is open would wait for ever, so that is an error. */
const inside = new AsyncLocalStorage<{ open: boolean }>()
const free = () => { if (inside.getStore()?.open) throw new Error('The database was used outside its open transaction') }

/** DATABASE_URL set -> PostgreSQL / Supabase. Otherwise an embedded PostgreSQL stored in ./data (or memory for tests). */
export async function openDb(opts: { memory?: boolean } = {}): Promise<Db> {
  const url = opts.memory ? undefined : process.env.DATABASE_URL
  if (url) {
    const pg = (await import('pg')).default
    const local = /@(localhost|127\.0\.0\.1|db)[:/]/.test(url)
    const pool = new pg.Pool({ connectionString: url, max: 10, ssl: local || process.env.PGSSL === 'off' ? undefined : { rejectUnauthorized: process.env.PGSSL !== 'no-verify', ca: process.env.PGSSL_CA ? readFileSync(process.env.PGSSL_CA, 'utf8') : undefined } })
    const base = wrap(async (s, p) => (await pool.query(s, p as any[])).rows)
    db = { ...base, kind: 'PostgreSQL', close: () => pool.end(), async tx(u, fn) {
      const c = await pool.connect()
      try { await c.query('begin'); await c.query(setUser, [u ?? '']); const r = await fn(wrap(async (s, p) => (await c.query(s, p as any[])).rows)); await c.query('commit'); return r }
      catch (e) { await c.query('rollback').catch(() => {}); throw e } finally { c.release() }
    } }
  } else {
    const { PGlite } = await import('@electric-sql/pglite')
    if (!opts.memory) mkdirSync('data', { recursive: true })
    const lite = opts.memory ? new PGlite() : new PGlite(process.env.PGLITE_DIR ?? 'data/pg')
    const base = wrap(async (s, p) => { free(); return (await lite.query(s, p as any[])).rows as any[] })
    db = { ...base, kind: 'Embedded PostgreSQL', close: () => lite.close(), async tx(u, fn) { free(); return lite.transaction(t => { const s = { open: true }; return inside.run(s, async () => { try { await t.query(setUser, [u ?? '']); return await fn(wrap(async (q, p) => (await t.query(q, p as any[])).rows as any[])) } finally { s.open = false } }) }) as Promise<any> } }
    await migrate(s => lite.exec(s)); return db
  }
  await migrate(s => db.q(s)); return db
}
async function migrate(exec: (s: string) => Promise<unknown>) {
  await exec('create table if not exists schema_migrations (name text primary key, at timestamptz default now()); alter table schema_migrations enable row level security')
  const dir = join(import.meta.dirname, '../../supabase/migrations')
  for (const f of readdirSync(dir).filter(x => x.endsWith('.sql')).sort()) {
    if (await db.one('select 1 from schema_migrations where name=$1', [f])) continue
    await exec('begin;' + readFileSync(join(dir, f), 'utf8') + `;insert into schema_migrations(name) values ('${f}');commit;`)
  }
}
