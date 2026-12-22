import { DOCS, ALIAS, VLINK } from '../../shared/docs.ts'
import { calc, docTotal, n, r2, validate, type Row } from '../../shared/calc.ts'
import type { DocDef, Field } from '../../shared/dsl.ts'
import { Fail, NIL, addDays, can, features, fyOf, isAdmin, need, setting, today, type Ctx, type User } from './core.ts'
import { post, unpost, sys, BILLS_SQL, type Rec } from './posting.ts'
import { afterCancel, afterSave, afterSubmit, beforeSubmit, events } from './hooks.ts'
import { runLoader } from './loaders.ts'
import type { Q } from './db.ts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const COLS = "id,doctype,company_id,no,date::text date,fy,title,party_id,amount::float8 amount,status,data,rev,created_at,updated_at"
export const defOf = (k: string): DocDef => { const d = DOCS[ALIAS[k]?.doc ?? k]; if (!d) throw new Fail('Unknown document type ' + k, 404); return d }
const companyFor = (def: DocDef, c: Ctx) => (def.kind === 'master' && !def.scoped ? null : c.company)

export async function get(c: Ctx, id: string, doctype?: string): Promise<Rec> {
  if (!UUID.test(id)) throw new Fail('Not found', 404)
  const r = await c.t.one(`select ${COLS} from records where id=$1`, [id])
  if (!r || (doctype && r.doctype !== doctype) || (r.company_id && r.company_id !== c.company)) throw new Fail('Not found', 404)
  need(c.user, r.doctype, 'view')
  return r
}
/** Titles for every linked id inside a record, so screens never show raw ids. */
export async function labels(t: Q, rows: Row[], def: DocDef): Promise<Record<string, string>> {
  const ids = new Set<string>(); const take = (fs: Field[], r: Row) => fs.forEach(f => f.type === 'link' && UUID.test(r?.[f.key] ?? '') && ids.add(r[f.key]))
  for (const r of rows) { take(def.fields, r); for (const l of def.lines) for (const x of r[l.key] ?? []) take(l.fields, x) }
  if (!ids.size) return {}
  return Object.fromEntries((await t.q('select id, title, no from records where id=any($1::uuid[])', [[...ids]])).map(r => [r.id, r.no && r.no !== r.title ? `${r.no}${r.title && r.title !== r.no ? ' · ' + r.title : ''}` : r.title]))
}

