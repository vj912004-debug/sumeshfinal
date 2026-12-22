import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { HttpException } from '@nestjs/common'
import { db, type Q } from './db.ts'
import { SETTINGS, SETTINGS_DEFAULTS, moduleOf } from '../../shared/screens.ts'
import { FEATURES } from '../../shared/constants.ts'

export const NIL = '00000000-0000-0000-0000-000000000000'
export interface User { id: string; email: string; name: string; role: string; companies: string[]; employee_id: string | null; customer_id: string | null; perms: Record<string, Level> }
export type Level = 'none' | 'view' | 'edit' | 'full'
/** Everything a request needs to know: who, which company, inside which transaction. */
export interface Ctx { user: User; company: string; t: Q }
export class Fail extends HttpException { constructor(message: string, status = 400, extra: object = {}) { super({ message, ...extra }, status) } }

const RANK = { none: 0, view: 1, edit: 2, full: 3 }
export const isAdmin = (u: User) => u.role === 'Admin'
export const can = (u: User, key: string | number, level: Level) => isAdmin(u) || RANK[u.perms[String(typeof key === 'number' ? key : moduleOf(key))] ?? 'none'] >= RANK[level]
export function need(u: User, key: string | number, level: Level) { if (!can(u, key, level)) throw new Fail(`Your role (${u.role}) does not allow this`, 403) }
export function needAdmin(u: User) { if (!isAdmin(u)) throw new Fail('Only an administrator can do this', 403) }
export const systemUser: User = { id: '', email: 'system', name: 'System', role: 'Admin', companies: [], employee_id: null, customer_id: null, perms: {} }

// ---- India time: every business date is an IST date, whatever the server clock is set to ----
export const today = () => new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10)
export const nowIst = () => new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 16)
export const addDays = (d: string, k: number) => new Date(Date.parse(d + 'T00:00:00Z') + k * 864e5).toISOString().slice(0, 10)
export function addMonths(d: string, k: number) { const [y, m, day] = d.split('-').map(Number); const last = new Date(Date.UTC(y, m - 1 + k + 1, 0)); return new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), Math.min(day, last.getUTCDate()))).toISOString().slice(0, 10) }
export const monthEnd = (m: string) => { const [y, k] = m.split('-').map(Number); return new Date(Date.UTC(y, k, 0)).toISOString().slice(0, 10) }
export const fyOf = (d: string) => { const y = +d.slice(0, 4), s = +d.slice(5, 7) >= 4 ? y : y - 1; return `${s}-${String((s + 1) % 100).padStart(2, '0')}` }
export const fyStart = (fy: string) => fy.slice(0, 4) + '-04-01'
export const fyEnd = (fy: string) => +fy.slice(0, 4) + 1 + '-03-31'

// ---- secrets ----
const key = () => { const s = process.env.APP_SECRET; if (!s || s.length < 16) throw new Fail('APP_SECRET is not set on the server', 500); return createHash('sha256').update(s).digest() }
export function seal(text: string) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key(), iv); const b = Buffer.concat([c.update(text, 'utf8'), c.final()]); return 'enc:' + Buffer.concat([iv, c.getAuthTag(), b]).toString('base64') }
export function unseal(v: string) { if (!v?.startsWith('enc:')) return v ?? ''; const b = Buffer.from(v.slice(4), 'base64'), d = createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8') }

/** Settings for one screen, with defaults applied and secrets decrypted. Server use only. */
export async function setting(t: Q, company: string, k: string): Promise<Record<string, any>> {
  const row = await t.one('select data from settings where company_id=$1 and key=$2', [scopeOf(k, company), k])
  const out: Record<string, any> = { ...SETTINGS_DEFAULTS[k], ...row?.data }
  for (const f of SETTINGS[k]?.fields ?? []) if (f.type === 'secret' && out[f.key]) out[f.key] = unseal(out[f.key])
  if (out._token) out._token = unseal(out._token)
  return out
}
/** GST credentials and features differ per entity; everything else is set once for both. */
export const scopeOf = (k: string, company: string) => k === 'e_invoice_e_way_bill_settings' || SETTINGS[k]?.feature ? company : NIL
export async function saveSetting(t: Q, company: string, k: string, patch: Record<string, any>) {
  const def = SETTINGS[k]; const id = scopeOf(k, company)
  const old = (await t.one('select data from settings where company_id=$1 and key=$2', [id, k]))?.data ?? {}
  const next = { ...old }
  for (const [f, v] of Object.entries(patch)) {
    const field = def?.fields.find(x => x.key === f)
    if (f.startsWith('_') ? f !== '_token' && f !== '_state' : !field) continue
    if (field?.type === 'secret' || f === '_token') { if (v === '__clear__' || v === null) delete next[f]; else if (v) next[f] = seal(String(v)) } else next[f] = v
  }
  await t.q('insert into settings(company_id,key,data) values ($1,$2,$3::jsonb) on conflict (company_id,key) do update set data=excluded.data', [id, k, JSON.stringify(next)])
}
export async function features(t: Q, company: string) {
  const out: Record<string, boolean> = {}
  const rows = await t.q('select key,data from settings where company_id=$1 and key = any($2::text[])', [company, Object.values(FEATURES)])
  for (const [f, k] of Object.entries(FEATURES)) out[f] = !!({ ...SETTINGS_DEFAULTS[k], ...rows.find(r => r.key === k)?.data } as any).enabled
  return out
}
export async function log(kind: string, service: string, status: string, summary: string, detail: unknown = null, ctx?: { user?: User; company?: string }) {
  await db.q('insert into logs(kind,service,status,summary,detail,user_id,company_id) values ($1,$2,$3,$4,$5::jsonb,$6,$7)', [kind, service, status, summary.slice(0, 2000), JSON.stringify(detail), ctx?.user?.id || null, ctx?.company ?? null])
}
