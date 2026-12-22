import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common'
import type { Request, Response } from 'express'
import QRCode from 'qrcode'
import { timingSafeEqual, createHash } from 'node:crypto'
import { DOCS, ALIAS } from '../../shared/docs.ts'
import { REPORTS, SETTINGS, screenTitle } from '../../shared/screens.ts'
import { dmy, type Row } from '../../shared/calc.ts'
import { db } from './db.ts'
import { Fail, NIL, can, features, isAdmin, log, need, needAdmin, saveSetting, seal, setting, today, unseal, type Ctx, type User } from './core.ts'
import { login, logout, newTotp, session, setPassword, totpOk, verify } from './auth.ts'
import * as E from './engine.ts'
import { runLoader } from './loaders.ts'
import { gstr1Json, runReport } from './reports.ts'
import * as T from './tools.ts'
import * as M from './comms.ts'
import * as AI from './ai.ts'
import * as TL from './tally.ts'
import * as EI from './einvoice.ts'
import * as X from './excel.ts'
import * as P from './print.ts'
import * as PT from './portal.ts'
import { dashboard } from './dashboards.ts'
import { rentalDrafts, taskReminders } from './jobs.ts'
import { call } from './net.ts'

type S = User & { must_change: boolean; totp_on: boolean }
export const COOKIE = 'erp_session'
const cookie = (q: Request) => /(?:^|;\s*)erp_session=([\w-]+)/.exec(q.headers.cookie ?? '')?.[1]
const secure = () => (process.env.PUBLIC_URL ?? '').startsWith('https:')
const setCookie = (r: Response, v: string, maxAge: number) => r.cookie(COOKIE, v, { httpOnly: true, sameSite: 'lax', secure: secure(), path: '/', maxAge })
async function user(q: Request, o: { change?: boolean; portal?: boolean } = {}): Promise<S> { const u = await session(cookie(q)); if (!u) throw new Fail('Please sign in', 401); if (u.must_change && !o.change) throw new Fail('Change your password first', 403, { must_change: true }); if (u.role === 'Customer' && !o.portal && !o.change) throw new Fail('Not allowed', 403); return u }
async function company(q: Request, u: User) { const asked = String(q.headers['x-company'] || q.query.company || ''), all = isAdmin(u) ? (await db.q("select id from records where doctype='company_profile' and status='active' order by created_at")).map(r => r.id as string) : u.companies; const id = asked ? all.find(x => x === asked) : all[0]; if (!id) throw new Fail('You do not have access to this company', 403); return id }
const act = async <R>(q: Request, fn: (c: Ctx) => Promise<R>, o?: { portal?: boolean }) => { const u = await user(q, o); return M.run(u, await company(q, u), fn) }
const who = async (q: Request) => { const u = await user(q); return [u, await company(q, u)] as const }
const send = (r: Response, name: string, mime: string, data: Buffer | Uint8Array | string, inline = false) => { r.setHeader('content-type', mime); r.setHeader('content-disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`); r.setHeader('cache-control', 'no-store'); r.end(typeof data === 'string' ? data : Buffer.from(data)) }
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const raw = (q: Request) => { if (!Buffer.isBuffer(q.body) || !q.body.length) throw new Fail('Choose a file'); return q.body }
const str = (o: Row) => Object.fromEntries(Object.entries(o).filter(([, v]) => typeof v === 'string' && v !== '')) as Record<string, string>
const hits = new Map<string, { n: number; at: number }>()
/** Small fixed-window limiter; each server process counts on its own. */
export function limit(key: string, max: number, ms: number) { const now = Date.now(), h = hits.get(key); if (hits.size > 20000) hits.clear(); if (!h || now - h.at > ms) { hits.set(key, { n: 1, at: now }); return } if (++h.n > max) throw new Fail('Too many requests. Wait a little and try again.', 429) }

@Controller('api')
export class AuthApi {
  @Get('health') async health() { await db.one('select 1'); return { ok: true } }
  @Post('auth/login') async login(@Req() q: Request, @Res({ passthrough: true }) r: Response, @Body() b: Row) { limit('login:' + q.ip, 30, 3e5); const s = await login(b?.email, b?.password, b?.code, q.ip ?? '', q.headers['user-agent'] ?? ''); setCookie(r, s.token, s.maxAge); return { ok: true } }
  @Post('auth/logout') async out(@Req() q: Request, @Res({ passthrough: true }) r: Response) { await logout(cookie(q)); r.clearCookie(COOKIE, { path: '/' }); return { ok: true } }
  @Get('me') async me(@Req() q: Request) {
    const u = await session(cookie(q)); if (!u) return { user: null }; const id = await company(q, u).catch(async () => company({ headers: {}, query: {} } as Request, u))
    const companies = await db.q(`select id,title name,data->>'short_code' code,data->>'state' state,data->>'legal_type' type,data->>'gstin' gstin from records where doctype='company_profile' and status='active' and ($1 or id=any($2::uuid[])) order by created_at`, [isAdmin(u), u.companies])
    return { user: { id: u.id, name: u.name, email: u.email, role: u.role, perms: u.perms, must_change: u.must_change, totp_on: u.totp_on, employee_id: u.employee_id, admin: isAdmin(u) }, companies, company: id, today: today(), years: u.role === 'Customer' ? [] : await M.run(u, id, T.years), features: await features(db, id) }
  }
  @Post('auth/password') async pw(@Req() q: Request, @Body() b: Row) { const u = await user(q, { change: true }); limit('pw:' + u.id, 10, 3e5); const old = await db.one('select password from users where id=$1', [u.id]); if (!(await verify(String(b.old ?? ''), old!.password))) throw new Fail('Current password is wrong'); if (b.old === b.next) throw new Fail('Choose a different password'); await db.tx(u.id, t => setPassword(t, u.id, String(b.next ?? ''), false, cookie(q))); return { ok: true } }
  @Post('auth/2fa/start') async tstart(@Req() q: Request) { const u = await user(q, { portal: true }); if (u.totp_on) throw new Fail('Two-step login is already on'); const s = newTotp(); await db.tx(u.id, t => t.q('update users set totp_secret=$2 where id=$1', [u.id, seal(s)])); const uri = `otpauth://totp/Sumesh%20ERP:${encodeURIComponent(u.email)}?secret=${s}&issuer=Sumesh%20ERP`; return { secret: s, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) } }
  @Post('auth/2fa/:on') async t2(@Req() q: Request, @Param('on') on: string, @Body() b: Row) { const u = await user(q, { portal: true }); limit('2fa:' + u.id, 10, 3e5); const s = (await db.one('select totp_secret from users where id=$1', [u.id]))!.totp_secret; if (!s || !totpOk(unseal(s), b.code)) throw new Fail('Wrong authenticator code'); await db.tx(u.id, t => t.q(on === 'on' ? 'update users set totp_on=true where id=$1' : 'update users set totp_on=false,totp_secret=null where id=$1', [u.id])); return { ok: true } }
}

@Controller('api')
export class DocsApi {
  @Get('docs/:type') list(@Req() q: Request, @Param('type') type: string, @Query() p: Row) { const { q: text, status, from, to, page, size, format, company: _, ...where } = str(p); return act(q, c => E.list(c, type, { q: text, status, from, to, page: +page || 1, size: +size || 50, where })) }
  @Get('export/:type/:format') async exp(@Req() q: Request, @Res() r: Response, @Param('type') type: string, @Param('format') f: string, @Query() p: Row) { const { q: text, status, from, to, company: _, ...where } = str(p); if (!['xlsx', 'json', 'xml'].includes(f)) throw new Fail('Unknown format'); const d = await act(q, c => X.exportDocs(c, type, f, { q: text, status, from, to, where })); send(r, `${type}.${f}`, f === 'xlsx' ? XLSX : f === 'json' ? 'application/json' : 'application/xml', d) }
  @Get('template/:type') async tpl(@Req() q: Request, @Res() r: Response, @Param('type') type: string) { const [u] = await who(q); need(u, type, 'view'); send(r, `${type}-template.xlsx`, XLSX, await X.template(type)) }
  @Post('import/:type') async imp(@Req() q: Request, @Param('type') type: string, @Query('name') name: string) { const [u, co] = await who(q); need(u, type, 'edit'); const f = raw(q), res = await X.importDocs(fn => M.run(u, co, fn), type, String(name), f); await log('import', screenTitle(type), res.failed ? 'warning' : 'ok', `${name}: ${res.saved} saved, ${res.failed} failed`, res.errors, { user: u, company: co }); return res }
  @Get('doc/:id') one(@Req() q: Request, @Param('id') id: string) { return act(q, async c => { const r = await E.get(c, id); return { ...r, labels: await E.labels(c.t, [r.data], DOCS[r.doctype]), flow: await E.flow(c, id), files: await T.files(c, id), can: { edit: can(c.user, r.doctype, 'edit'), full: can(c.user, r.doctype, 'full') } } }) }
  @Post('docs/:type') add(@Req() q: Request, @Param('type') type: string, @Body() b: Row) { return act(q, c => E.save(c, type, null, b)) }
  @Put('docs/:type/:id') put(@Req() q: Request, @Param('type') type: string, @Param('id') id: string, @Body() b: Row) { return act(q, c => E.save(c, type, id, b)) }
  @Patch('doc/:id') live(@Req() q: Request, @Param('id') id: string, @Body() b: Row) { return act(q, c => E.patchLive(c, id, b)) }
  @Delete('doc/:id') del(@Req() q: Request, @Param('id') id: string) { return act(q, async c => { await E.remove(c, id); return { ok: true } }) }
  @Post('doc/:id/submit') submit(@Req() q: Request, @Param('id') id: string) { return act(q, c => E.submit(c, id)) }
  @Post('doc/:id/approve') approve(@Req() q: Request, @Param('id') id: string) { return act(q, c => E.submit(c, id, true)) }
  @Post('doc/:id/reject') reject(@Req() q: Request, @Param('id') id: string, @Body() b: Row) { return act(q, async c => { await E.reject(c, id, b.reason); return { ok: true } }) }
  @Post('doc/:id/cancel') cancel(@Req() q: Request, @Param('id') id: string, @Body() b: Row) { return act(q, c => E.cancel(c, id, b.reason)) }
  @Post('doc/:id/share') share(@Req() q: Request, @Param('id') id: string, @Body() b: Row) { return act(q, async c => ({ id: await M.shareDoc(c, id, b.channel === 'WhatsApp' ? 'WhatsApp' : 'Email') })) }
  @Get('doc/:id/history') hist(@Req() q: Request, @Param('id') id: string) { return act(q, c => T.history(c, id)) }
  @Get('doc/:id/print') async print(@Req() q: Request, @Res() r: Response, @Param('id') id: string, @Query() p: Row) { const h = await act(q, c => P.html(c, id, { as: p.as, emp: p.emp })); if (p.pdf) send(r, h.name + '.pdf', 'application/pdf', await P.toPdf(h.html), !p.download); else r.type('html').send(h.html) }
  @Post('doc/:id/files') attach(@Req() q: Request, @Param('id') id: string, @Query() p: Row) { return act(q, c => T.attach(c, id, p.name, p.mime, raw(q))) }
  @Get('file/:id') async file(@Req() q: Request, @Res() r: Response, @Param('id') id: string) { const f = await act(q, c => T.file(c, id)); send(r, f.name, f.mime, f.content, /^(application\/pdf|image\/(png|jpeg|webp))$/.test(f.mime)) }
  @Delete('file/:id') dropFile(@Req() q: Request, @Param('id') id: string) { return act(q, async c => { await T.dropFile(c, id); return { ok: true } }) }
  @Get('lookup/:target') look(@Req() q: Request, @Param('target') t: string, @Query() p: Row) { return act(q, c => E.lookup(c, t, String(p.q ?? ''), str(p))) }
  @Post('fill/:type') fill(@Req() q: Request, @Param('type') type: string, @Body() b: Row) { return act(q, async c => { need(c.user, type, 'view'); return E.fillFrom(c, type, b.field, b.id, b.current ?? {}) }) }
  @Get('map/:id/:to') map(@Req() q: Request, @Param('id') id: string, @Param('to') to: string) { return act(q, async c => { const s = await E.get(c, id), t = ALIAS[to]?.doc ?? to; if (t !== s.doctype && !DOCS[s.doctype].next?.includes(to)) throw new Fail('This document cannot be created from here'); need(c.user, t, 'edit'); return { ...(await E.mapTo(c, s, to)), ...ALIAS[to]?.where } }) }
  @Post('load/:type/:key') load(@Req() q: Request, @Param('type') type: string, @Param('key') key: string, @Body() b: Row) { return act(q, async c => { const d = E.defOf(type); if (!d.load?.some(l => l[0] === key)) throw new Fail('Unknown action', 404); need(c.user, d.key, 'edit'); const r = await runLoader(c, key, d.key, b); return { ...r, _labels: await E.labels(c.t, [r], d) } }) }
  @Get('report/:key') async rep(@Req() q: Request, @Res() r: Response, @Param('key') key: string, @Query() p: Row) {
    const { format, company: _, ...f } = str(p), sub = [f.month && dmy(f.month + '-01').slice(3), f.quarter, f.from && 'From ' + dmy(f.from), f.to && 'To ' + dmy(f.to), !f.from && !f.month && f.fy && 'FY ' + f.fy].filter(Boolean).join('  ')
    const [u, co] = await who(q); if (!REPORTS[key]) throw new Fail('Unknown report', 404); const out = await M.run(u, co, async c => { const x = await runReport(c, key, f); return { x, html: format === 'pdf' || format === 'html' ? await P.reportHtml(c, key, x, sub) : '' } })
    if (format === 'xlsx') return send(r, key + '.xlsx', XLSX, await X.reportXlsx(screenTitle(key), sub, out.x)); if (format === 'pdf') return send(r, key + '.pdf', 'application/pdf', await P.toPdf(out.html), true); if (format === 'html') return void r.type('html').send(out.html); r.json(out.x)
  }
  @Get('dash/:key') dash(@Req() q: Request, @Param('key') k: string) { return act(q, c => dashboard(c, k)) }
}

const GATE = (fn: (u: S, co: string, b: Row) => Promise<unknown>, level: 'edit' | 'full' = 'edit') => ({ fn, level })
/** Buttons on settings and report screens. */
const ACTIONS: Record<string, { fn: (u: S, co: string, b: Row) => Promise<unknown>; level: 'edit' | 'full' }> = {
  test_gsp: GATE((_, co) => EI.gspTest(co)), test_email: GATE(async (u, co) => { await M.run(u, co, c => M.queue(c, { channel: 'Email', to: u.email, name: u.name, subject: 'Test from Sumesh ERP', body: 'This is a test message from the ERP.' })); return 'Test email waits in Human Approval Before Sending' }),
  pull_leads: GATE(async (_, co) => `${await M.pullLeads(co)} new leads added`), google_connect: GATE(async u => ({ url: await M.oauthUrl('google', u) }), 'full'), google_disconnect: GATE(async u => { await M.disconnect('google', u); return 'Disconnected' }, 'full'), ms_connect: GATE(async u => ({ url: await M.oauthUrl('ms', u) }), 'full'), ms_disconnect: GATE(async u => { await M.disconnect('ms', u); return 'Disconnected' }, 'full'),
  mail_sync: GATE(async () => `${await M.syncMail()} new messages`), calendar_sync: GATE(async (_, co) => `${await M.syncCalendar(co)} events written`),
  wa_test: GATE(async () => { const s = await setting(db, NIL, 'business_number_setup'); if (!s.token || !s.phone_id) throw new Fail('Enter the phone number ID and token first'); const a = await call('WhatsApp', `https://graph.facebook.com/v23.0/${encodeURIComponent(s.phone_id)}?fields=display_phone_number,verified_name,quality_rating`, { headers: { authorization: 'Bearer ' + s.token } }); return `Connected: ${a.verified_name} ${a.display_phone_number}` }),
  wa_templates: GATE(async (u, co) => { const s = await setting(db, NIL, 'business_number_setup'); if (!s.token || !s.waba_id) throw new Fail('Enter the business account ID and token first'); const a = await call('WhatsApp', `https://graph.facebook.com/v23.0/${encodeURIComponent(s.waba_id)}/message_templates?limit=200&fields=name,status,language`, { headers: { authorization: 'Bearer ' + s.token } }); let k = 0; await M.run(u, co, async c => { for (const x of a.data ?? []) { const r = await c.t.one("select id from records where doctype='message_templates' and title=$1", [x.name]); if (r) { await E.patch(c, r.id, { status: x.status === 'APPROVED' ? 'Approved' : x.status === 'REJECTED' ? 'Rejected' : 'Submitted', language: x.language }); k++ } } }); return `${k} templates updated` }),
  reminders_run: GATE(async (_, co) => `${await M.prepareReminders(co)} reminders wait for approval`), task_reminders: GATE(async (_, co) => `${await taskReminders(co)} tasks checked`), notify_run: GATE(async (u, co) => `${await M.run(u, co, T.notify)} new alerts`), mail_digest: GATE((_, co) => AI.digest(co)), ai_summary: GATE((_, co) => AI.summary(co), 'full'), ai_test: GATE(() => AI.test()),
  tally_ping: GATE(async () => { await TL.pull('List of Companies'); return 'Tally answered' }), repair: GATE((u, co) => M.run(u, co, T.repair), 'full'), rental_drafts: GATE(async (_, co) => `${await rentalDrafts(co)} draft invoices made`),
  shanti_pull: GATE(async (u, co) => { const s = await setting(db, NIL, 'shanti_erp_bridge'); if (!s.enabled || !s.url || !s.target) throw new Fail('Switch the bridge on and fill the address and target first'); const a = await call('Shanti ERP', s.url, { headers: s.token ? { authorization: 'Bearer ' + s.token } : {} }), rows = Array.isArray(a) ? a : a.records ?? a.data; if (!Array.isArray(rows)) throw new Fail('The export has no list of records'); const r = await X.importDocs(fn => M.run(u, co, fn), s.target, 'shanti.json', Buffer.from(JSON.stringify({ records: rows }))); await log('import', 'Shanti ERP', r.failed ? 'warning' : 'ok', `${r.saved} saved, ${r.failed} failed`, r.errors, { user: u, company: co }); return `${r.saved} saved, ${r.failed} not saved. See the log below.` }, 'full'),
  soa_send: GATE((u, co, b) => M.run(u, co, async c => { const p = await c.t.one('select title,data from records where id::text=$1', [b.party_id]); if (!p) throw new Fail('Choose the party first'); const r = await runReport(c, 'statement_of_account', b), bal = r.rows.at(-1)?.balance; await M.queue(c, { channel: 'Email', to: p.data.email, name: p.title, subject: 'Statement of account', body: `Dear ${p.title},\n\nStatement of your account with us:\n\n${r.rows.map(x => r.columns.map(k => (k.type === 'date' ? dmy(x[k.key]) : x[k.key] ?? '')).join(' | ')).join('\n')}\n\nClosing balance: ₹${bal ?? 0}\n\nPlease tell us within 7 days if anything does not match.` }); return 'Statement waits in Human Approval Before Sending' })),
  confirm_send: GATE((u, co, b) => M.run(u, co, async c => { const p = await c.t.one('select title,data from records where id::text=$1', [b.party_id]); if (!p) throw new Fail('Choose the party first'); const r = await runReport(c, 'confirmation_of_accounts', b), bal = r.rows.at(-1)?.balance ?? 0; await M.queue(c, { channel: 'Email', to: p.data.email, name: p.title, subject: 'Confirmation of accounts', body: `Dear ${p.title},\n\nAs per our books your account shows a balance of ₹${Math.abs(bal)} ${bal >= 0 ? 'debit (receivable by us)' : 'credit (payable by us)'} as on ${dmy(b.to || today())}.\n\nPlease confirm, or send your statement if your balance differs.` }); return 'Confirmation letter waits in Human Approval Before Sending' })),
}
@Controller('api')
export class ToolsApi {
  @Get('settings/:key') async gset(@Req() q: Request, @Param('key') k: string) { const [u, co] = await who(q); if (!SETTINGS[k]) throw new Fail('Not found', 404); need(u, k, 'view'); const s = await setting(db, co, k), out: Row = {}, has: string[] = []; for (const f of SETTINGS[k].fields) if (f.type === 'secret') { if (s[f.key]) has.push(f.key) } else out[f.key] = s[f.key]; const l = SETTINGS[k].fields.filter(f => f.type === 'link' && s[f.key]); return { data: out, has, connected: !!s._token, labels: l.length ? Object.fromEntries((await db.q('select id,title from records where id=any($1::uuid[])', [l.map(f => s[f.key])])).map(r => [r.id, r.title])) : {}, can: can(u, k, 'full') } }
  @Put('settings/:key') async pset(@Req() q: Request, @Param('key') k: string, @Body() b: Row) { const [u, co] = await who(q); if (!SETTINGS[k]) throw new Fail('Not found', 404); need(u, k, 'full'); await db.tx(u.id, t => saveSetting(t, co, k, Object.fromEntries(Object.entries(b).filter(([x]) => !x.startsWith('_') && !SETTINGS[k].fields.find(f => f.key === x)?.ro)))); return { ok: true } }
  @Post('action/:screen/:key') async action(@Req() q: Request, @Param('screen') s: string, @Param('key') k: string, @Body() b: Row) { const [u, co] = await who(q), a = ACTIONS[k]; if (!a || !(SETTINGS[s]?.actions ?? REPORTS[s]?.actions)?.some(x => x[0] === k)) throw new Fail('Unknown action', 404); need(u, s, a.level); const r = await a.fn(u, co, b ?? {}); return typeof r === 'string' ? { message: r } : r }
  @Get('download/:key') async down(@Req() q: Request, @Res() r: Response, @Param('key') k: string, @Query() p: Row) {
    const [u, co] = await who(q)
    if (k === 'gstr1_json') { need(u, 23, 'view'); return send(r, `GSTR1-${p.month}.json`, 'application/json', JSON.stringify(await M.run(u, co, c => gstr1Json(c, p)))) } if (k === 'ecr_file') return send(r, `ECR-${p.month}.txt`, 'text/plain', await M.run(u, co, c => T.ecr(c, p.month))); if (k === 'backup') return send(r, `sumesh-erp-${today()}.json.gz`, 'application/gzip', await T.backup(u))
    if (k === 'irn' || k === 'eway') { const j = await M.run<unknown>(u, co, c => (k === 'irn' ? EI.irnJson(c, p.id) : EI.ewayJson(c, p.id))); return send(r, `${k}-${p.id.slice(0, 8)}.json`, 'application/json', JSON.stringify(k === 'irn' ? [j] : j, null, 1)) } if (k === 'epay') return send(r, `payments-${today()}.csv`, 'text/csv', await M.run(u, co, c => T.payFile(c, String(p.ids ?? '').split(','))))
    if (k === 'tally') { const x = await M.run(u, co, c => TL.exportXml(c, p.what, p.from || '2000-01-01', p.to || today())); return send(r, `tally-${p.what}.xml`, 'application/xml', x.xml) } throw new Fail('Not found', 404)
  }
  @Get('users') users(@Req() q: Request) { return act(q, T.users) }
  @Post('users') saveUser(@Req() q: Request, @Body() b: Row) { return act(q, async c => { await T.saveUser(c, b); return { ok: true } }) }
  @Get('roles') async roles(@Req() q: Request) { const [u] = await who(q); needAdmin(u); return db.q('select name,perms,system from roles order by system desc,name') }
  @Post('roles') role(@Req() q: Request, @Body() b: Row) { return act(q, async c => { await T.saveRole(c, b); return { ok: true } }) }
  @Delete('roles/:name') dropRole(@Req() q: Request, @Param('name') n: string) { return act(q, async c => { await T.dropRole(c, n); return { ok: true } }) }
  @Get('tasks') tasks(@Req() q: Request, @Query('all') all: string) { return act(q, c => T.myTasks(c, all === '1')) }
  @Post('tasks/:id/done') done(@Req() q: Request, @Param('id') id: string) { return act(q, async c => { await T.finishTask(c, id); return { ok: true } }) }
  @Get('approvals') approvals(@Req() q: Request) { return act(q, T.approvals) }
  @Get('notifications') async notes(@Req() q: Request) { return act(q, T.notifications) }
  @Post('notifications/read') read(@Req() q: Request, @Body() b: Row) { return act(q, async c => { await T.readAll(c, b.id); return { ok: true } }) }
  @Get('reorder') reorder(@Req() q: Request) { return act(q, c => { need(c.user, 17, 'view'); return T.reorder(c) }) }
  @Post('reorder') order(@Req() q: Request, @Body() b: Row) { return act(q, c => E.save(c, 'purchase_indent', null, { priority: 'Normal', status: 'Open', reason: 'Smart reorder', items: (b.items ?? []).map((x: Row) => ({ item_id: x.item_id, description: x.item, qty: x.order, uom: x.uom })) })) }
  @Get('quotes') quotes(@Req() q: Request, @Query('rfq') id: string) { return act(q, c => T.quotes(c, id)) }
  @Post('quotes/:id') pick(@Req() q: Request, @Param('id') id: string) { return act(q, async c => { await T.pickQuote(c, id); return { ok: true } }) }
  @Get('leads') leads(@Req() q: Request) { return act(q, T.leadBoard) }
  @Post('leads') assign(@Req() q: Request, @Body() b: Row) { return act(q, async c => ({ n: await T.assignLeads(c, b.ids, b.to) })) }
  @Get('customer/:id') c360(@Req() q: Request, @Param('id') id: string) { return act(q, c => T.customer360(c, id)) }
  @Get('year/:fy') year(@Req() q: Request, @Param('fy') fy: string) { return act(q, async c => ({ ...(await T.yearCheck(c, fy)), years: await T.years(c), series: await T.series(c, fy) })) }
  @Post('year/:what') yact(@Req() q: Request, @Param('what') w: string, @Body() b: Row) { return act(q, async c => (w === 'close' ? { next: await T.closeYear(c, b.fy, !!b.lock) } : w === 'lock' ? (await T.lockYear(c, b.id, !!b.locked), { ok: true }) : w === 'series' ? (await T.setSeries(c, b.fy, b.doctype, +b.next), { ok: true }) : w === 'split' ? T.split(c, b.date, b.name) : Promise.reject(new Fail('Not found', 404)))) }
  @Get('bank/:id') bank(@Req() q: Request, @Param('id') id: string, @Query('to') to: string) { return act(q, c => T.bankRec(c, id, to || today())) }
  @Post('bank/:id/clear') clear(@Req() q: Request, @Param('id') id: string, @Body() b: Row) { return act(q, async c => { await T.clear(c, id, b.marks ?? []); return { ok: true } }) }
  @Post('bank/:id/match') match(@Req() q: Request, @Param('id') id: string) { return act(q, c => { need(c.user, 22, 'edit'); return T.autoMatch(c, id) }) }
  @Post('bank/:id/statement') async stmt(@Req() q: Request, @Param('id') id: string) { const rows = await X.sheet(raw(q)); return act(q, c => T.statement(c, id, rows)) }
  @Get('payable') payable(@Req() q: Request) { return act(q, T.payable) }
  @Get('gstr2b/:period') g2(@Req() q: Request, @Param('period') p: string) { return act(q, c => T.match2b(c, p)) }
  @Post('gstr2b/:period') async g2up(@Req() q: Request, @Param('period') p: string, @Query('name') n: string) { const f = raw(q); return act(q, async c => ({ n: await T.load2b(c, p, String(n), f) })) }
  @Post('restore') async restore(@Req() q: Request, @Query('word') w: string) { const [u] = await who(q); return T.restore(u, raw(q), w) }
  @Get('edocs') edocs(@Req() q: Request, @Query() p: Row) { return act(q, async c => { need(c.user, 10, 'view'); const s = await setting(c.t, c.company, 'e_invoice_e_way_bill_settings'); return { gsp: s.mode === 'GSP API' && !!s.gsp_url, limit: +s.eway_limit || 50000, rows: (await c.t.q("select id,doctype,no,date::text date,title,amount::float8 amount,data->>'gstin' gstin,data->>'irn' irn,data->>'ack_no' ack,data->>'eway_no' eway,data->>'eway_valid' valid,data->>'_irn_cancelled' irn_off,data->>'_irn_at' irn_at from records where company_id=$1 and status='submitted' and doctype=any($2::text[]) and date>=$3 order by date desc,no desc limit 300", [c.company, EI.EDOCS, p.from || '2000-01-01'])).map(r => ({ ...r, type: DOCS[r.doctype].title })) } }) }
  @Post('edocs/:id/:what') async edo(@Req() q: Request, @Param('id') id: string, @Param('what') w: string, @Body() b: Row) { const [u, co] = await who(q); if (w === 'irn' || w === 'eway') return EI.generate(u, co, id, w); if (w === 'enter') return M.run(u, co, async c => { await EI.enterNumber(c, id, b); return { ok: true } }); if (w === 'cancel') { await EI.cancelIrn(u, co, id, String(b.reason ?? ''), !!b.done); return { ok: true } } throw new Fail('Not found', 404) }
  @Get('tally/map') async tmap(@Req() q: Request) { return act(q, async c => { need(c.user, 4, 'view'); const m = await TL.mapping(c.t), ids = Object.values(m.ledgers); return { ...m, columnsKnown: TL.COLUMNS, labels: ids.length ? Object.fromEntries((await c.t.q('select id,title from records where id=any($1::uuid[])', [ids])).map(r => [r.id, r.title])) : {} } }) }
  @Post('tally/map') smap(@Req() q: Request, @Body() b: Row) { return act(q, async c => { await TL.saveMapping(c, b); return { ok: true } }) }
  @Post('tally/import/:mode') async timp(@Req() q: Request, @Param('mode') mode: string, @Query() p: Row) { const [u, co] = await who(q); need(u, 4, 'edit'); const f = p.pull ? await TL.pull(...TL.PULLS.masters) : raw(q), name = String(p.name ?? 'Tally bridge'), pack = /\.xlsx$/i.test(name) ? await TL.fromExcel(mode === 'auto' || mode === 'validate' ? 'ledgers' : mode, f, (await TL.mapping(db)).columns) : TL.fromXml(f); return TL.importPack(u, co, mode, pack, { dry: mode === 'validate' || p.dry === '1', date: p.date, file: name }) }
  @Post('tally/compare/:kind') async tcmp(@Req() q: Request, @Param('kind') k: string, @Query() p: Row) { const [u] = await who(q); need(u, 4, 'view'); const f = p.pull ? await TL.pull(...(TL.PULLS[k] ?? TL.PULLS.tb)) : raw(q); const rows = await TL.readCompare(k, String(p.name ?? 'x.xml'), f); return act(q, c => TL.compare(c, k, rows, p.to || today())) }
}

@Controller('api')
export class TalkApi {
  @Get('outbox') out(@Req() q: Request, @Query('status') s: string) { return act(q, async c => { need(c.user, 28, 'view'); return c.t.q("select o.*,u.name by,d.name decided,r.no,r.doctype from outbox o left join users u on u.id=o.created_by left join users d on d.id=o.decided_by left join records r on r.id=coalesce(o.attach_record_id,o.record_id) where (o.company_id is null or o.company_id=$1) and ($2='' or o.status=any(string_to_array($2,','))) order by o.created_at desc limit 300", [c.company, s ?? 'waiting,failed']) }) }
  @Post('outbox') compose(@Req() q: Request, @Body() b: Row) { return act(q, async c => { need(c.user, 28, 'edit'); if (!String(b.body ?? '').trim()) throw new Fail('Write a message'); return { id: await M.queue(c, { channel: b.channel === 'WhatsApp' ? 'WhatsApp' : 'Email', to: b.to, name: b.name, subject: b.subject, body: b.body, params: b.inbox ? ['inbox:' + b.inbox] : undefined }) } }) }
  @Post('outbox/:id/:what') async decide(@Req() q: Request, @Param('id') id: string, @Param('what') w: string, @Body() b: Row) { const [u, co] = await who(q); return M.decide(u, co, id, w === 'approve', b) }
  @Get('inbox') inbox(@Req() q: Request, @Query() p: Row) { return act(q, async c => { need(c.user, 28, 'view'); return c.t.q("select i.*,p.title party,p.doctype party_type,r.no record_no,r.doctype record_type from inbox i left join records p on p.id=i.party_id left join records r on r.id=i.record_id where ($1='' or channel=$1) and ($2='' or class=$2) order by at desc limit 200", [p.channel ?? '', p.cls ?? '']) }) }
  @Post('inbox/:id/:what') async box(@Req() q: Request, @Param('id') id: string, @Param('what') w: string, @Body() b: Row) {
    const [u, co] = await who(q); need(u, 28, 'edit'); if (w === 'classify') return AI.classify(id, !!b.draft); if (w === 'draft') { await M.saveDraft(id, String(b.body ?? '')); return { ok: true } } if (w === 'enquiry') return AI.toEnquiry(u, co, id)
    if (w === 'link') { await M.run(u, co, async c => { const r = await E.get(c, b.party_id); if (!['customer', 'supplier', 'lead'].includes(r.doctype)) throw new Fail('Choose a customer, supplier or lead'); const i = await c.t.one('update inbox set party_id=$2 where id=$1 returning from_addr', [id, r.id]); if (i) await c.t.q('update inbox set party_id=$2 where from_addr=$1 and party_id is null', [i.from_addr, r.id]) }); return { ok: true } }
    if (w === 'reply') return M.run(u, co, async c => { const i = await c.t.one('select * from inbox where id=$1', [id]); if (!i) throw new Fail('Not found', 404); return { id: await M.queue(c, { channel: i.channel === 'Gmail' ? 'Email' : 'WhatsApp', to: i.from_addr, name: i.from_name, subject: i.subject && (/^re:/i.test(i.subject) ? i.subject : 'Re: ' + i.subject), body: String(b.body ?? i.draft ?? ''), params: ['inbox:' + id], source: 'reply' }) } }); throw new Fail('Not found', 404)
  }
  @Post('ai/ask') async ask(@Req() q: Request, @Body() b: Row) { const [u, co] = await who(q); limit('ai:' + u.id, 20, 6e4); need(u, b.mode === 'erp' ? 'ask_the_erp' : 1, 'view'); return { answer: await AI.ask(u, co, b.mode === 'erp' ? 'erp' : 'office', Array.isArray(b.messages) ? b.messages : []) } }
  @Post('ai/draft') async draft(@Req() q: Request, @Body() b: Row) { const [u, co] = await who(q); limit('ai:' + u.id, 20, 6e4); need(u, 28, 'edit'); return { text: await AI.draft(u, co, String(b.kind ?? 'Letter'), String(b.about ?? ''), b.record || undefined) } }
  @Post('ai/task') async task(@Req() q: Request, @Body() b: Row) { const [u, co] = await who(q); limit('ai:' + u.id, 20, 6e4); need(u, 'meeting_task', 'edit'); return AI.assignTask(u, co, String(b.text ?? '')) }
  @Post('ai/ocr') async ocr(@Req() q: Request, @Query('mime') m: string) { const [u, co] = await who(q); limit('ai:' + u.id, 20, 6e4); return AI.ocr(u, co, m, raw(q).toString('base64')) }
  @Get('oauth/:k') async oauth(@Req() q: Request, @Res() r: Response, @Param('k') k: string, @Query() p: Row) { if (k !== 'google' && k !== 'ms') throw new Fail('Not found', 404); const [u] = await who(q); let msg = 'connected'; try { if (p.error) throw new Fail(String(p.error).slice(0, 100)); await M.oauthDone(k, u, String(p.code ?? ''), String(p.state ?? '')) } catch (e: any) { msg = e.message } r.redirect(`/s/${k === 'google' ? 'gmail_connect' : 'outlook_microsoft_365'}?done=${encodeURIComponent(msg)}`) }
  @Get('hooks/whatsapp') async verify(@Query() p: Row, @Res() r: Response) { const s = await setting(db, NIL, 'business_number_setup'); if (s.verify_token && p['hub.verify_token'] === s.verify_token) r.type('text').send(String(p['hub.challenge'])); else r.status(403).end() }
  @Post('hooks/whatsapp') async hook(@Req() q: Request, @Body() b: Row) { await M.waHook((q as any).rawBody ?? Buffer.alloc(0), q.headers['x-hub-signature-256'] as string, b); return { ok: true } }
  /** For n8n and website forms: header x-api-key, body {external_id,name,phone,email,city,state,requirement,source}. */
  @Post('hooks/lead') async lead(@Req() q: Request, @Body() b: Row) { limit('hook:' + q.ip, 60, 6e4); const k = (await setting(db, NIL, 'api_key_management')).inbound_key, h = (s: string) => createHash('sha256').update(s).digest(); if (!k || !timingSafeEqual(h(k), h(String(q.headers['x-api-key'] ?? '')))) throw new Fail('Wrong key', 401); if (!b.name && !b.phone) throw new Fail('name or phone is needed'); const co = (await db.one("select id from records where doctype='company_profile' and status='active' order by created_at limit 1"))!.id; return { added: await M.addLead(co, { ...b, source: DOCS.lead.fields.find(f => f.key === 'source')!.options!.includes(b.source) ? b.source : 'Website', external_id: 'API-' + String(b.external_id ?? `${b.phone}-${today()}`).slice(0, 80) }) } }
  @Get('portal/:what') portal(@Req() q: Request, @Param('what') w: string, @Query('customer') k: string) { return act(q, async c => PT.portal(c, w, await PT.who(c, k)), { portal: true }) }
  @Post('portal/ticket') ticket(@Req() q: Request, @Body() b: Row) { return act(q, async c => { if (c.user.role !== 'Customer') throw new Fail('Staff create tickets under Service Ticket'); return PT.raise(c, await PT.who(c), b) }, { portal: true }) }
  @Get('portal/print/:id') async pprint(@Req() q: Request, @Res() r: Response, @Param('id') id: string, @Query('customer') k: string) { const h = await act(q, async c => { await PT.mayPrint(c, id, await PT.who(c, k)); return P.html({ ...c, user: { ...c.user, role: 'Admin' } }, id) }, { portal: true }); send(r, h.name + '.pdf', 'application/pdf', await P.toPdf(h.html), true) }
  @Get('portal/file/:id') async pfile(@Req() q: Request, @Res() r: Response, @Param('id') id: string, @Query('customer') k: string) { const f = await act(q, async c => { const list = (await PT.portal(c, 'certificates', await PT.who(c, k))) as Row[]; if (!list.some(x => x.file === id)) throw new Fail('Not found', 404); return c.t.one('select * from attachments where id=$1', [id]) }, { portal: true }); send(r, f!.name, f!.mime, f!.content, /^(application\/pdf|image\/(png|jpeg|webp))$/.test(f!.mime)) }
}

