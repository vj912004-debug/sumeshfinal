import { n, r2, type Row } from '../../shared/calc.ts'
import { Fail, addDays, addMonths, fyEnd, fyOf, fyStart, monthEnd, setting, today, NIL, type Ctx } from './core.ts'
import { avgCost, BILLS_SQL, sys } from './posting.ts'
import { clash } from './hooks.ts'

const data = async (c: Ctx, id?: string): Promise<Row> => (id && (await c.t.one('select data from records where id=$1', [id]))?.data) || {}
const want = (v: unknown, what: string) => { if (!v) throw new Fail(`Choose ${what} first`) }
const checks = (rows: string[]) => rows.map(x => { const [parameter, specification = ''] = x.split('|'); return { parameter, specification } })
const CHECKLISTS: Record<string, string[]> = {
  chk_install: ['Unloading and shifting completed|No transit damage', 'Foundation level and anchor bolts|Levelled', 'Power supply and earthing|As per nameplate voltage', 'Oil inlet / outlet hose connections|Leak free', 'Vacuum line connections|Leak free', 'Pump rotation direction|As marked', 'Heater and thermostat wiring|As per drawing', 'Safety interlocks|Working'],
  chk_commission: ['Oil flow rate|Rated LPH', 'Oil outlet temperature|60 °C max or as specified', 'Vacuum level (no load)|As specified', 'Vacuum level (with oil)|As specified', 'Heater stage operation|All stages working', 'High temperature cut-off|Trips at set point', 'Level control and foam sensor|Working', 'Outlet oil BDV|As per IS 335 / IS 1866', 'Outlet oil moisture|As per IS 335 / IS 1866', 'Noise and vibration|Normal', 'Operator training given|Yes'],
  chk_process: ['Dimensions as per drawing|Within tolerance', 'Weld visual inspection|No defects', 'Dye penetrant test|No indications', 'Surface preparation|As specified', 'Paint thickness (DFT)|As specified', 'Panel wiring and ferruling|As per drawing'],
  chk_fat: ['Hydro test of vessel|1.5 x design pressure, 30 min', 'Vacuum hold test|No drop beyond limit', 'Flow rate|Rated LPH', 'Heater capacity|Rated kW', 'Insulation resistance|> 1 MΩ', 'Pump performance|As per datasheet', 'Interlocks and alarms|All working', 'Outlet BDV|As per contract', 'Outlet moisture (ppm)|As per contract', 'Outlet particle count|As per contract'],
  chk_rental: ['External body and paint', 'Hoses and couplings', 'Filter cartridges', 'Heaters', 'Vacuum pumps', 'Oil pumps', 'Control panel and gauges', 'Electrical cables', 'Tyres and tow bar', 'Accessories as per list'],
}
const OIL = [['Breakdown Voltage (BDV)', 'kV', '', 'IS 6792'], ['Water Content', 'ppm', '', 'IS 13567'], ['Dielectric Dissipation Factor (Tan δ) at 90 °C', '', '', 'IS 6262'], ['Specific Resistance at 90 °C', 'Ω-cm', '', 'IS 6103'], ['Neutralisation Value (Acidity)', 'mg KOH/g', '', 'IS 1448 P:2'], ['Interfacial Tension', 'mN/m', '', 'IS 6104'], ['Flash Point', '°C', '', 'IS 1448 P:21'], ['Particle Count (NAS / ISO 4406)', 'class', '', 'ISO 4406'], ['Appearance', '', 'Clear, free from sediment', 'Visual']]

