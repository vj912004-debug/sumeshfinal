import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { n, type Row } from '../../shared/calc.ts'
import { db, type Q } from './db.ts'
import { Fail, NIL, addDays, log, need, saveSetting, seal, setting, systemUser, today, type Ctx, type User } from './core.ts'
import { patch, save } from './engine.ts'
import { bills } from './reports.ts'
import { call, json } from './net.ts'

export const run = <T>(user: User, company: string, fn: (c: Ctx) => Promise<T>) => db.tx(user.id || null, t => fn({ user, company, t }))
export const publicUrl = () => (process.env.PUBLIC_URL ?? 'http://localhost:5173').replace(/\/$/, '')

// ================= Outbox: nothing leaves without a person pressing Approve =================
export interface Msg { channel: 'Email' | 'WhatsApp'; to: string; name?: string; subject?: string; body: string; template?: string; params?: string[]; attach?: string; record?: string; source?: string; task?: string }
export async function queue(c: Ctx, m: Msg) {
  const to = m.channel === 'WhatsApp' ? await waNumber(c.t, m.to) : String(m.to ?? '').trim()
  if (!to || (m.channel === 'Email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to))) throw new Fail(`${m.name ?? 'This contact'} has no valid ${m.channel === 'Email' ? 'email address' : 'WhatsApp number'}`)
  return (await c.t.one('insert into outbox(company_id,channel,to_addr,to_name,subject,body,template,params,attach_record_id,record_id,source,task_id,created_by) values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13) returning id', [c.company, m.channel, to, m.name ?? null, m.subject ?? null, m.body, m.template ?? null, JSON.stringify(m.params ?? []), m.attach ?? null, m.record ?? null, m.source ?? 'person', m.task ?? null, c.user.id || null]))!.id as string
}
async function waNumber(t: Q, raw: string) { const d = String(raw ?? '').replace(/\D/g, ''); if (d.length < 10) return ''; return d.length === 10 ? ((await setting(t, NIL, 'email_whatsapp_settings')).wa_country_code || '91') + d : d }
export async function decide(user: User, company: string, id: string, ok: boolean, edit?: { subject?: string; body?: string }) {
  need(user, 28, 'edit')
  const m = await run(user, company, async c => {
    const m = await c.t.one("select * from outbox where id=$1 and (company_id is null or company_id=$2) for update", [id, company])
    if (!m || !['waiting', 'failed'].includes(m.status)) throw new Fail('This message is no longer waiting')
    return c.t.one('update outbox set status=$2, subject=coalesce($3,subject), body=coalesce($4,body), decided_by=$5, decided_at=now(), error=null where id=$1 returning *', [id, ok ? 'sending' : 'rejected', edit?.subject ?? null, edit?.body ?? null, user.id])
  })
  if (!ok) return { status: 'rejected' }
  try {
    const ext = m.channel === 'Email' ? await sendEmail(user, company, m) : await sendWhatsApp(user, company, m)
    await db.tx(user.id, t => t.q("update outbox set status='sent', sent_at=now(), external_id=$2 where id=$1", [id, ext ?? null])); return { status: 'sent' }
  } catch (e: any) { const msg = e?.message ?? String(e); await db.tx(user.id, t => t.q("update outbox set status='failed', error=$2 where id=$1", [id, msg.slice(0, 500)])); throw new Fail(msg, 502) }
}
const pdf = async (user: User, company: string, rid: string) => { const p = await import('./print.ts'); return run(user, company, c => p.html(c, rid)).then(async h => ({ name: h.name + '.pdf', data: await p.toPdf(h.html) })) }

export async function shareDoc(c: Ctx, id: string, channel: 'Email' | 'WhatsApp') {
  const r = await c.t.one('select id,no,title,doctype,party_id,data,amount::float8 amount from records where id=$1 and (company_id is null or company_id=$2)', [id, c.company]); if (!r) throw new Fail('Not found', 404); need(c.user, r.doctype, 'view')
  const p = r.party_id && (await c.t.one('select title,data from records where id=$1', [r.party_id])), d = p?.data ?? {}, s = await setting(c.t, NIL, 'email_whatsapp_settings'), { DOCS } = await import('../../shared/docs.ts'), type = DOCS[r.doctype].title, co = (await c.t.one('select title from records where id=$1', [c.company]))!.title
  const tpl = channel === 'WhatsApp' ? await template(c.t, 'Document') : undefined, name = r.data.contact_person || d.contact_person || p?.title || 'Sir / Madam'
  return queue(c, { channel, to: channel === 'Email' ? r.data.email || d.email : d.whatsapp || r.data.phone || d.phone, name: p?.title, subject: `${type} ${r.no ?? ''} from ${co}`, body: `Dear ${name},\n\nPlease find attached our ${type} ${r.no ?? ''}${r.amount ? ` for ₹${r.amount.toLocaleString('en-IN')}` : ''}.\n\n${s.signature || 'Regards,\n' + co}`, template: tpl?.title, params: tpl ? [name, `${type} ${r.no ?? ''}`] : undefined, attach: r.id, record: r.id })
}
const template = (t: Q, use: string) => t.one("select title,data from records where doctype='message_templates' and data->>'use_for'=$1 and data->>'status'='Approved' order by updated_at desc limit 1", [use])
export const fillTpl = (body: string, p: string[]) => body.replace(/\{\{(\d+)\}\}/g, (_, i) => p[+i - 1] ?? '')

export async function queueFromDoc(c: Ctx, key: string, d: Row): Promise<Row> {
  if (key === 'reminder_send') { const p = (await c.t.one('select title,data from records where id=$1', [d.customer_id])); if (!p) throw new Fail('Choose the customer first'); if (!d.message) throw new Fail('Write or draft the message first'); const ch = d.channel === 'WhatsApp' ? 'WhatsApp' : 'Email', t = ch === 'WhatsApp' ? await template(c.t, 'Payment Reminder') : undefined; await queue(c, { channel: ch, to: ch === 'Email' ? p.data.email : p.data.whatsapp || p.data.phone, name: p.title, subject: 'Payment reminder', body: d.message, template: t?.title, params: t ? [p.title, '₹' + n(d.amount).toLocaleString('en-IN')] : undefined, source: 'reminder' }); return { _message: 'Waiting in Human Approval Before Sending' } }
  const W: Record<string, string> = { 'All Customers': "doctype='customer'", 'Government / PSU Customers': "doctype='customer' and data->>'type'='Government / PSU'", 'Open Leads': "doctype='lead' and coalesce(data->>'status','New') in ('New','Contacted','Qualified')", 'AMC Customers': "doctype='customer' and id in (select party_id from records where doctype='amc_contract' and status='submitted')", 'Rental Customers': "doctype='customer' and id in (select party_id from records where doctype='rental_agreement' and status='submitted')" }
  if (!W[d.audience]) throw new Fail('Choose the audience'); const tpl = d.template_id && (await c.t.one('select title,data from records where id=$1', [d.template_id]))
  if (d.channel === 'WhatsApp' && !tpl) throw new Fail('WhatsApp campaigns need a template approved by Meta'); if (d.channel === 'Email' && !d.message) throw new Fail('Write the message first')
  let ok = 0, skip = 0; for (const p of await c.t.q(`select id,title,data from records where ${W[d.audience]} and (company_id is null or company_id=$1)`, [c.company])) { try { await queue(c, { channel: d.channel, to: d.channel === 'Email' ? p.data.email : p.data.whatsapp || p.data.phone, name: p.title, subject: d.subject, body: tpl ? fillTpl(tpl.data.body, [p.title]) : d.message.replaceAll('{{name}}', p.title), template: tpl?.title, params: tpl ? [p.title] : undefined, source: 'campaign' }); ok++ } catch { skip++ } }
  return { _message: `${ok} messages wait for approval${skip ? `, ${skip} contacts had no ${d.channel === 'Email' ? 'email' : 'number'}` : ''}` }
}

// ================= WhatsApp Cloud API =================
const WA = 'https://graph.facebook.com/v23.0/'
async function wa() { const s = await setting(db, NIL, 'business_number_setup'); if (!s.token || !s.phone_id) throw new Fail('WhatsApp is not connected. Fill Business Number Setup first.'); return s }
export async function sendWhatsApp(user: User, company: string, m: Row): Promise<string> {
  const s = await wa(), auth = { authorization: 'Bearer ' + s.token }; let doc: Row | undefined
  if (m.attach_record_id) { const f = await pdf(user, company, m.attach_record_id), form = new FormData(); form.set('messaging_product', 'whatsapp'); form.set('type', 'application/pdf'); form.set('file', new Blob([f.data as any], { type: 'application/pdf' }), f.name); doc = { id: (await call('WhatsApp', WA + s.phone_id + '/media', { method: 'POST', headers: auth, body: form })).id, filename: f.name } }
  const tpl = m.template && (await db.one("select data from records where doctype='message_templates' and title=$1", [m.template]))
  const body: Row = { messaging_product: 'whatsapp', to: m.to_addr }
  if (tpl) Object.assign(body, { type: 'template', template: { name: m.template, language: { code: tpl.data.language || 'en' }, components: [...(doc ? [{ type: 'header', parameters: [{ type: 'document', document: doc }] }] : []), ...(m.params?.length ? [{ type: 'body', parameters: m.params.map((text: string) => ({ type: 'text', text })) }] : [])] } })
  else if (doc) Object.assign(body, { type: 'document', document: { ...doc, caption: m.body.slice(0, 1000) } }); else Object.assign(body, { type: 'text', text: { body: m.body.slice(0, 4000) } })
  return (await call('WhatsApp', WA + s.phone_id + '/messages', json(body, auth))).messages?.[0]?.id
}
export async function waHook(raw: Buffer, sig: string | undefined, body: any) {
  const s = await setting(db, NIL, 'business_number_setup'); if (!s.app_secret) throw new Fail('WhatsApp App Secret is not set', 403)
  const want = Buffer.from('sha256=' + createHmac('sha256', s.app_secret).update(raw).digest('hex')), got = Buffer.from(sig ?? ''); if (want.length !== got.length || !timingSafeEqual(want, got)) throw new Fail('Bad signature', 403)
  const jobs: Promise<unknown>[] = []
  for (const e of body.entry ?? []) for (const ch of e.changes ?? []) { const v = ch.value ?? {}
    for (const st of v.statuses ?? []) if (st.status === 'failed') await db.q("update outbox set status='failed', error=$2 where external_id=$1", [st.id, st.errors?.[0]?.title ?? 'Delivery failed'])
    for (const m of v.messages ?? []) { const text = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.document?.caption ?? `[${m.type}]`, name = v.contacts?.find((x: Row) => x.wa_id === m.from)?.profile?.name
      const party = await db.one("select id from records where doctype in ('customer','supplier','employee','lead') and right(regexp_replace(coalesce(data->>'whatsapp',data->>'phone',''),'\\D','','g'),10)=$1 limit 1", [String(m.from).slice(-10)])
      const row = await db.one("insert into inbox(channel,external_id,thread_id,from_addr,from_name,body,at,party_id) values ('WhatsApp',$1,$2,$2,$3,$4,to_timestamp($5),$6) on conflict do nothing returning id", [m.id, m.from, name ?? null, text, +m.timestamp || Date.now() / 1000, party?.id ?? null])
      if (row) jobs.push(import('./ai.ts').then(a => a.onWhatsApp(m.from, text, m.context?.id)).catch(err => log('api', 'WhatsApp', 'error', err?.message ?? String(err)))) } }
  void Promise.all(jobs)
}
/** Done / Delayed reply from an employee moves the task. */
export async function taskReply(from: string, text: string, ctxId?: string): Promise<boolean> {
  const m = /^\s*(done|complete[d]?|finished|delayed?|pending|late)\b/i.exec(text); if (!m) return false
  const emp = await employeeBy(from); if (!emp) return false; const status = /^(done|comp|fin)/i.test(m[1]) ? 'Done' : 'Delayed'
  const viaMsg = ctxId && (await db.one('select task_id from outbox where external_id=$1', [ctxId]))?.task_id
  const t = await db.one("select id,no,company_id,data from records where doctype='meeting_task' and ($1::uuid is null or id=$1) and data->>'assigned_to'=$2 and coalesce(data->>'status','Open') in ('Open','In Progress','Delayed') order by data->>'due' nulls last, created_at limit 1", [viaMsg || null, emp.id]); if (!t) return false
  await run(systemUser, t.company_id, c => patch(c, t.id, { status, _reply: text.slice(0, 500) })); await log('task_reply', 'WhatsApp', status, `${emp.title}: ${t.no} ${t.data.subject} → ${status} ("${text.slice(0, 100)}")`, null, { company: t.company_id }); return true
}
/** Only employees with consent on the register are recognised on WhatsApp. */
export async function employeeBy(from: string) { return db.one("select e.id,e.title,e.data, u.id uid from records k join records e on e.id=(k.data->>'employee_id')::uuid left join users u on u.employee_id=e.id and u.active where k.doctype='employee_consent_register' and k.data->>'consent'='Given' and right(regexp_replace(k.data->>'whatsapp','\\D','','g'),10)=$1 and not exists (select 1 from records z where z.doctype='employee_consent_register' and z.data->>'employee_id'=k.data->>'employee_id' and z.data->>'consent'='Withdrawn' and z.data->>'consent_date'>=k.data->>'consent_date') limit 1", [String(from).slice(-10)]) }
export async function hasConsent(t: Q, emp: string) { return (await t.one("select data->>'whatsapp' w, data->>'consent' k from records where doctype='employee_consent_register' and data->>'employee_id'=$1 order by data->>'consent_date' desc, created_at desc limit 1", [emp])) as { w: string; k: string } | undefined }
export async function queueTask(c: Ctx, id: string, use = 'Task Assignment'): Promise<string> {
  const t = await c.t.one('select no,data from records where id=$1', [id]), k = await hasConsent(c.t, t!.data.assigned_to); if (k?.k !== 'Given') return 'No WhatsApp message: this employee has not given consent'
  const e = await c.t.one('select title from records where id=$1', [t!.data.assigned_to]), tpl = await template(c.t, use), p = [e!.title, t!.data.subject, (t!.data.due ?? 'soon').split('-').reverse().join('-')]
  await queue(c, { channel: 'WhatsApp', to: k.w, name: e!.title, body: tpl ? fillTpl(tpl.data.body, p) : `Hello ${p[0]}, ${use === 'Task Assignment' ? 'new task' : 'reminder'}: ${p[1]}. Due ${p[2]}. Reply Done or Delayed.`, template: tpl?.title, params: tpl ? p : undefined, source: 'task', task: id, record: id }); return 'WhatsApp message waits for approval'
}

// ================= Google / Microsoft =================
const G = { auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', scope: 'openid email https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/calendar.events' }
const MS = (t: string) => ({ auth: `https://login.microsoftonline.com/${encodeURIComponent(t || 'common')}/oauth2/v2.0/authorize`, token: `https://login.microsoftonline.com/${encodeURIComponent(t || 'common')}/oauth2/v2.0/token`, scope: 'offline_access User.Read Mail.ReadWrite Mail.Send Calendars.ReadWrite' })
const KEYS = { google: 'gmail_connect', ms: 'outlook_microsoft_365' } as const
const conf = (k: 'google' | 'ms', s: Row) => (k === 'google' ? G : MS(s.tenant))
export async function oauthUrl(k: 'google' | 'ms', user: User) {
  const s = await setting(db, NIL, KEYS[k]); if (!s.client_id || !s.client_secret) throw new Fail('Enter and save the client ID and secret first'); const state = randomBytes(24).toString('base64url'); await db.tx(user.id, t => saveSetting(t, NIL, KEYS[k], { _state: `${state}.${user.id}.${Date.now()}` }))
  return `${conf(k, s).auth}?` + new URLSearchParams({ client_id: s.client_id, redirect_uri: `${publicUrl()}/api/oauth/${k}`, response_type: 'code', scope: conf(k, s).scope, access_type: 'offline', prompt: 'consent', state })
}
export async function oauthDone(k: 'google' | 'ms', user: User, code: string, state: string) {
  const s = await setting(db, NIL, KEYS[k]), [st, uid, at] = String(s._state ?? '').split('.'); if (!code || !state || st !== state || uid !== user.id || Date.now() - +at > 6e5) throw new Fail('Sign-in expired. Press Connect again.')
  const t = await call(k, conf(k, s).token, { method: 'POST', body: new URLSearchParams({ client_id: s.client_id, client_secret: s.client_secret, code, grant_type: 'authorization_code', redirect_uri: `${publicUrl()}/api/oauth/${k}` }) }); if (!t.refresh_token) throw new Fail('No refresh token was returned. Remove the app from your account and connect again.')
  const h = { authorization: 'Bearer ' + t.access_token }, account = k === 'google' ? (await call('Gmail', 'https://gmail.googleapis.com/gmail/v1/users/me/profile', { headers: h })).emailAddress : (await call('Microsoft', 'https://graph.microsoft.com/v1.0/me', { headers: h })).userPrincipalName
  await db.tx(user.id, x => saveSetting(x, NIL, KEYS[k], { _token: t.refresh_token, _state: '', account }))
}
export async function disconnect(k: 'google' | 'ms', user: User) { await db.tx(user.id, t => saveSetting(t, NIL, KEYS[k], { _token: null, account: '' })); access.delete(k) }
const access = new Map<string, { token: string; until: number }>()
export async function bearer(k: 'google' | 'ms') {
  const a = access.get(k); if (a && a.until > Date.now()) return { authorization: 'Bearer ' + a.token }
  const s = await setting(db, NIL, KEYS[k]); if (!s._token) throw new Fail(`${k === 'google' ? 'Gmail' : 'Outlook'} is not connected`)
  const t = await call(k, conf(k, s).token, { method: 'POST', body: new URLSearchParams({ client_id: s.client_id, client_secret: s.client_secret, refresh_token: s._token, grant_type: 'refresh_token' }) })
  access.set(k, { token: t.access_token, until: Date.now() + (t.expires_in - 120) * 1000 }); if (t.refresh_token) await db.tx(null, x => saveSetting(x, NIL, KEYS[k], { _token: t.refresh_token })); return { authorization: 'Bearer ' + t.access_token }
}
const enc = (s: string) => `=?UTF-8?B?${Buffer.from(s.replace(/[\r\n]+/g, ' ')).toString('base64')}?=`
export function mime(o: { from?: string; to: string; subject: string; body: string; file?: { name: string; data: Uint8Array }; reply?: string; replyTo?: string }) {
  const b = 'b' + randomBytes(12).toString('hex'), wrap = (x: Buffer) => x.toString('base64').replace(/.{76}/g, '$&\r\n'), one = (s: string) => s.replace(/[\r\n]+/g, ' ')
  const head = [o.from && `From: ${enc(o.from)}`, `To: ${one(o.to)}`, o.replyTo && `Reply-To: ${one(o.replyTo)}`, `Subject: ${enc(o.subject)}`, o.reply && `In-Reply-To: ${one(o.reply)}`, o.reply && `References: ${one(o.reply)}`, 'MIME-Version: 1.0', `Content-Type: multipart/mixed; boundary="${b}"`].filter(Boolean).join('\r\n')
  return Buffer.from(`${head}\r\n\r\n--${b}\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap(Buffer.from(o.body))}\r\n${o.file ? `--${b}\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="${o.file.name.replace(/[^\w.-]/g, '_')}"\r\n\r\n${wrap(Buffer.from(o.file.data))}\r\n` : ''}--${b}--`).toString('base64url')
}
const MG = 'https://graph.microsoft.com/v1.0/me/', FIXED = { prefer: 'IdType="ImmutableId", outlook.body-content-type="text"' }
const GM = 'https://gmail.googleapis.com/gmail/v1/users/me/'
async function sendEmail(user: User, company: string, m: Row): Promise<string | undefined> {
  const s = await setting(db, NIL, 'email_whatsapp_settings'), file = m.attach_record_id ? await pdf(user, company, m.attach_record_id) : undefined
  const box = m.params?.[0]?.startsWith?.('inbox:') ? await db.one('select * from inbox where id=$1', [m.params[0].slice(6)]) : undefined
  if (box?.channel === 'Outlook') { // the answer leaves from the mailbox that received the question
    const id = await outlookDraft(box, m.body, m.subject, m.to_addr), h = { ...(await bearer('ms')), ...FIXED }
    if (file) await call('Outlook', `${MG}messages/${id}/attachments`, json({ '@odata.type': '#microsoft.graph.fileAttachment', name: file.name, contentType: 'application/pdf', contentBytes: Buffer.from(file.data).toString('base64') }, h))
    await call('Outlook', `${MG}messages/${id}/send`, { method: 'POST', headers: h }, 'text'); await db.q('update inbox set replied=true where id=$1', [box.id]); return id
  }
  if (s.email_via === 'Outlook / Microsoft 365' && box?.channel !== 'Gmail') { const h = await bearer('ms'); await call('Outlook', 'https://graph.microsoft.com/v1.0/me/sendMail', json({ message: { subject: m.subject ?? '', body: { contentType: 'Text', content: m.body }, toRecipients: [{ emailAddress: { address: m.to_addr } }], attachments: file ? [{ '@odata.type': '#microsoft.graph.fileAttachment', name: file.name, contentType: 'application/pdf', contentBytes: Buffer.from(file.data).toString('base64') }] : [] } }, h), 'text'); return }
  const h = await bearer('google')
  if (box?.draft_id) { const r = await call('Gmail', GM + 'drafts/send', json({ id: box.draft_id, message: { raw: mime({ to: m.to_addr, subject: m.subject ?? '', body: m.body, reply: box.external_id }), threadId: box.thread_id } }, h)); await db.q('update inbox set replied=true where id=$1', [box.id]); return r.id }
  const r = await call('Gmail', GM + 'messages/send', json({ raw: mime({ to: m.to_addr, subject: m.subject ?? '', body: m.body, file, replyTo: s.reply_to, reply: box?.external_id }), threadId: box?.thread_id }, h)); if (box) await db.q('update inbox set replied=true where id=$1', [box.id]); return r.id
}
/** Makes the reply draft in Outlook, or changes the one already there. */
async function outlookDraft(b: Row, body: string, subject?: string, to?: string): Promise<string> {
  const h = { ...(await bearer('ms')), ...FIXED }, id = b.draft_id ?? (await call('Outlook', `${MG}messages/${encodeURIComponent(b.external_id)}/createReply`, json({}, h))).id
  await call('Outlook', `${MG}messages/${id}`, { ...json({ body: { contentType: 'Text', content: body }, ...(subject ? { subject } : {}), ...(to ? { toRecipients: [{ emailAddress: { address: to } }] } : {}) }, h), method: 'PATCH' })
  if (!b.draft_id && b.id) await db.q('update inbox set draft_id=$2 where id=$1', [b.id, id]); return id
}
export async function saveDraft(id: string, body: string) {
  const b = await db.one('select * from inbox where id=$1', [id]); if (!b) throw new Fail('Not found', 404); let draft_id = b.draft_id
  if (b.channel === 'Gmail') { const h = await bearer('google'), msg = { message: { raw: mime({ to: b.from_addr, subject: /^re:/i.test(b.subject ?? '') ? b.subject : 'Re: ' + (b.subject ?? ''), body, reply: b.external_id }), threadId: b.thread_id } }; const r = await call('Gmail', GM + 'drafts' + (draft_id ? '/' + draft_id : ''), { ...json(msg, h), method: draft_id ? 'PUT' : 'POST' }); draft_id = r.id }
  if (b.channel === 'Outlook') draft_id = await outlookDraft(b, body)
  await db.q('update inbox set draft=$2, draft_id=$3 where id=$1', [id, body, draft_id ?? null])
}
const b64 = (s?: string) => (s ? Buffer.from(s, 'base64url').toString('utf8') : '')
function textOf(p: any): string { if (!p) return ''; if (p.mimeType === 'text/plain') return b64(p.body?.data); const kids = (p.parts ?? []).map(textOf).filter(Boolean); if (kids.length) return kids[0]; return p.mimeType === 'text/html' ? b64(p.body?.data).replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ') : '' }
const partyOf = async (addr: string) => (await db.one("select id from records where doctype in ('customer','supplier','lead','contact_persons') and lower(data->>'email')=$1 limit 1", [addr]))?.id ?? null
export async function mailBoxes() { return { google: !!(await setting(db, NIL, KEYS.google))._token, ms: !!(await setting(db, NIL, KEYS.ms))._token } }
/** Reads every connected mailbox. One that fails does not stop the other. */
export async function syncMail() {
  const on = await mailBoxes(); if (!on.google && !on.ms) throw new Fail('Connect Gmail or Outlook first'); let added = 0; const bad: unknown[] = []
  for (const f of [on.google && syncGmail, on.ms && syncOutlook]) if (f) try { added += await f() } catch (e) { bad.push(e) }
  if (bad.length === +on.google + +on.ms) throw bad[0]; return added
}
async function syncOutlook() {
  const h = { ...(await bearer('ms')), ...FIXED }, since = new Date(Date.now() - 7 * 864e5).toISOString(), me = String((await setting(db, NIL, KEYS.ms)).account).toLowerCase(); let added = 0
  const read = async (first: string) => { const all: any[] = []; for (let u: string | undefined = first, i = 0; u && i < 5; i++) { const r: any = await call('Outlook', u, { headers: h }); all.push(...(r.value ?? [])); u = r['@odata.nextLink']; if (u && !u.startsWith(MG.slice(0, 32))) break } return all }
  const got = await read(MG + 'mailFolders/inbox/messages?' + new URLSearchParams({ $filter: `receivedDateTime ge ${since}`, $orderby: 'receivedDateTime desc', $top: '50', $select: 'id,conversationId,subject,from,receivedDateTime,body' }))
  const sent = new Map<string, string>(); for (const m of await read(MG + 'mailFolders/sentitems/messages?' + new URLSearchParams({ $filter: `sentDateTime ge ${since}`, $orderby: 'sentDateTime desc', $top: '50', $select: 'conversationId,sentDateTime' }))) if (!sent.has(m.conversationId)) sent.set(m.conversationId, m.sentDateTime)
  const seen = new Set<string>()
  for (const m of got) {
    if (seen.has(m.conversationId)) continue; seen.add(m.conversationId); const addr = String(m.from?.emailAddress?.address ?? '').toLowerCase(); if (!addr || addr === me) continue
    if ((sent.get(m.conversationId) ?? '') > m.receivedDateTime) { await db.q("update inbox set replied=true where channel='Outlook' and thread_id=$1", [m.conversationId]); continue }
    if (await db.one("insert into inbox(channel,external_id,thread_id,from_addr,from_name,subject,body,at,party_id) values ('Outlook',$1,$2,$3,$4,$5,$6,$7,$8) on conflict do nothing returning id", [m.id, m.conversationId, addr, m.from.emailAddress.name || addr, m.subject ?? '', String(m.body?.content ?? '').slice(0, 20000), m.receivedDateTime, await partyOf(addr)])) added++
  }
  return added
}
/** Pulls the last week of Gmail threads; the newest message decides whether a thread still waits for us. */
async function syncGmail() {
  const h = await bearer('google'), me = (await setting(db, NIL, KEYS.google)).account, l = await call('Gmail', GM + 'threads?maxResults=100&q=' + encodeURIComponent('in:inbox newer_than:7d'), { headers: h }); let added = 0
  for (const t of l.threads ?? []) {
    const th = await call('Gmail', `${GM}threads/${t.id}?format=full`, { headers: h }), msgs = (th.messages ?? []).filter((m: any) => !m.labelIds?.includes('DRAFT')), last = msgs.at(-1); if (!last) continue
    const H = (m: any, k: string) => m.payload.headers.find((x: any) => x.name.toLowerCase() === k)?.value ?? '', from = H(last, 'from'), addr = (/<([^>]+)>/.exec(from)?.[1] ?? from).toLowerCase().trim()
    if (addr === String(me).toLowerCase()) { await db.q("update inbox set replied=true where channel='Gmail' and thread_id=$1", [t.id]); continue }
    const r = await db.one("insert into inbox(channel,external_id,thread_id,from_addr,from_name,subject,body,at,party_id) values ('Gmail',$1,$2,$3,$4,$5,$6,to_timestamp($7),$8) on conflict do nothing returning id", [H(last, 'message-id') || last.id, t.id, addr, from.replace(/<.*/, '').replace(/"/g, '').trim() || addr, H(last, 'subject'), textOf(last.payload).slice(0, 20000), +last.internalDate / 1000, await partyOf(addr)]); if (r) added++
  }
  return added
}
export async function syncCalendar(company: string) {
  const s = await setting(db, NIL, 'google_calendar_sync'); if (!s.enabled) throw new Fail('Calendar sync is switched off'); const ms = s.provider === 'Outlook Calendar', ID = ms ? '_mcal' : '_gcal', SIG = ms ? '_msig' : '_gsig', h = await bearer(ms ? 'ms' : 'google'), url = ms ? MG + 'events' : `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(s.calendar_id || 'primary')}/events`, types = [s.follow_ups && 'follow_up', s.visits && 'engineer_schedule', s.tasks && 'meeting_task'].filter(Boolean); let k = 0
  for (const r of await db.q("select r.id,r.no,r.doctype,r.data,c.title cust from records r left join records c on c.id=(r.data->>'customer_id')::uuid where r.company_id=$1 and r.doctype=any($2::text[]) and r.data->>'due'>=$3 and coalesce(r.data->>'status','Open') not in ('Done','Cancelled')", [company, types, addDays(today(), -1)])) {
    const d = r.data, sum = [d.subject ?? d.purpose ?? 'Site visit', r.cust].filter(Boolean).join(' – '), sig = `${d.due}|${d.time ?? ''}|${sum}`; if (d[SIG] === sig) continue
    const at = d.time ? { start: { dateTime: `${d.due}T${d.time}:00+05:30` }, end: { dateTime: new Date(Date.parse(`${d.due}T${d.time}:00+05:30`) + 36e5).toISOString() } } : { start: { date: d.due }, end: { date: addDays(d.due, 1) } }
    const about = `${r.no} ${d.site ?? ''} ${d.details ?? d.remarks ?? ''}`, zone = (x: string) => ({ dateTime: x, timeZone: 'India Standard Time' }), end = d.time ? new Date(Date.parse(`${d.due}T${d.time}:00Z`) + 36e5).toISOString().slice(0, 19) : `${addDays(d.due, 1)}T00:00:00`
    const body = ms ? { subject: sum, body: { contentType: 'text', content: about }, isAllDay: !d.time, start: zone(`${d.due}T${d.time ?? '00:00'}:00`), end: zone(end) } : { summary: sum, description: about, ...at }
    const e = await call(ms ? 'Outlook Calendar' : 'Google Calendar', d[ID] ? `${url}/${d[ID]}` : url, { ...json(body, h), method: d[ID] ? (ms ? 'PATCH' : 'PUT') : 'POST' }); await run(systemUser, company, c => patch(c, r.id, { [ID]: e.id, [SIG]: sig })); k++
  } return k
}

// ================= Portal leads =================
export async function pullLeads(company: string) {
  const s = await setting(db, NIL, 'portal_lead_auto_capture'), got: Row[] = [], ist = (ms: number) => new Date(ms + 5.5 * 36e5)
  if (s.indiamart_on) { if (!s.indiamart_key) throw new Fail('Enter the IndiaMART CRM key'); const f = (d: Date) => `${String(d.getUTCDate()).padStart(2, '0')}-${d.toLocaleString('en', { month: 'short', timeZone: 'UTC' })}-${d.getUTCFullYear()}${d.toISOString().slice(11, 19)}`; const r = await call('IndiaMART', 'https://mapi.indiamart.com/wservce/crm/crmListing/v2/?' + new URLSearchParams({ glusr_crm_key: s.indiamart_key, start_time: f(ist(Date.now() - 2 * 864e5)), end_time: f(ist(Date.now())) })); if (r.CODE && ![200, 204].includes(+r.CODE)) throw new Fail(`IndiaMART: ${r.MESSAGE}`); for (const x of r.RESPONSE ?? []) got.push({ external_id: 'IM-' + x.UNIQUE_QUERY_ID, source: 'IndiaMART', name: x.SENDER_COMPANY || x.SENDER_NAME, phone: x.SENDER_MOBILE, email: x.SENDER_EMAIL, city: x.SENDER_CITY, state: x.SENDER_STATE, requirement: [x.QUERY_PRODUCT_NAME, x.QUERY_MESSAGE].filter(Boolean).join(': ') }) }
  if (s.tradeindia_on) { const r = await call('TradeIndia', 'https://www.tradeindia.com/utils/my_inquiry.html?' + new URLSearchParams({ userid: s.tradeindia_userid ?? '', profile_id: s.tradeindia_profile ?? '', key: s.tradeindia_key ?? '', from_date: addDays(today(), -2), to_date: today() })); for (const x of Array.isArray(r) ? r : []) got.push({ external_id: 'TI-' + x.rfi_id, source: 'TradeIndia', name: x.sender_co || x.sender_name, phone: x.sender_mobile, email: x.sender_email, city: x.sender_city, state: x.sender_state, requirement: [x.subject, x.message].filter(Boolean).join(': ').replace(/<[^>]+>/g, ' ') }) }
  if (!s.indiamart_on && !s.tradeindia_on) throw new Fail('Switch on IndiaMART or TradeIndia first')
  let added = 0; for (const x of got) if (await addLead(company, x, s.assign_to)) added++
  await log('leads', 'Portals', 'ok', `${got.length} leads read, ${added} new`, null, { company }); return added
}
export async function addLead(company: string, x: Row, assign?: string) {
  if (await db.one("select 1 from records where doctype='lead' and data->>'external_id'=$1", [x.external_id])) return false
  const { STATES } = await import('../../shared/constants.ts'), ok = (v: string | undefined, re: RegExp) => (v && re.test(v) ? v : undefined)
  await run(systemUser, company, async c => { const cust = x.email && (await c.t.one("select id from records where doctype='customer' and lower(data->>'email')=lower($1)", [x.email])); const r = await save(c, 'lead', null, { name: x.name || x.phone || 'Unknown', status: 'New', source: x.source, phone: ok(x.phone, /^\+?[\d\s-]{7,16}$/), email: ok(x.email, /^[^\s@]+@[^\s@]+\.[^\s@]+$/), city: x.city, state: STATES[x.state] ? x.state : undefined, requirement: x.requirement?.slice(0, 5000), assigned_to: assign, customer_id: cust?.id }, true); await patch(c, r.id, { external_id: x.external_id }) }); return true
}
// ================= Reminders =================
export async function prepareReminders(company: string) {
  const s = await setting(db, NIL, 'payment_amc_rental_reminders'), ch = s.channel === 'Email' ? 'Email' : 'WhatsApp', on = today(); let k = 0
  await run(systemUser, company, async c => {
    const send = async (cust: string, use: string, key: string, subject: string, body: string, params: string[]) => { if (await c.t.one("select 1 from outbox where source=$1 and created_at>now()-interval '20 hours'", [key])) return; const p = await c.t.one('select title,data from records where id=$1', [cust]), t = ch === 'WhatsApp' ? await template(c.t, use) : undefined; try { await queue(c, { channel: ch, to: ch === 'Email' ? p!.data.email : p!.data.whatsapp || p!.data.phone, name: p!.title, subject, body: t ? fillTpl(t.data.body, [p!.title, ...params]) : `Dear ${p!.title},\n\n${body}`, template: t?.title, params: t ? [p!.title, ...params] : undefined, source: key }); k++ } catch { /* contact missing */ } }
    if (s.payment) { const days = String(s.payment_days ?? '').split(',').map(Number); for (const b of await bills(c, on, 'Receivable')) if (b.ptype === 'customer' && days.includes(b.overdue)) await send(b.ledger_id, 'Payment Reminder', `pay:${b.bill_ref}`, `Payment reminder: ${b.bill_ref}`, `Our bill ${b.bill_ref} of ₹${b.pending.toLocaleString('en-IN')} was due on ${b.due_date.split('-').reverse().join('-')}. Please arrange payment.`, [b.bill_ref, '₹' + b.pending.toLocaleString('en-IN')]) }
    if (s.amc) for (const r of await c.t.q("select no,party_id,data from records where doctype='amc_contract' and status='submitted' and company_id=$1 and data->>'to_date'=$2", [company, addDays(on, n(s.amc_days) || 30)])) await send(r.party_id, 'AMC Reminder', `amc:${r.no}`, `AMC ${r.no} is due for renewal`, `Your AMC ${r.no} ends on ${r.data.to_date.split('-').reverse().join('-')}. Please confirm renewal.`, [r.no, r.data.to_date])
    if (s.rental) for (const r of await c.t.q("select no,party_id,data from records where doctype='rental_agreement' and status='submitted' and company_id=$1 and data->>'status'='On Rent' and data->>'to_date'=$2", [company, addDays(on, n(s.rental_days) || 5)])) await send(r.party_id, 'Rental Reminder', `rent:${r.no}`, `Rental ${r.no} is ending`, `Your rental ${r.no} ends on ${r.data.to_date.split('-').reverse().join('-')}. Please tell us if you need an extension.`, [r.no, r.data.to_date])
  }); return k
}
// ================= Outgoing webhooks (n8n) =================
export async function webhook(event: string, rec: Row) {
  for (const w of await db.q("select title,data from records where doctype='workflow_automation' and status='active' and coalesce((data->>'active')::boolean,false) and data->>'event'=$1 and (data->>'doctype' is null or data->>'doctype'=$2)", [event, rec.doctype])) {
    const { DOCS } = await import('../../shared/docs.ts'); if (DOCS[rec.doctype]?.sensitive) continue
    const { unseal } = await import('./core.ts'), body = JSON.stringify({ event, doctype: rec.doctype, id: rec.id, no: rec.no, date: rec.date, title: rec.title, amount: rec.amount, status: rec.status, data: Object.fromEntries(Object.entries(rec.data).filter(([k]) => !k.startsWith('_'))) }), sec = unseal(w.data.secret ?? '')
    await call('Webhook: ' + w.title, w.data.url, { method: 'POST', headers: { 'content-type': 'application/json', ...(sec ? { 'x-erp-signature': createHmac('sha256', sec).update(body).digest('hex') } : {}) }, body }, 'text').catch(() => {})
  }
}
export { seal }