export async function checkPeriod(c: Ctx, date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '') || Number.isNaN(Date.parse(date))) throw new Fail('Enter a valid date')
  const y = await c.t.one("select title, data from records where doctype='create_financial_year' and company_id=$1 and data->>'start'<=$2 and data->>'end'>=$2", [c.company, date])
  if (!y) throw new Fail(`No financial year is open for ${date.split('-').reverse().join('-')}. Create it under Financial Year.`)
  if (y.data.locked) throw new Fail(`Financial year ${y.title} is locked`)
}
async function nextNo(c: Ctx, def: DocDef, fy: string) {
  const s = (await c.t.one("select data from records where doctype='number_series' and company_id=$1 and data->>'doctype'=$2 and status='active' order by created_at desc limit 1", [c.company, def.key]))?.data
  const r = await c.t.one('insert into counters(company_id,doctype,fy,next) values ($1,$2,$3,$4) on conflict (company_id,doctype,fy) do update set next=counters.next+1 returning next', [c.company, def.key, fy, Math.max(1, n(s?.start) || 1)])
  const no = `${s?.prefix ?? def.prefix}/${fy.slice(2)}/${String(r!.next).padStart(n(s?.padding) || 4, '0')}`
  if (/invoice|credit_note|debit_note/.test(def.key) && no.length > 16) throw new Fail(`Invoice number ${no} is longer than the 16 characters GST allows. Shorten the prefix in Number Series.`)
  return no
}
const PARTY = ['customer_id', 'supplier_id', 'party_id', 'employee_id', 'transporter_id']
function clean(def: DocDef, d: Row): Row {
  const out: Row = {}
  const pick = (fs: Field[], src: Row, dst: Row) => { for (const f of fs) { let v = src?.[f.key]; if (v === undefined || v === null || v === '') continue
    if (f.type === 'num' || f.type === 'money') v = typeof v === 'string' ? (v.trim() === '' ? undefined : Number(v.replace(/,/g, ''))) : v
    else if (f.type === 'bool') v = v === true || v === 'true'
    else if (f.type === 'gstin' || f.type === 'pan' || f.type === 'ifsc') v = String(v).trim().toUpperCase()
    else if (f.type === 'link') { if (!UUID.test(String(v))) throw new Fail(`${f.label}: choose a value from the list`) }
    else v = String(v).trim()
    dst[f.key] = v } }
  pick(def.fields, d, out)
  for (const l of def.lines) out[l.key] = (Array.isArray(d[l.key]) ? d[l.key] : []).slice(0, 5000).map((x: Row) => { const y: Row = {}; pick(l.fields, x, y); return y }).filter((x: Row) => Object.keys(x).length)
  return out
}
async function prepare(c: Ctx, def: DocDef, raw: Row, prev?: Rec): Promise<Row> {
  let d = clean(def, raw)
  // Read-only fields can only be changed by the server: keep what is stored.
  for (const f of def.fields) if (f.ro) { if (prev?.data[f.key] !== undefined) d[f.key] = prev.data[f.key]; else if (!['num', 'money'].includes(f.type) || !def.load) delete d[f.key] }
  for (const [k, v] of Object.entries(prev?.data ?? {})) if (k.startsWith('_')) d[k] = v
  if (d.tds_id) { const t = (await c.t.one('select data from records where id=$1', [d.tds_id]))?.data; const p = d.supplier_id && (await c.t.one('select data from records where id=$1', [d.supplier_id]))?.data; d.tds_rate = p && !p.pan && n(t?.rate_no_pan) ? n(t.rate_no_pan) : n(t?.rate) }
  if (d.tcs_id) d.tcs_rate = n((await c.t.one('select data from records where id=$1', [d.tcs_id]))?.data.rate)
  if (def.tax && !d.pos) { const p = d.customer_id || d.supplier_id; if (p) d.pos = (await c.t.one('select data from records where id=$1', [p]))?.data.state }
  const co = (await c.t.one('select data from records where id=$1', [c.company]))?.data
  return calc(def.key, d, co?.state)
}
/** Checks every link points at a real record of the right type that this company may use. */
async function writeLinks(c: Ctx, id: string, def: DocDef, d: Row) {
  const want: [string, string, string[]][] = []
  const take = (fs: Field[], r: Row, p = '') => fs.forEach(f => f.type === 'link' && r[f.key] && want.push([r[f.key], p + f.key, VLINK[f.link!] ?? [f.link!]]))
  take(def.fields, d); for (const l of def.lines) for (const x of d[l.key] ?? []) take(l.fields, x, l.key + '.')
  await c.t.q('delete from links where from_id=$1', [id])
  if (!want.length) return
  const rows = new Map((await c.t.q('select id,doctype,company_id,status,title,no from records where id=any($1::uuid[])', [[...new Set(want.map(w => w[0]))]])).map(r => [r.id, r]))
  for (const [to, field, types] of want) {
    const r = rows.get(to); if (!r || !types.includes(r.doctype) || (r.company_id && r.company_id !== c.company)) throw new Fail(`${field}: linked record was not found`)
    if (r.status === 'cancelled') throw new Fail(`${r.no ?? r.title} is cancelled and cannot be linked`)
  }
  const uniq = [...new Map(want.map(w => [w[0] + w[1], w])).values()]
  await c.t.q('insert into links(from_id,to_id,field) select $1, x.a::uuid, x.b from unnest($2::text[],$3::text[]) as x(a,b) on conflict do nothing', [id, uniq.map(w => w[0]), uniq.map(w => w[1])])
}
const titleOf = (def: DocDef, d: Row, party?: string) => String((def.fields.find(f => f.key === def.titleField)?.type !== 'link' && d[def.titleField]) || party || d.subject || d.narration || d.description || '').slice(0, 300)