/** Salary for one employee and month. Pure figures; no database writes. */
export function paySlip(s: Row, days: number, paid: number, ot: number, advance: number, cfg: Row): Row {
  const f = days ? paid / days : 0, basic = r2((n(s.basic) + n(s.da)) * f), hra = r2(n(s.hra) * f), allowances = r2((n(s.conveyance) + n(s.special) + n(s.other)) * f), otAmt = r2(ot * n(s.ot_rate)), gross = r2(basic + hra + allowances + otAmt)
  const pfWage = s.pf ? (s.pf_full ? basic : Math.min(basic, n(cfg.pf_ceiling))) : 0, pf = Math.round(pfWage * n(cfg.pf_rate) / 100), eps = Math.round(Math.min(pfWage, n(cfg.pf_ceiling)) * n(cfg.eps_rate) / 100)
  // ESI coverage is decided on the full monthly wage, contribution on wages actually paid.
  const covered = s.esi && n(s.gross) <= n(cfg.esi_ceiling), esi = covered ? Math.ceil(r2(gross * n(cfg.esi_emp) / 100)) : 0, erEsi = covered ? Math.ceil(r2(gross * n(cfg.esi_er) / 100)) : 0
  const pt = s.pt && gross > n(cfg.pt_limit) ? n(cfg.pt_amount) : 0, tds = n(s.tds)
  const adv = Math.min(advance, Math.max(0, gross - pf - esi - pt - tds))
  return { days, paid_days: paid, basic, hra, allowances, ot: otAmt, gross, pf, esi, pt, tds, advance: r2(adv), net: r2(gross - pf - esi - pt - tds - adv), er_eps: eps, er_epf: Math.max(0, pf - eps), er_esi: erEsi, pf_wage: pfWage }
}
export async function structure(c: Ctx, emp: string, on: string) { return (await c.t.one("select data from records where doctype='salary_structure' and data->>'employee_id'=$1 and data->>'effective_from'<=$2 and company_id=$3 order by data->>'effective_from' desc limit 1", [emp, on, c.company]))?.data as Row | undefined }
export async function attendance(c: Ctx, month: string) {
  const vals: Record<string, number> = { Present: 1, 'Half Day': 0.5, Absent: 0, 'Paid Leave': 1, 'Weekly Off': 1, Holiday: 1, 'On Duty': 1 }
  const out = new Map<string, { paid: number; ot: number; marked: number; present: number }>(), seen = new Set<string>()
  for (const r of await c.t.q("select data from records where doctype='attendance' and company_id=$1 and data->>'for_date' like $2 order by updated_at desc", [c.company, month + '-%'])) for (const x of r.data.rows ?? []) {
    const k = x.employee_id + r.data.for_date; if (seen.has(k)) continue; seen.add(k)
    const o = out.get(x.employee_id) ?? { paid: 0, ot: 0, marked: 0, present: 0 }; o.paid += vals[x.status] ?? 0; o.ot += n(x.ot_hours); o.marked++; if (['Present', 'On Duty'].includes(x.status)) o.present++; if (x.status === 'Half Day') o.present += 0.5; out.set(x.employee_id, o)
  }
  return out
}
export async function advanceDue(c: Ctx, emp: string) {
  const a = await c.t.one("select coalesce(sum(amount),0)::float8 t, coalesce(max((data->>'recover_monthly')::numeric),0)::float8 m from records where doctype='salary_advance' and status='submitted' and company_id=$1 and data->>'employee_id'=$2", [c.company, emp])
  const b = await c.t.one("select coalesce(sum((x->>'advance')::numeric),0)::float8 t from records r, jsonb_array_elements(r.data->'rows') x where r.doctype='payroll_voucher' and r.status='submitted' and r.company_id=$1 and x->>'employee_id'=$2", [c.company, emp])
  const f = await c.t.one("select coalesce(sum((data->>'advance_recovery')::numeric),0)::float8 t from records where doctype='full_final_settlement' and status='submitted' and company_id=$1 and data->>'employee_id'=$2", [c.company, emp])
  return { left: r2(a!.t - b!.t - f!.t), monthly: a!.m }
}
export async function gstNet(c: Ctx, month: string) {
  const s = await c.t.q(`select g.ledger_id, sum(cr-dr)::float8 b from gl g join records r on r.id=g.record_id where g.company_id=$1 and g.date between $2 and $3 and r.doctype<>'gst_payment_challan' group by 1`, [c.company, month + '-01', monthEnd(month)])
  const v = async (k: string) => { const id = await sys(c.t, k); return s.find(x => x.ledger_id === id)?.b ?? 0 }
  const out = { igst: await v('out_igst'), cgst: await v('out_cgst'), sgst: await v('out_sgst') }, itc = { igst: -(await v('in_igst')), cgst: -(await v('in_cgst')), sgst: -(await v('in_sgst')) }
  return { out, itc, cash: setOff(out, itc) }
}
/** GST Rule 88A order: IGST credit first (against IGST, then CGST, then SGST), then CGST and SGST credit; CGST never pays SGST. */
export function setOff(out: Row, itc: Row) {
  const o = { ...out }, i = { ...itc }; const use = (from: string, to: string) => { const x = Math.max(0, Math.min(o[to], i[from])); o[to] = r2(o[to] - x); i[from] = r2(i[from] - x) }
  use('igst', 'igst'); use('igst', 'cgst'); use('igst', 'sgst'); use('cgst', 'cgst'); use('cgst', 'igst'); use('sgst', 'sgst'); use('sgst', 'igst')
  return { cgst: Math.max(0, o.cgst), sgst: Math.max(0, o.sgst), igst: Math.max(0, o.igst), carry: i }
}
/** Depreciation for one asset between two dates (both included). */
export function depreciate(a: Row, booked: number, from: string, to: string) {
  const start = a.purchase_date > from ? a.purchase_date : from; if (start > to) return { days: 0, amount: 0 }
  const days = Math.round((Date.parse(to) - Date.parse(start)) / 864e5) + 1, cost = n(a.cost), floor = cost * n(a.residual_pct) / 100, wdv = cost - booked
  const yearly = a.method === 'WDV' ? wdv * n(a.rate) / 100 : (cost - floor) / (n(a.life_years) || 15)
  return { days, amount: r2(Math.max(0, Math.min(yearly * days / 365, wdv - floor))) }
}
export async function depBooked(c: Ctx, asset: string, before: string) { return n((await c.t.one("select coalesce(sum((x->>'amount')::numeric),0)::float8 t from records r, jsonb_array_elements(r.data->'items') x where r.doctype='depreciation_schedule' and r.status='submitted' and r.company_id=$1 and x->>'asset_id'=$2 and r.data->>'period_to'<$3", [c.company, asset, before]))?.t) + n((await data(c, asset)).opening_dep) }
/** Requirement from open job cards + reorder level, less stock and open purchase orders. */
export async function shortages(c: Ctx, job?: string) {
  const need = new Map<string, number>(), jobs = await c.t.q(`select id,data from records where doctype='job_card' and status='submitted' and company_id=$1 and coalesce(data->>'stage','')<>'Completed' ${job ? 'and id=$2' : ''}`, job ? [c.company, job] : [c.company])
  for (const j of jobs) { const iss = new Map<string, number>(); for (const m of await c.t.q("select doctype,data from records where doctype in ('material_issue_slip','material_return_slip') and status='submitted' and data->>'job_card_id'=$1", [j.id])) for (const x of m.data.items) iss.set(x.item_id, (iss.get(x.item_id) ?? 0) + (m.doctype === 'material_issue_slip' ? 1 : -1) * n(x.qty)); for (const x of j.data.items ?? []) { const q = Math.max(0, n(x.qty) - (iss.get(x.item_id) ?? 0)); iss.set(x.item_id, Math.max(0, (iss.get(x.item_id) ?? 0) - n(x.qty))); if (q) need.set(x.item_id, (need.get(x.item_id) ?? 0) + q) } }
  const po = new Map<string, number>(); for (const r of await pendingOrders(c, 'purchase_order')) if (r.item_id) po.set(r.item_id, (po.get(r.item_id) ?? 0) + r.pending)
  const rows = await c.t.q("select r.id,r.title,r.data,coalesce((select sum(qty) from stock where item_id=r.id and company_id=$1),0)::float8 stock from records r where r.doctype='item' and r.data->>'type'<>'Service'", [c.company])
  return rows.map(r => { const req = need.get(r.id) ?? 0, lvl = job ? 0 : n(r.data.reorder_level), ord = po.get(r.id) ?? 0, short = r2(req + lvl - r.stock - ord); return { item_id: r.id, item: r.title, uom: r.data.uom, required: req, reorder_level: n(r.data.reorder_level), stock: r.stock, on_order: ord, shortage: Math.max(0, short), order_qty: short > 0 ? Math.max(short, req ? short : n(r.data.reorder_qty)) : 0, supplier_id: r.data.preferred_supplier_id, supplier: undefined as string | undefined, rate: n(r.data.purchase_rate), lead_days: n(r.data.lead_days) } }).filter(r => r.shortage > 0 && (!job || r.required))
}
export async function pendingOrders(c: Ctx, side: 'sales_order' | 'purchase_order') {
  const [link, types] = side === 'sales_order' ? ['so_id', ['delivery_challan', 'tax_invoice', 'export_invoice']] : ['po_id', ['grn', 'purchase_invoice']]
  const done = new Map<string, number>()
  for (const r of await c.t.q(`select doctype,data from records where doctype=any($1::text[]) and status='submitted' and company_id=$2 and data->>$3 is not null and not (doctype like '%invoice' and (data->>'dc_id' is not null or data->>'grn_id' is not null))`, [types, c.company, link])) for (const x of r.data.items) { const k = r.data[link] + (x.item_id ?? x.description); done.set(k, (done.get(k) ?? 0) + n(x.qty)) }
  const out: Row[] = []
  for (const o of await c.t.q('select id,no,date::text date,title,data from records where doctype=$1 and status=$2 and company_id=$3 order by date', [side, 'submitted', c.company])) for (const x of o.data.items) { const k = o.id + (x.item_id ?? x.description), d = Math.min(n(x.qty), done.get(k) ?? 0); done.set(k, (done.get(k) ?? 0) - d); const p = r2(n(x.qty) - d); if (p > 0) out.push({ id: o.id, no: o.no, date: o.date, party: o.title, item_id: x.item_id, item: x.description, ordered: n(x.qty), done: d, pending: p, uom: x.uom, value: r2(p * n(x.amount) / (n(x.qty) || 1)), due: x.delivery_date ?? o.data.delivery_date }) }
  return out
}

