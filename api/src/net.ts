import { Fail, log, type Ctx } from './core.ts'
/** One place for calls to outside services: timeout, JSON, error text and an entry in Integration & API Logs. */
export async function call(service: string, url: string, init: RequestInit & { ctx?: Partial<Ctx> } = {}, parse: 'json' | 'text' = 'json'): Promise<any> {
  const where = (() => { try { const u = new URL(url); return u.host + u.pathname } catch { throw new Fail(`${service}: the address is not valid`) } })()
  let status = 'error', text = ''
  try {
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(30000) }); status = String(r.status); text = await r.text()
    if (!r.ok) throw new Fail(`${service} answered ${r.status}: ${message(text)}`, 502)
    if (parse === 'text') return text
    try { return text ? JSON.parse(text) : {} } catch { throw new Fail(`${service} sent an answer that is not JSON`, 502) }
  } catch (e: any) {
    if (e instanceof Fail) throw e
    text = e?.cause?.code ?? e?.name ?? String(e); throw new Fail(`${service} could not be reached (${text})`, 502)
  } finally { await log('api', service, status, `${init.method ?? 'GET'} ${where}${status[0] === '2' ? '' : ' — ' + message(text)}`, null, init.ctx as any).catch(() => {}) }
}
const message = (t: string) => { try { const j = JSON.parse(t); return String(j.error?.message ?? j.error_description ?? j.message ?? j.error ?? t).slice(0, 300) } catch { return t.replace(/<[^>]+>/g, ' ').slice(0, 200) } }
export const json = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