export async function save(c: Ctx, doctype: string, id: string | null, input: Row, internal = false): Promise<Rec> {
  const def = defOf(doctype); if (!internal) need(c.user, def.key, 'edit')
  const prev = id ? await get(c, id, def.key) : undefined
  if (prev) {
    if (input._rev !== undefined && +input._rev !== prev.rev) throw new Fail('Someone else changed this record. Reload to see the latest version.', 409)
    if (['submitted', 'cancelled', 'pending'].includes(prev.status)) throw new Fail(`This document is ${prev.status} and cannot be edited`)
    if (prev.data.locked) throw new Fail('This financial year is locked')
  }
  if (def.key === 'company_profile' && !isAdmin(c.user)) throw new Fail('Only an administrator can change the company profile', 403)
  const date = def.kind === 'master' ? null : String(input.date || prev?.date || today())
  if (date) { await checkPeriod(c, date); if (prev && prev.date !== date) await checkPeriod(c, prev.date) }
  const d = await prepare(c, def, { ...ALIAS[doctype]?.where, ...input }, prev)
  const errs = validate(def.key, d, await features(c.t, c.company)); if (errs.length) throw new Fail(errs[0].message, 422, { errors: errs })
  if (def.kind === 'master') { const dup = await c.t.one(`select 1 from records where doctype=$1 and lower(title)=lower($2) and id<>$3 and status='active' and (company_id is null or company_id=$4)`, [def.key, titleOf(def, d), id ?? NIL, c.company]); if (dup && !['number_series', 'print_templates', 'approval_rules', 'forex_rates', 'contact_persons'].includes(def.key)) throw new Fail(`${def.title} "${titleOf(def, d)}" already exists`) }
  const pid = PARTY.map(k => d[k]).find(Boolean) ?? null
  const pname = pid ? (await c.t.one('select title from records where id=$1', [pid]))?.title : undefined
  const fy = date ? fyOf(date) : null, amount = r2(docTotal(def, d)), ttl = titleOf(def, d, pname)
  let rec: Rec
  if (prev) {
    if (prev.no && prev.fy !== fy) throw new Fail('Date cannot move to another financial year once a number is given')
    rec = (await c.t.one(`update records set date=$2,fy=$3,title=$4,party_id=$5,amount=$6,data=$7::jsonb,rev=rev+1,updated_by=$8,updated_at=now() where id=$1 returning ${COLS}`, [id, date, fy, ttl, pid, amount, JSON.stringify(d), c.user.id || null]))!
  } else {
    const no = def.kind === 'entry' && def.prefix ? await nextNo(c, def, fy!) : null
    rec = (await c.t.one(`insert into records(doctype,company_id,no,date,fy,title,party_id,amount,status,data,created_by,updated_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$11) returning ${COLS}`, [def.key, companyFor(def, c), no, date, fy, ttl, pid, amount, def.kind === 'doc' ? 'draft' : 'active', JSON.stringify(d), c.user.id || null]))!
  }
  await writeLinks(c, rec.id, def, d)
  if (def.kind === 'entry' && def.gl) { await unpost(c.t, rec.id); await post(c.t, rec) }
  await afterSave(c, rec, prev)
  return rec
}
/** Server-side change of a few fields on any record (status, IRN, warranty dates ...). Always lands in the edit log. */
export async function patch(c: Ctx, id: string, p: Row): Promise<void> {
  await c.t.q("update records set data=data || $2::jsonb, rev=rev+1, updated_by=$3, updated_at=now() where id=$1", [id, JSON.stringify(p), c.user.id || null])
}
/** Workflow fields a person may still move after the document is submitted. */
const LIVE = ['outcome', 'lost_id', 'stage', 'status']
export async function patchLive(c: Ctx, id: string, p: Row) {
  const r = await get(c, id); need(c.user, r.doctype, 'edit'); const def = DOCS[r.doctype]
  if (r.status === 'cancelled') throw new Fail('This document is cancelled')
  const ok: Row = {}
  for (const [k, v] of Object.entries(p)) { const f = def.fields.find(x => x.key === k); if (!f || f.ro || !LIVE.includes(k)) throw new Fail(`${f?.label ?? k} cannot be changed here`); if (f.options && !f.options.includes(String(v))) throw new Fail('Unknown option'); if (f.link && v && !(await c.t.one('select 1 from records where id=$1 and doctype=$2', [v, f.link]))) throw new Fail('Not found'); ok[k] = v }
  await patch(c, id, ok); const now = await get(c, id); if (def.kind !== 'doc') await afterSave(c, now, r); return now
}