export async function runLoader(c: Ctx, key: string, doctype: string, d: Row): Promise<Row> {
  if (CHECKLISTS[key]) return { checks: checks(CHECKLISTS[key]) }
  const date = d.date || today()
  switch (key) {
    case 'oil': return { checks: OIL.map(([parameter, unit, limit, method]) => ({ parameter, unit, limit, method })) }
    case 'opening_diff': { const diff = r2((d.entries ?? []).reduce((a: number, x: Row) => a + n(x.dr) - n(x.cr), 0)); return diff ? { entries: [...d.entries, { ledger_id: await sys(c.t, 'open_diff'), dr: diff < 0 ? -diff : undefined, cr: diff > 0 ? diff : undefined }] } : { _message: 'Already balanced' } }
    case 'bom': case 'mj': {
      want(d.model_id, 'a machine model')
      let b: Row | undefined = d.order_bom_id ? await data(c, d.order_bom_id) : undefined
      b ??= (await c.t.one("select data from records where doctype='standard_bom' and data->>'model_id'=$1 and coalesce((data->>'active')::boolean,true) order by updated_at desc limit 1", [d.model_id]))?.data
      if (!b) throw new Fail('No active standard BOM for this model. Create it under Engineering & BOM.')
      const mult = d.order_bom_id ? 1 : (n(d.qty) || n(d.job_qty) || 1) / (n(b.output_qty) || 1), rows: Row[] = []
      for (const x of b.items) { const rate = r2((await avgCost(c.t, c.company, x.item_id, date)) || n(x.rate)), qty = r2(n(x.qty) * mult); rows.push({ item_id: x.item_id, description: x.description ?? (await c.t.one('select title from records where id=$1', [x.item_id]))?.title, qty, uom: x.uom, rate, amount: r2(qty * rate), ...(doctype === 'order_wise_bom' ? { drawing_id: x.drawing_id } : {}) }) }
      if (key === 'mj') { const m = await data(c, d.model_id); return { consumed: rows, items: m.item_id ? [{ item_id: m.item_id, description: m.name, qty: n(d.qty) || 1 }] : [] } }
      return { items: rows, ...(doctype === 'order_wise_bom' ? { total: r2(rows.reduce((a, x) => a + x.amount, 0)) } : {}) }
    }
    case 'rates': return { items: await Promise.all((d.items ?? []).map(async (x: Row) => { const rate = r2(x.item_id ? await avgCost(c.t, c.company, x.item_id, date) : n(x.rate)); return { ...x, rate, amount: r2(rate * n(x.qty)) } })) }
    case 'shortage': { const s = await shortages(c, d.job_card_id || undefined); if (!s.length) return { _message: 'No shortages found' }; const u = new Map((await c.t.q("select id,title from records where doctype='uom'")).map(x => [x.id, x.title])); return { items: s.map(x => ({ item_id: x.item_id, description: x.item, qty: x.order_qty, uom: u.has(x.uom) ? x.uom : undefined, notes: `Stock ${x.stock}, needed ${x.required}` })) } }
    case 'plan': { const rows = []; for (const o of await c.t.q("select id,data from records where doctype='sales_order' and status='submitted' and company_id=$1 and not exists (select 1 from records j where j.doctype='job_card' and j.status<>'cancelled' and j.data->>'so_id'=records.id::text)", [c.company])) for (const x of o.data.items) if (x.model_id) rows.push({ so_id: o.id, model_id: x.model_id, description: x.description, qty: x.qty, finish: x.delivery_date ?? o.data.delivery_date }); return rows.length ? { items: rows } : { _message: 'All machine orders already have job cards' } }
    case 'fg': {
      want(d.job_card_id, 'a job card'); const j = await data(c, d.job_card_id), m = await data(c, j.model_id), cost = await jobCost(c, d.job_card_id), done = await data(c, d.completion_id), qty = n(done.qty) || n(j.qty) || 1
      if (!m.item_id) throw new Fail('Set the Finished Item on this machine model first'); return { items: [{ item_id: m.item_id, description: m.name, qty, rate: r2(cost.total / qty), amount: r2(cost.total) }] }
    }
    case 'book': { const rows = await c.t.q(`select i.id, i.title, s.godown_id, sum(s.qty)::float8 q from stock s join records i on i.id=s.item_id where s.company_id=$1 and s.date<=$2 and ($3::uuid is null or s.godown_id=$3) group by 1,2,3 order by 2`, [c.company, date, d.godown_id || null]); return { items: rows.map(r => ({ item_id: r.id, description: r.title, godown_id: r.godown_id, book_qty: r.q, ...(doctype === 'physical_stock_voucher' ? { qty: r.q } : {}) })) } }
    case 'bills': {
      want(d.party_id, 'the party'); const s = doctype === 'payment_voucher' || (doctype === 'post_dated_voucher' && d.type === 'Payment') ? -1 : 1
      const rows = await c.t.q(`select * from (${BILLS_SQL}) b where ledger_id=$3 order by due_date`, [c.company, date, d.party_id]); let left = n(d.amount) + n(d.tds_amount); const auto = left > 0
      const bills = rows.filter(r => r.pending * s > 0 && r.bill_ref !== 'On Account').map(r => { const p = Math.abs(r.pending), amount = auto ? r2(Math.min(left, p)) : p; left = r2(left - amount); return { bill_ref: r.bill_ref, bill_date: r.bill_date, due_date: r.due_date, pending: p, amount } }).filter(b => b.amount > 0)
      return bills.length ? { bills, ...(auto ? {} : { amount: r2(bills.reduce((a, b) => a + b.amount, 0)) }) } : { _message: 'No pending bills for this party' }
    }
    case 'cheques': { const rows = await c.t.q("select title,data from records where doctype in ('receipt_voucher','advance_receipt') and status='submitted' and company_id=$1 and data->>'mode'='Cheque' and date>=$2 and ($3::text is null or data->>'account_id'=$3)", [c.company, addDays(date, -15), d.bank_id || null]); return { items: rows.map(r => ({ party: r.title, cheque_no: r.data.ref_no ?? '-', cheque_date: r.data.ref_date, amount: r.data.amount })) } }
    case 'gst_due': { want(d.month, 'the return month'); const g = await gstNet(c, d.month); return { cgst: Math.round(g.cash.cgst), sgst: Math.round(g.cash.sgst), igst: Math.round(g.cash.igst) } }
    case 'tds_due': { want(d.month, 'the deduction month'); const id = await sys(c.t, d.tax === 'TCS' ? 'tcs_payable' : 'tds_payable'); const r = await c.t.one("select coalesce(sum(g.cr-g.dr),0)::float8 b from gl g join records r on r.id=g.record_id where g.company_id=$1 and g.ledger_id=$2 and g.date between $3 and $4 and r.doctype<>'tds_challan'", [c.company, id, d.month + '-01', monthEnd(d.month)]); return { tax_amount: r!.b } }
    case 'tds_calc': { want(d.tds_id, 'the TDS nature'); const t = await data(c, d.tds_id), p = await data(c, d.party_id), rate = p.pan || d.pan ? n(t.rate) : n(t.rate_no_pan) || n(t.rate); return { rate, pan: d.pan || p.pan, amount: Math.round(n(d.base) * rate / 100), _message: n(t.single_limit) && n(d.base) < n(t.single_limit) ? `Below the single-bill limit of ₹${t.single_limit}. Check the yearly total before deducting.` : undefined } }
    case 'tcs_calc': { want(d.tcs_id, 'the TCS nature'); const t = await data(c, d.tcs_id), p = await data(c, d.party_id); return { rate: n(t.rate), pan: d.pan || p.pan, amount: Math.round(n(d.base) * n(t.rate) / 100) } }
    case 'fleet_check': {
      want(d.from_date && d.to_date, 'the rental dates'); const free: string[] = [], busy: string[] = []
      for (const f of await c.t.q("select id,title,data from records where doctype='rental_fleet' and ($1::text is null or data->>'model_id'=$1)", [d.model_id || null])) { const b = await clash(c, f.id, d.from_date, d.to_date); if (b || ['Retired', 'Under Repair'].includes(f.data.status)) busy.push(`${f.title} (${b ? b.no + ' till ' + b.to : f.data.status})`); else free.push(f.title) }
      return { _message: `Free: ${free.join(', ') || 'none'}${busy.length ? '. Not free: ' + busy.join(', ') : ''}` }
    }
    case 'rental_period': {
      want(d.agreement_id, 'the agreement'); const a = await data(c, d.agreement_id), from = a.billed_till ? addDays(a.billed_till, 1) : a.from_date
      if (from > a.to_date) throw new Fail(`Agreement is fully billed till ${a.billed_till}. Extend it to bill further.`)
      const end = a.billing === 'Weekly' ? addDays(from, 6) : a.billing === 'Full Period' ? a.to_date : addDays(addMonths(from, 1), -1), to = end > a.to_date ? a.to_date : end
      const days = Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1, full = Math.round((Date.parse(end) - Date.parse(from)) / 864e5) + 1
      return { period_from: from, period_to: to, items: a.items.map((x: Row) => { const u = String(x.uom ?? '').toLowerCase(); return { ...x, period_from: from, period_to: to, qty: a.billing === 'Full Period' ? n(x.qty) : r2(n(1) * days / full) } }) }
    }
    case 'amc_visits': { want(d.from_date && d.to_date && n(d.visits), 'dates and visits per year'); const days = (Date.parse(d.to_date) - Date.parse(d.from_date)) / 864e5, k = Math.max(1, Math.round(n(d.visits) * days / 365)); return { schedule: Array.from({ length: k }, (_, i) => ({ visit_no: i + 1, due: addDays(d.from_date, Math.round(days * (i + 1) / k)), status: 'Planned' })) } }
    case 'asset_wdv': { want(d.asset_id, 'the asset'); const a = await data(c, d.asset_id), acc = await depBooked(c, d.asset_id, '9999'); return { cost: n(a.cost), accumulated: r2(acc), profit: r2(n(d.amount) + acc - n(a.cost)) } }
    case 'depreciation': {
      const from = d.period_from || fyStart(fyOf(date)), to = d.period_to || fyEnd(fyOf(date)), items: Row[] = []
      for (const a of await c.t.q("select id,title,data from records where doctype='asset_register' and company_id=$1 and coalesce(data->>'status','In Use')='In Use' order by title", [c.company])) { const b = await depBooked(c, a.id, from), x = depreciate(a.data, b, from, to); if (x.amount) items.push({ asset_id: a.id, description: a.title, opening: r2(n(a.data.cost) - b), days: x.days, amount: x.amount, closing: r2(n(a.data.cost) - b - x.amount) }) }
      return { period_from: from, period_to: to, items, total: r2(items.reduce((s, x) => s + x.amount, 0)) }
    }
    case 'attendance': { const on = d.for_date || date; const emps = await c.t.q("select e.id, e.data, g.data->>'weekly_off' off from records e left join records g on g.id=(e.data->>'group_id')::uuid where e.doctype='employee' and coalesce(e.data->>'exit_date','9999')>=$1 and coalesce(e.data->>'join_date','0')<=$1 and ($2::text is null or e.data->>'group_id'=$2) order by e.title", [on, d.group_id || null]); const wd = new Date(on + 'T00:00:00Z').toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }); const lv = new Map((await c.t.q("select data from records where doctype='leave_application' and data->>'status'='Approved' and data->>'from_date'<=$1 and data->>'to_date'>=$1", [on])).map(x => [x.data.employee_id, x.data.type])); return { for_date: on, rows: emps.map(e => ({ employee_id: e.id, status: lv.has(e.id) ? (lv.get(e.id) === 'Unpaid' ? 'Absent' : 'Paid Leave') : (e.off ?? 'Sunday') === wd ? 'Weekly Off' : 'Present' })) } }
    case 'payroll': {
      want(d.month, 'the salary month'); const cfg = await setting(c.t, NIL, 'payroll_settings'), end = monthEnd(d.month), cal = +end.slice(8), att = await attendance(c, d.month), rows: Row[] = [], miss: string[] = []
      for (const e of await c.t.q("select id,title from records where doctype='employee' and coalesce(data->>'join_date','0')<=$1 and coalesce(data->>'exit_date','9999')>=$2 order by title", [end, d.month + '-01'])) {
        const s = await structure(c, e.id, end); if (!s) { miss.push(e.title); continue }
        const a = att.get(e.id), days = cfg.month_days === '26 Days' ? 26 : cfg.month_days === '30 Days' ? 30 : cal, lop = cal - (a?.paid ?? 0), adv = await advanceDue(c, e.id)
        rows.push({ employee_id: e.id, ...paySlip(s, days, Math.max(0, days - lop), a?.ot ?? 0, Math.min(adv.left, adv.monthly), cfg) })
      }
      return { rows, narration: d.narration || `Salary for ${d.month}`, _message: [miss.length && `No salary structure: ${miss.join(', ')}`, !att.size && 'No attendance is marked for this month'].filter(Boolean).join('. ') || undefined }
    }
    case 'bonus': { const rows: Row[] = [], y = String(d.year ?? fyOf(date)), a = y.slice(0, 4); for (const e of await c.t.q("select x->>'employee_id' id, sum((x->>'basic')::numeric)::float8 w from records r, jsonb_array_elements(r.data->'rows') x where r.doctype='payroll_voucher' and r.status='submitted' and r.company_id=$1 and r.data->>'month' between $2 and $3 group by 1", [c.company, a + '-04', +a + 1 + '-03'])) rows.push({ employee_id: e.id, wages: r2(e.w), amount: Math.round(e.w * (n(d.rate) || 8.33) / 100) }); if (!rows.length) return { _message: `No payroll found for ${y}` }; return { year: y, rate: n(d.rate) || 8.33, rows } }
    case 'gratuity': { want(d.join_date && d.exit_date && n(d.last_basic), 'joining date, exit date and last basic'); const y = (Date.parse(d.exit_date) - Date.parse(d.join_date)) / (365.25 * 864e5), yrs = y % 1 >= 0.5 ? Math.ceil(y) : Math.floor(y); return { years: yrs, amount: Math.min(2000000, Math.round(n(d.last_basic) * 15 / 26 * yrs)), _message: y < 5 ? 'Service is under 5 years. Gratuity is normally not payable, except on death or disablement, or for fixed-term staff after one year.' : undefined } }
    case 'fnf': { want(d.employee_id && d.last_day, 'the employee and last day'); const s = await structure(c, d.employee_id, d.last_day), e = await data(c, d.employee_id), m = d.last_day.slice(0, 7), a = (await attendance(c, m)).get(d.employee_id), cal = +monthEnd(m).slice(8), day = n(s?.gross) / cal, basic = n(s?.basic) + n(s?.da), y = e.join_date ? (Date.parse(d.last_day) - Date.parse(e.join_date)) / (365.25 * 864e5) : 0; return { salary_due: r2(day * (a?.paid ?? +d.last_day.slice(8))), leave_encashment: r2(basic / 26 * n(d.leave_days)), gratuity: y >= 5 ? Math.round(basic * 15 / 26 * (y % 1 >= 0.5 ? Math.ceil(y) : Math.floor(y))) : 0, advance_recovery: Math.max(0, (await advanceDue(c, d.employee_id)).left) } }
    case 'reminder': { want(d.customer_id, 'the customer'); const rows = (await c.t.q(`select * from (${BILLS_SQL}) b where ledger_id=$3 and pending>0 order by due_date`, [c.company, today(), d.customer_id])).filter(r => r.due_date < today()), t = r2(rows.reduce((a, r) => a + r.pending, 0)); if (!rows.length) return { _message: 'Nothing is overdue for this customer' }; const co = await data(c, c.company); return { amount: t, message: `Dear Sir / Madam,\n\nThe following bills are overdue as per our books:\n\n${rows.map(r => `${r.bill_ref}  dated ${r.bill_date.split('-').reverse().join('-')}  due ${r.due_date.split('-').reverse().join('-')}  ₹${r.pending.toLocaleString('en-IN')}`).join('\n')}\n\nTotal overdue: ₹${t.toLocaleString('en-IN')}\n\nPlease arrange payment at the earliest. If already paid, kindly share the UTR details.\n\nRegards,\n${co.name}` } }
    case 'reminder_send': case 'campaign_queue': return (await import('./comms.ts')).queueFromDoc(c, key, d)
  }
  throw new Fail('Unknown action ' + key, 404)
}
export async function jobCost(c: Ctx, job: string) {
  const m = await c.t.one("select coalesce(sum(-s.value),0)::float8 v from stock s join records r on r.id=s.record_id where r.doctype in ('material_issue_slip','material_return_slip') and r.data->>'job_card_id'=$1", [job])
  const j = await c.t.one("select coalesce(sum((data->>'taxable')::numeric),0)::float8 v from records where doctype='job_work_bill' and status='submitted' and data->>'inward_id' in (select id::text from records where data->>'job_card_id'=$1)", [job])
  const l = await c.t.one("select coalesce(sum((data->>'labour_cost')::numeric),0)::float8 v from records where doctype='production_completion_report' and status='submitted' and data->>'job_card_id'=$1", [job])
  return { material: r2(m!.v), jobwork: r2(j!.v), labour: r2(l!.v), total: r2(m!.v + j!.v + l!.v) }
}
