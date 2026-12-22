import { n } from '../../shared/calc.ts'
import { db } from './db.ts'
import { NIL, log, nowIst, setting, systemUser, today } from './core.ts'
import { events } from './hooks.ts'
import { mapTo, get, save } from './engine.ts'
import { changed } from './live.ts'
import { report } from './errors.ts'
import { notify } from './tools.ts'
import { digest, summary } from './ai.ts'
import { mailBoxes, prepareReminders, pullLeads, queueTask, run, syncCalendar, syncMail, webhook } from './comms.ts'

/** The primary key on job_runs lets only one server process take each slot. */
async function once(name: string, slot: string, fn: () => Promise<unknown>) {
  if (!(await db.q('insert into job_runs(name,slot) values ($1,$2) on conflict do nothing returning name', [name, slot])).length) return
  try { await fn(); changed() } catch (e: any) { report(e); await log('api', 'Schedule: ' + name, 'error', e?.message ?? String(e)).catch(() => {}) }
}
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
export async function taskReminders(company: string) {
  const s = await setting(db, NIL, 'auto_reminder_for_pending_tasks'), rows = await db.q("select id,no,data from records where doctype='meeting_task' and company_id=$1 and coalesce(data->>'status','Open') not in ('Done','Cancelled') and data->>'due'<$2 and coalesce((data->>'_reminders')::int,0)<$3 and coalesce(data->>'_reminded','')<$2", [company, today(), n(s.max) || 5]); let k = 0
  for (const r of rows) { const msg = await run(systemUser, company, async c => { const m = await queueTask(c, r.id, 'Task Reminder'); await c.t.q("update records set data=data||jsonb_build_object('_reminded',$2::text,'_reminders',coalesce((data->>'_reminders')::int,0)+1) where id=$1", [r.id, today()]); return m }).catch(e => String(e.message)); await log('task_reminder', 'WhatsApp', 'ok', `${r.no} ${r.data.subject}: ${msg}`, null, { company }); k++ } return k
}
/** Draft rental invoices for periods that have ended. A person checks and submits them. */
export async function rentalDrafts(company: string) {
  let k = 0; for (const a of await db.q("select id from records where doctype='rental_agreement' and status='submitted' and company_id=$1 and data->>'status'='On Rent' and not exists (select 1 from records i where i.doctype='rental_invoice' and i.status in ('draft','pending') and i.data->>'agreement_id'=records.id::text)", [company])) try { await run(systemUser, company, async c => { const { _labels, ...d } = await mapTo(c, await get(c, a.id), 'rental_invoice'); if (d.period_to >= today()) return; await save(c, 'rental_invoice', null, d); k++ }) } catch { /* fully billed */ } return k
}
export async function tick() {
  const now = nowIst(), day = now.slice(0, 10), hm = now.slice(11), min = +hm.slice(0, 2) * 60 + +hm.slice(3), comps = (await db.q("select id from records where doctype='company_profile' and status='active' order by created_at")).map(r => r.id as string); if (!comps.length) return
  const after = (at: string | undefined, d = '09:00') => hm >= (at || d) && min - (+(at || d).slice(0, 2) * 60 + +(at || d).slice(3)) < 180
  while (events.length) { const e = events.shift()!; const r = await db.one('select id,doctype,no,date::text date,title,amount::float8 amount,status,data from records where id=$1', [e.rec.id]); if (r) await webhook(e.event, r) }
  const D = await setting(db, NIL, 'pending_mail_digest'); if (D.enabled && after(D.at)) await once('mail digest', day, () => digest(comps[0]))
  const S = await setting(db, NIL, 'scheduled_ai_summaries'); if (S.enabled && after(S.at) && (S.day === 'Every Day' || S.day === DAYS[new Date(day).getUTCDay()])) await once('ai summary', day, () => summary(comps[0]))
  const T = await setting(db, NIL, 'auto_reminder_for_pending_tasks'); if (T.enabled && after(T.at, '10:00')) for (const c of comps) await once('task reminders ' + c, day, () => taskReminders(c))
  if (after('07:00')) for (const c of comps) { await once('notifications ' + c, day, () => run(systemUser, c, notify)); await once('rental drafts ' + c, day, () => rentalDrafts(c)); await once('reminders ' + c, day, () => prepareReminders(c)) }
  const P = await setting(db, NIL, 'portal_lead_auto_capture'); if (P.indiamart_on || P.tradeindia_on) { const ev = Math.max(5, n(P.every_minutes) || 15); await once('portal leads', `${day} ${Math.floor(min / ev)}/${ev}`, () => pullLeads(comps[0])) }
  const box = await mailBoxes(); if (box.google || box.ms) await once('mail sync', `${day} ${Math.floor(min / 15)}`, syncMail)
  if ((await setting(db, NIL, 'google_calendar_sync')).enabled) await once('calendar', `${day} ${Math.floor(min / 30)}`, async () => { for (const c of comps) await syncCalendar(c) })
  if (hm.startsWith('02:')) await once('cleanup', day, async () => { await db.q("delete from job_runs where at<now()-interval '40 days'"); await db.q('delete from sessions where expires_at<now()'); await db.q("delete from logs where kind='api' and at<now()-interval '180 days'") })
}
let busy = false
export function start() { const t = setInterval(async () => { if (busy) return; busy = true; try { await tick() } catch (e) { console.error('Schedule failed:', (e as Error).message) } finally { busy = false } }, 20_000); t.unref(); return () => clearInterval(t) }