export async function submit(c: Ctx, id: string, approving = false): Promise<{ rec: Rec; warnings: string[]; pending?: string }> {
  await c.t.one('select id from records where id=$1 for update', [id])
  const r = await get(c, id), def = DOCS[r.doctype]
  if (def.kind !== 'doc') throw new Fail('This record does not need submitting')
  if (r.status !== (approving ? 'pending' : 'draft')) throw new Fail(`This document is already ${r.status}`)
  if (!approving) need(c.user, r.doctype, 'edit')
  await checkPeriod(c, r.date)
  const errs = validate(def.key, r.data, await features(c.t, c.company)); if (errs.length) throw new Fail(errs[0].message, 422, { errors: errs })
  const rule = await ruleFor(c, r)
  if (approving) { if (!(isAdmin(c.user) || (rule && c.user.role === rule.role) || (!rule && can(c.user, r.doctype, 'full')))) throw new Fail(`Only ${rule?.role ?? 'an approver'} can approve this`, 403) }
  else if ((rule && c.user.role !== rule.role && !isAdmin(c.user)) || !can(c.user, r.doctype, 'full')) {
    const role = rule?.role ?? 'Admin'
    await c.t.q("update records set status='pending', rev=rev+1, updated_by=$2, updated_at=now() where id=$1", [id, c.user.id || null])
    return { rec: await get(c, id), warnings: [], pending: `Sent to ${role} for approval` }
  }
  const warnings = await beforeSubmit(c, r)
  if (def.fields.some(f => f.key === 'due_date') && !r.data.due_date && n(r.data.credit_days)) await patch(c, id, { due_date: addDays(r.data.bill_date || r.date, n(r.data.credit_days)) })
  const no = r.no ?? (await nextNo(c, def, r.fy))
  const party = def.titleField && DOCS[r.doctype].fields.find(f => f.key === def.titleField)?.type !== 'link' ? r.title : r.title || no
  const rec = (await c.t.one(`update records set status='submitted', no=$2, title=$3, rev=rev+1, updated_by=$4, updated_at=now() where id=$1 returning ${COLS}`, [id, no, party, c.user.id || null]))!
  warnings.push(...(await post(c.t, rec)))
  await afterSubmit(c, rec)
  if (approving) events.push({ event: 'approved', rec })
  return { rec: await get(c, id), warnings }
}
async function ruleFor(c: Ctx, r: Rec) {
  const rules = await c.t.q("select data from records where doctype='approval_rules' and status='active' and data->>'doctype'=$1 and coalesce((data->>'active')::boolean,true)", [r.doctype])
  return rules.map(x => x.data).filter(x => r.amount >= n(x.min_amount)).sort((a, b) => n(b.min_amount) - n(a.min_amount))[0]
}
export async function reject(c: Ctx, id: string, why: string) {
  const r = await get(c, id); if (r.status !== 'pending') throw new Fail('This document is not waiting for approval')
  const rule = await ruleFor(c, r); if (!(isAdmin(c.user) || c.user.role === rule?.role || (!rule && can(c.user, r.doctype, 'full')))) throw new Fail('You cannot reject this', 403)
  await c.t.q("update records set status='draft', data=data||$2::jsonb, rev=rev+1, updated_by=$3, updated_at=now() where id=$1", [id, JSON.stringify({ _rejected: `${c.user.name}: ${String(why ?? '').slice(0, 500)}` }), c.user.id || null])
}
export async function cancel(c: Ctx, id: string, reason: string) {
  await c.t.one('select id from records where id=$1 for update', [id])
  const r = await get(c, id); need(c.user, r.doctype, 'full')
  if (r.status !== 'submitted') throw new Fail('Only a submitted document can be cancelled')
  if (!reason?.trim()) throw new Fail('Give a reason for cancelling')
  await checkPeriod(c, r.date)
  if (r.data.irn && !r.data._irn_cancelled) throw new Fail('This invoice has an IRN. Cancel the IRN first (allowed within 24 hours), or issue a credit note.')
  const down = await c.t.q("select r.no, r.doctype from links l join records r on r.id=l.from_id where l.to_id=$1 and r.status='submitted'", [id])
  if (down.length) throw new Fail(`Cancel these first: ${down.map(x => x.no ?? DOCS[x.doctype]?.title).slice(0, 5).join(', ')}`)
  if (r.no) { const used = await c.t.one("select r.no from gl g join records r on r.id=g.record_id where g.company_id=$1 and g.bill_ref=$2 and g.record_id<>$3 limit 1", [c.company, r.no, id]); if (used) throw new Fail(`${r.no} is already adjusted in ${used.no}. Cancel that first.`) }
  await unpost(c.t, id)
  await c.t.q("update records set status='cancelled', data=data||$2::jsonb, rev=rev+1, updated_by=$3, updated_at=now() where id=$1", [id, JSON.stringify({ _cancel_reason: reason.trim().slice(0, 500) }), c.user.id || null])
  await afterCancel(c, r)
  return get(c, id)
}
export async function remove(c: Ctx, id: string) {
  const r = await get(c, id), def = DOCS[r.doctype]; need(c.user, r.doctype, def.kind === 'doc' ? 'edit' : 'full')
  if (def.kind === 'doc' && r.status !== 'draft') throw new Fail('Only drafts can be deleted. Submitted documents are cancelled instead.')
  if (r.data.code && ['ledgers', 'ledger_groups', 'godown'].includes(r.doctype) && !def.fields.find(f => f.key === 'code' && !f.ro)) throw new Fail('This is a system record and cannot be deleted')
  if (r.doctype === 'godown' && r.data.code) throw new Fail('This is a system godown and cannot be deleted')
  if (r.doctype === 'company_profile' || r.data.locked) throw new Fail('This record cannot be deleted')
  const used = await c.t.one('select r.no, r.title, r.doctype from links l join records r on r.id=l.from_id where l.to_id=$1 limit 1', [id])
  if (used) throw new Fail(`It is used in ${DOCS[used.doctype]?.title} ${used.no ?? used.title}, so it cannot be deleted`)
  if (def.kind !== 'master' && r.date) await checkPeriod(c, r.date)
  if (await c.t.one('select 1 from gl where ledger_id=$1 limit 1', [id])) throw new Fail('This ledger has entries and cannot be deleted')
  await unpost(c.t, id); await c.t.q('delete from records where id=$1', [id])
}

