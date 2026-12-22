import { create } from 'zustand'
import type { Row } from '../../shared/calc.ts'
import { moduleOf } from '../../shared/screens.ts'

export interface Me { user: { id: string; name: string; email: string; role: string; perms: Record<string, string>; must_change: boolean; totp_on: boolean; employee_id?: string; admin: boolean } | null; companies: { id: string; name: string; code: string; state: string; type: string; gstin?: string }[]; company: string; today: string; years: { id: string; name: string; start: string; end: string; locked: boolean }[]; features: Record<string, boolean> }
interface State { me?: Me; company?: string; fy?: string; toasts: { id: number; text: string; bad?: boolean }[]; dark: boolean; queued: number; set: (s: Partial<State>) => void }
const pref = (k: string) => { try { return localStorage.getItem('erp.' + k) ?? undefined } catch { return undefined } }
export const remember = (k: string, v: string) => { try { localStorage.setItem('erp.' + k, v) } catch { /* private window */ } }
export const useApp = create<State>(set => ({ company: pref('company'), fy: pref('fy'), toasts: [], dark: pref('theme') === 'dark', queued: 0, set: s => set(s) }))
let seq = 0
export function toast(text: string, bad = false) { const id = ++seq; useApp.setState(s => ({ toasts: [...s.toasts.slice(-3), { id, text, bad }] })); setTimeout(() => useApp.setState(s => ({ toasts: s.toasts.filter(t => t.id !== id) })), bad ? 9000 : 4500) }
export class ApiError extends Error { constructor(message: string, public status: number, public body: Row = {}) { super(message) } }

export async function api<T = any>(path: string, o: { method?: string; body?: unknown; file?: Blob; headers?: Record<string, string> } = {}): Promise<T> {
  const company = useApp.getState().company, headers: Record<string, string> = { ...(company ? { 'x-company': company } : {}), ...o.headers }
  let body: BodyInit | undefined; if (o.file) { headers['content-type'] = 'application/octet-stream'; body = o.file } else if (o.body !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(o.body) }
  const r = await fetch('/api/' + path, { method: o.method ?? (body ? 'POST' : 'GET'), headers, body }), text = await r.text(); let data: any = text; try { data = text ? JSON.parse(text) : null } catch { /* plain text */ }
  if (!r.ok) { if (r.status === 401 && useApp.getState().me?.user && path !== 'auth/login') useApp.setState(s => ({ me: { ...s.me!, user: null } })); throw new ApiError(data?.message || `Request failed (${r.status})`, r.status, typeof data === 'object' && data ? data : {}) }
  return data
}
export const qs = (o: Row) => { const p = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])).toString(); return p ? '?' + p : '' }
/** Address for a plain link (PDF, Excel). The company goes in the query because links cannot carry headers. */
export const href = (path: string, q: Row = {}) => '/api/' + path + qs({ ...q, company: useApp.getState().company })
export async function download(path: string, q: Row = {}) {
  const r = await fetch(href(path, q)); if (!r.ok) throw new ApiError((await r.json().catch(() => null))?.message ?? 'Download failed', r.status)
  const name = decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(r.headers.get('content-disposition') ?? '')?.[1] ?? 'file'), u = URL.createObjectURL(await r.blob()), a = document.createElement('a'); a.href = u; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 10000)
}
export async function loadMe() {
  const me = await api<Me>('me').catch(async e => { if (e instanceof ApiError && e.status === 403) { useApp.setState({ company: undefined }); return api<Me>('me') } throw e })
  const s = useApp.getState(), fy = me.years.find(y => y.name === s.fy)?.name ?? me.years.find(y => y.start <= me.today && y.end >= me.today)?.name ?? me.years[0]?.name; useApp.setState({ me, company: me.company, fy }); return me
}
const ORDER = { none: 0, view: 1, edit: 2, full: 3 } as Record<string, number>
export const can = (key: string | number, level: 'view' | 'edit' | 'full' = 'view') => { const u = useApp.getState().me?.user; return !!u && (u.admin || ORDER[u.perms[typeof key === 'number' ? key : moduleOf(key)] ?? 'none'] >= ORDER[level]) }
export const curState = () => { const s = useApp.getState(); return s.me?.companies.find(c => c.id === s.company)?.state }
export const curYear = () => { const s = useApp.getState(); return s.me?.years.find(y => y.name === s.fy) }
export const run = async (fn: () => Promise<unknown>, ok?: string) => { try { const r = await fn(); if (ok) toast(ok); return r ?? true } catch (e: any) { toast(e.message, true); return undefined } }

// ---- forms filled without network ----
const idb = () => new Promise<IDBDatabase>((ok, bad) => { const r = indexedDB.open('sumesh-erp', 1); r.onupgradeneeded = () => r.result.createObjectStore('queue', { keyPath: 'key' }); r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error) })
const store = async <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>) => { const db = await idb(); return new Promise<T>((ok, bad) => { const r = fn(db.transaction('queue', mode).objectStore('queue')); r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error) }) }
export interface Queued { key: string; user: string; company?: string; type: string; body: Row; at: string; error?: string }
export const queued = async () => (await store<Queued[]>('readonly', s => s.getAll())).filter(q => q.user === useApp.getState().me?.user?.id)
export const dropQueued = async (key: string) => { await store('readwrite', s => s.delete(key)); await countQueue() }
export const countQueue = async () => useApp.setState({ queued: (await queued().catch(() => [])).length })
/** Saves a new record. Returns null when there is no network and the form is kept on this device. */
export async function saveNew(type: string, body: Row, key: string) {
  try { return await api('docs/' + type, { body, headers: { 'x-request-key': key } }) } catch (e) {
    if (e instanceof ApiError) throw e
    await store('readwrite', s => s.put({ key, user: useApp.getState().me!.user!.id, company: useApp.getState().company, type, body, at: new Date().toISOString() } satisfies Queued)); await countQueue(); return null
  }
}
let sending = false
export async function sendQueue() {
  if (sending || !navigator.onLine || !useApp.getState().me?.user) return; sending = true; let n = 0
  try { for (const q of await queued()) try { await api('docs/' + q.type, { body: q.body, headers: { 'x-request-key': q.key, ...(q.company ? { 'x-company': q.company } : {}) } }); await dropQueued(q.key); n++ } catch (e) { if (!(e instanceof ApiError)) break; if (e.body.duplicate) { await dropQueued(q.key); continue } if (e.status === 401) break; await store('readwrite', s => s.put({ ...q, error: (e as Error).message })) } } finally { sending = false; await countQueue(); if (n) toast(`${n} saved form${n > 1 ? 's' : ''} sent to the server`) }
}