// ---------- lists & lookups ----------
export interface ListOpts { q?: string; status?: string; where?: Record<string, string>; from?: string; to?: string; page?: number; size?: number; sort?: string }
export async function list(c: Ctx, doctype: string, o: ListOpts) {
  const def = defOf(doctype); need(c.user, doctype, 'view')
  const p: unknown[] = [def.key, c.company]; const w = ['doctype=$1', '(company_id is null or company_id=$2)']
  const add = (s: string, v: unknown) => { p.push(v); w.push(s.replace('?', '$' + p.length)) }
  for (const [k, v] of Object.entries({ ...ALIAS[doctype]?.where, ...o.where })) if (def.fields.some(f => f.key === k) && v !== '') { p.push(k, String(v)); w.push(`data->>$${p.length - 1}=$${p.length}`) }
  if (o.status) add('status=?', o.status)
  if (o.from && def.kind !== 'master') add('date>=?::date', o.from)
  if (o.to && def.kind !== 'master') add('date<=?::date', o.to)
  if (o.q?.trim()) { p.push('%' + o.q.trim().replace(/[%_\\]/g, '\\$&') + '%'); const i = p.length; w.push(`(title ilike $${i} or no ilike $${i} or data::text ilike $${i} or party_id in (select id from records where title ilike $${i}))`) }
  const size = Math.min(500, Math.max(1, o.size || 50)), off = Math.max(0, (o.page || 1) - 1) * size, W = w.join(' and ')
  const rows = await c.t.q(`select ${COLS} from records where ${W} order by ${def.kind === 'master' ? 'lower(title)' : 'date desc, created_at desc'} limit ${size} offset ${off}`, p)
  const total = (await c.t.one(`select count(*)::int n from records where ${W}`, p))!.n
  return { rows, total, labels: await labels(c.t, rows.map(r => r.data), def) }
}
/** Link picker. Returns only id, label and the fields the target declares as fillable, so it never leaks a whole master. */
export async function lookup(c: Ctx, target: string, q: string, ctx: Row = {}) {
  const types = VLINK[target] ?? [target]; if (!types.every(t => DOCS[t])) throw new Fail('Unknown list', 404)
  const p: unknown[] = [types, c.company, '%' + (q ?? '').trim().replace(/[%_\\]/g, '\\$&') + '%']
  let extra = ''
  if (target === 'cash_bank') extra = " and (doctype='bank' or data->>'group_id' in (select id::text from records where doctype='ledger_groups' and data->>'code' in ('cash','bank','bank_od')))"
  if (ctx.customer_id && types.length === 1 && DOCS[target].fields.some(f => f.key === 'customer_id')) { p.push(ctx.customer_id); extra += ` and (data->>'customer_id' is null or data->>'customer_id'=$${p.length})` }
  if (ctx.supplier_id && types.length === 1 && DOCS[target].fields.some(f => f.key === 'supplier_id')) { p.push(ctx.supplier_id); extra += ` and (data->>'supplier_id' is null or data->>'supplier_id'=$${p.length})` }
  const rows = await c.t.q(`select r.id,r.doctype,r.no,r.title,r.amount::float8 amount,r.status,r.date::text date, r.data->>'code' code, r.data->>'gstin' gstin from records r where doctype=any($1::text[]) and (company_id is null or company_id=$2) and status in ('active','submitted') and (title ilike $3 or no ilike $3 or data->>'code' ilike $3 or data->>'gstin' ilike $3)${extra} order by (doctype='ledgers') desc, ${DOCS[types[0]].kind === 'master' ? 'lower(title)' : 'date desc'} limit 30`, p)
  return rows.map(r => ({ id: r.id, label: r.no && r.no !== r.title ? `${r.no}${r.title ? ' · ' + r.title : ''}` : r.title, hint: types.length > 1 ? DOCS[r.doctype].title : [r.code, r.gstin, r.date && r.no ? r.date.split('-').reverse().join('-') : ''].filter(Boolean).join(' · ') }))
}
/** Values that should fill the form after a link is chosen: single entry, no retyping. */
export async function fillFrom(c: Ctx, doctype: string, field: string, id: string, current: Row): Promise<Row> {
  const def = defOf(doctype); const [lk, fk] = field.includes('.') ? field.split('.') : [null, field]
  const f = (lk ? def.lines.find(l => l.key === lk)?.fields : def.fields)?.find(x => x.key === fk); if (!f?.link) throw new Fail('Not a link field')
  const src = await c.t.one(`select ${COLS} from records where id=$1 and doctype=any($2::text[]) and (company_id is null or company_id=$3)`, [id, VLINK[f.link] ?? [f.link], c.company]); if (!src) throw new Fail('Not found', 404)
  const sd = DOCS[src.doctype]
  if (sd.kind !== 'master' && !sd.fill) return can(c.user, src.doctype, 'view') ? mapTo(c, src, def.key) : {}
  const out: Row = {}; const target = lk ? def.lines.find(l => l.key === lk)!.fields : def.fields
  for (const [to, from] of Object.entries(sd.fill ?? {})) if ((target.some(x => x.key === to) || /^t[dc]s_rate$/.test(to)) && src.data[from] !== undefined) out[to] = src.data[from]
  if (src.doctype === 'item' && lk) {
    if (target.some(x => x.key === 'rate')) out.rate = def.tax === 'in' || def.stock || !def.tax ? n(src.data.purchase_rate) : n(src.data.sale_rate)
    if (def.tax === 'out') { out.rate = n(src.data.sale_rate); const f = await features(c.t, c.company); if (f.price && current.customer_id) { const cu = (await c.t.one('select data from records where id=$1', [current.customer_id]))?.data; const pl = cu?.price_level && (await c.t.one("select data from records where doctype='price_list' and lower(title)=lower($1)", [cu.price_level]))?.data; const hit = pl?.rates?.find((x: Row) => x.item_id === id); if (hit) { out.rate = n(hit.rate); out.disc = n(hit.disc) } } }
    if (target.some(x => x.key === 'book_qty')) out.book_qty = (await c.t.one('select coalesce(sum(qty),0)::float8 q from stock where company_id=$1 and item_id=$2', [c.company, id]))!.q
  }
  if (src.doctype === 'rental_fleet' && lk) { out.hsn = '997319'; out.gst = 18; out.uom = 'Month' }
  for (const x of target) if (x.type === 'link' && typeof out[x.key] === 'string' && !UUID.test(out[x.key])) { const m = await c.t.one('select id from records where doctype=$1 and lower(title)=lower($2)', [x.link, out[x.key]]); if (m) out[x.key] = m.id; else delete out[x.key] }
  return { ...out, _labels: await labels(c.t, [lk ? { [lk]: [out] } : out], def) }
}

// ---------- "Create ->": one document fills the next ----------
const NOCOPY = new Set(['date', 'status', 'remarks', 'narration', 'signature', 'photo', 'overall', 'due_date', 'update_stock', 'irn', 'ack_no', 'ack_date', 'signed_qr', 'eway_no', 'eway_valid', 'reason', 'outcome', 'stage', 'origin', 'mode', 'ref_no', 'location', 'type', 'priority', 'revision_no', 'schedule', 'overall', 'checked_by'])
export async function mapTo(c: Ctx, src: Rec, to: string): Promise<Row> {
  const target = defOf(to), sd = DOCS[src.doctype]; const s: Row = { ...src.data }, out: Row = {}
  const f = (k: string) => target.fields.find(x => x.key === k)
  if (src.doctype === target.key) { Object.assign(out, structuredClone(s)); for (const k of Object.keys(out)) if (k.startsWith('_') || ['irn', 'ack_no', 'signed_qr', 'eway_no', 'outcome'].includes(k)) delete out[k] }
  if (sd.kind === 'master') s[src.doctype + '_id'] = src.id
  for (const x of target.fields) {
    if (x.link && (VLINK[x.link] ?? [x.link]).includes(src.doctype) && !['revision_of', 'renewal_of'].includes(x.key)) { out[x.key] = src.id; continue }
    if (NOCOPY.has(x.key) || x.ro || s[x.key] === undefined) continue
    const o = sd.fields.find(y => y.key === x.key); if (o && (o.link !== x.link || (x.options && !x.options.includes(String(s[x.key]))))) continue
    out[x.key] = s[x.key]
  }
  if (f('party_id')?.link && !out.party_id) out.party_id = s.customer_id ?? s.supplier_id ?? s.employee_id
  // ---- lines ----
  const items: Row[] = s.items ?? []
  if (target.lines.some(l => l.key === 'items') && src.doctype !== target.key) {
    const tf = target.lines.find(l => l.key === 'items')!.fields, sf = sd.lines.find(l => l.key === 'items')?.fields ?? []
    const back = target.fields.find(x => x.link === src.doctype)
    const used = new Map<string, number>()
    if ((target.stock || target.gl) && back && !/rental|amc/.test(src.doctype)) for (const r of await c.t.q("select data->'items' items from records where doctype=$1 and status='submitted' and data->>$2=$3", [target.key, back.key, src.id])) for (const x of r.items ?? []) { const k = x.item_id ?? x.description; used.set(k, (used.get(k) ?? 0) + n(x.qty)) }
    out.items = []
    for (const x of items) {
      const y: Row = {}
      for (const t of tf) { const o = sf.find(z => z.key === t.key); if (x[t.key] !== undefined && o && o.link === t.link && !(t.options && !t.options.includes(x[t.key]))) y[t.key] = x[t.key] }
      if (tf.some(t => t.key === 'item_id') && !y.item_id && x.model_id) y.item_id = (await c.t.one('select data from records where id=$1', [x.model_id]))?.data.item_id
      if (!y.item_id) delete y.item_id
      if (n(x.disc) && !tf.some(t => t.key === 'disc') && y.rate) y.rate = r2(n(x.rate) * (1 - n(x.disc) / 100))
      if (src.doctype === 'incoming_inspection' && target.key === 'purchase_return') y.qty = n(x.rejected)
      const k = x.item_id ?? x.description, u = used.get(k) ?? 0
      if (u) { const left = r2(n(y.qty) - u); used.set(k, Math.max(0, u - n(y.qty))); if (left <= 0) continue; y.qty = left }
      if (y.qty === 0) continue
      if (tf.some(t => t.key === 'description') && !y.description) y.description = x.description ?? (y.item_id && (await c.t.one('select title from records where id=$1', [y.item_id]))?.title)
      if (target.key === 'incoming_inspection') { y.accepted = n(y.qty); y.rejected = 0 }
      out.items.push(y)
    }
  }
  await special(c, src, target.key, to, out, items)
  if (target.load?.some(l => l[0] === 'bom') && out.model_id && !(out.items?.length)) Object.assign(out, await runLoader(c, 'bom', target.key, out).catch(() => ({})))
  const co = (await c.t.one('select data from records where id=$1', [c.company]))?.data
  const res = calc(target.key, out, co?.state)
  return { ...res, _labels: await labels(c.t, [res], target) }
}
async function special(c: Ctx, src: Rec, to: string, alias: string, out: Row, items: Row[]) {
  const s = src.data
  if (['job_card', 'order_wise_bom', 'machine_serial_name_plate', 'cost_sheet', 'fat_report', 'test_certificate', 'manufacturing_journal'].includes(to) && !out.model_id) { const m = items.find(x => x.model_id); if (m) { out.model_id = m.model_id; out.description ??= m.description; if (to === 'job_card') out.qty = m.qty; if (to === 'order_wise_bom') out.job_qty = m.qty } }
  // A customer order lists machines; production needs the parts, which come from the order-wise or standard BOM.
  if (['job_card', 'order_wise_bom'].includes(to) && src.doctype === 'sales_order') out.items = []
  if (to === 'job_card' && src.doctype === 'order_wise_bom') out.qty = s.job_qty
  if (to === 'job_card' && src.doctype === 'sales_order') { const b = await c.t.one("select id,data from records where doctype='order_wise_bom' and data->>'so_id'=$1 order by created_at desc limit 1", [src.id]); if (b) { out.order_bom_id = b.id; out.items = b.data.items.map(({ drawing_id, notes, ...x }: Row) => x) } out.finish ??= s.delivery_date }
  if (to === 'customer' && src.doctype === 'lead') out.name = s.name
  if (to === 'customer') delete out.customer_id
  if (src.doctype === 'lead' && to === 'enquiry') { out.subject = s.requirement?.slice(0, 120) || s.name; out.requirement = s.requirement }
  if (to === 'follow_up') { out.subject = `Follow up: ${src.no ?? ''} ${src.title}`.trim(); out.status = 'Open'; out.due = undefined }
  if (to === 'quotation' && src.doctype === 'cost_sheet') { const m = (await c.t.one('select title,data from records where id=$1', [s.model_id])); out.items = [{ model_id: s.model_id, item_id: m?.data.item_id, description: s.description || m?.title, hsn: m?.data.hsn, qty: 1, rate: n(s.total), gst: n(m?.data.gst) }]; out.technical_spec = m?.data.specification }
  if (to === 'quotation' && src.doctype === 'enquiry') for (const x of out.items ?? []) if (x.model_id && !x.rate) { const m = (await c.t.one('select data from records where id=$1', [x.model_id]))?.data; Object.assign(x, { rate: n(m?.price), hsn: m?.hsn, gst: n(m?.gst) }); out.technical_spec ??= m?.specification }
  if (alias === 'revised_quotation') { out.quote_kind = 'Revised'; out.revision_of = src.id; out.revision_no = n(s.revision_no) + 1 }
  if (to === 'sales_order' && src.doctype === 'quotation') out.quotation_id = src.id
  if (['receipt_voucher', 'payment_voucher'].includes(to) && src.no) {
    const rows = await c.t.q(`select * from (${BILLS_SQL}) b where ledger_id=$3 and bill_ref=any($4::text[])`, [c.company, '2999-12-31', out.party_id, [src.no, s.bill_no].filter(Boolean)])
    const sg = to === 'receipt_voucher' ? 1 : -1, open = rows.filter(r => r.pending * sg > 0)
    if (open.length) { out.bills = open.map(r => ({ bill_ref: r.bill_ref, bill_date: r.bill_date, due_date: r.due_date, pending: Math.abs(r.pending), amount: Math.abs(r.pending) })); out.amount = r2(open.reduce((a, r) => a + Math.abs(r.pending), 0)) } else if (src.doctype === 'purchase_order') out.amount = undefined
  }
  if (to === 'advance_receipt') { const pct = n(s.advance_pct); out.amount = src.doctype === 'proforma_invoice' ? r2(n(s.total) * (pct || 100) / 100) : undefined; if (src.doctype === 'proforma_invoice') out.so_id = s.so_id }
  if (to === 'warranty_certificate' && s.commissioned_on) { const { addMonths, addDays } = await import('./core.ts'); out.warranty_from = s.commissioned_on; out.warranty_to = addDays(addMonths(s.commissioned_on, n(s.warranty_months) || 12), -1) }
  if (to === 'emd_payment') out.amount = s.emd_amount
  if (to === 'emd_refund') out.amount = s.amount
  if (to === 'machine_serial_name_plate') out.year = src.date.slice(0, 4)
  if (to === 'production_completion_report') { out.qty = s.qty; out.completed_on = today() }
  if (to === 'fg_receipt_note') Object.assign(out, await runLoader(c, 'fg', to, out).catch(() => ({})))
  if (to === 'material_issue_slip') for (const x of out.items ?? []) delete x.rate
  if (to === 'deposit_receipt') out.amount = n(s.deposit_amount)
  if (to === 'deposit_refund') { const ag = src.doctype === 'rental_agreement' ? src.id : s.agreement_id; const h = ag && (await c.t.one("select coalesce(sum(case when doctype='deposit_receipt' then amount else -(amount+coalesce((data->>'adjusted')::numeric,0)) end),0)::float8 h from records where doctype in ('deposit_receipt','deposit_refund') and status='submitted' and data->>'agreement_id'=$1", [ag])); out.agreement_id = ag; out.deposit_amount = h?.h ?? 0; out.adjusted = src.doctype === 'damage_invoice' ? Math.min(h?.h ?? 0, n(s.total)) : 0; out.amount = r2((h?.h ?? 0) - out.adjusted) }
  if (to === 'damage_invoice' && src.doctype === 'return_inspection_damage_report') out.items = [{ description: 'Damage recovery: ' + (s.remarks || 'as per return inspection ' + src.no), hsn: '997319', qty: 1, rate: n(s.damage_amount), gst: 18 }]
  if (to === 'rental_invoice' && src.doctype === 'rental_agreement') Object.assign(out, await runLoader(c, 'rental_period', to, { ...out, agreement_id: src.id }))
  if (to === 'rental_quotation' && src.doctype === 'rental_enquiry') { out.from_date = s.from_date; out.to_date = s.to_date }
  if (['service_quotation', 'service_order'].includes(to) && src.doctype === 'service_ticket') { out.subject = s.subject; out.items = [{ description: s.subject, qty: 1, rate: 0, gst: 18, hsn: '998717' }] }
  if (to === 'amc_renewal') { out.expires_on = s.to_date; out.proposed_amount = s.total; out.status = 'Due' }
  if (to === 'amc_contract' && src.doctype === 'amc_contract') out.renewal_of = src.id
  if (to === 'appointment_letter') out.candidate = s.candidate
  if (to === 'supplier_quotation' && src.doctype === 'rfq') delete out.supplier_id
  if (to === 'asset_purchase') { out.asset_name = items[0]?.description; delete out.expense_ledger_id }
  if (['sales_return', 'credit_note', 'debit_note'].includes(to) && src.doctype === 'sales_return') out.invoice_id = s.invoice_id
  if (to === 'credit_note' && src.doctype === 'sales_return') out.reason = 'Sales Return'
  if (to === 'purchase_debit_note' && src.doctype === 'purchase_return') out.reason = 'Purchase Return'
  if (!out.gstin && (to === 'credit_note' || to === 'debit_note') && out.customer_id) out.gstin = (await c.t.one('select data from records where id=$1', [out.customer_id]))?.data.gstin
  if (to === 'job_work_bill' && src.doctype === 'job_work_inward_receipt') out.items = items.map(x => ({ description: 'Job work: ' + (x.description ?? ''), qty: x.qty, uom: x.uom, gst: 18, hsn: '9988' }))
  if (to === 'physical_stock_voucher') out.items = (out.items ?? []).filter((x: Row) => x.qty !== undefined)
  if (to === 'maintenance_log') { out.type = 'Breakdown'; out.work_done = s.action }
  if (to === 'visit_report' || to === 'site_visit_report') out.engineer_id ??= c.user.employee_id
}
/** Full document chain (what this came from, what it became). */
export async function flow(c: Ctx, id: string) {
  await get(c, id)
  const rows = await c.t.q(`select distinct r.id,r.doctype,r.no,r.title,r.status,r.date::text date,r.amount::float8 amount, x.dir from (select to_id id,'from' dir from links where from_id=$1 union select from_id,'to' from links where to_id=$1) x join records r on r.id=x.id order by 6`, [id])
  return rows.filter(r => DOCS[r.doctype]?.kind !== 'master' && can(c.user, r.doctype, 'view')).map(r => ({ ...r, type: DOCS[r.doctype].title }))
}
export { sys, setting }
export type { User }
