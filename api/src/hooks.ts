import { DOCS } from '../../shared/docs.ts'
import { n, r2, type Row } from '../../shared/calc.ts'
import { Fail, addDays, addMonths, setting, today, type Ctx } from './core.ts'
import { patch, save } from './engine.ts'
import { BILLS_SQL, type Rec } from './posting.ts'

const data = async (c: Ctx, id?: string): Promise<Row> => (id && (await c.t.one('select data from records where id=$1', [id]))?.data) || {}
export const events: { event: string; rec: Rec }[] = []
const emit = (event: string, rec: Rec) => { if (events.length < 5000) events.push({ event, rec }) }

export async function outstanding(c: Ctx, party: string) { return (await c.t.one('select coalesce(sum(dr-cr),0)::float8 b from gl where company_id=$1 and ledger_id=$2 and date<=$3', [c.company, party, today()]))!.b }

export async function beforeSubmit(c: Ctx, r: Rec): Promise<string[]> {
  const d = r.data, warn: string[] = [], def = DOCS[r.doctype]
  if (['sales_order', 'delivery_challan', 'tax_invoice', 'rental_invoice', 'service_invoice'].includes(r.doctype) && d.customer_id) {
    const s = await setting(c.t, c.company, 'credit_limit_control'), limit = n((await data(c, d.customer_id)).credit_limit)
    if (s.enabled && limit) { const due = (await outstanding(c, d.customer_id)) + n(d.total); if (due > limit) { const m = `Credit limit crossed: outstanding with this document ₹${due.toFixed(2)}, limit ₹${limit.toFixed(2)}`; if (s.action === 'Warn Only') warn.push(m); else throw new Fail(m) } }
  }
  if (def.gl && def.tax === 'out' && (d.items ?? []).some((x: Row) => !n(x.rate)) && !(await setting(c.t, c.company, 'zero_valued_entries')).enabled) throw new Fail('A line has no rate. Zero-valued entries are switched off.')
  if (def.tax === 'out' && def.gl && !d.pos) throw new Fail('Place of Supply is needed for GST')
  if (def.tax === 'out' && def.gl && !(await data(c, c.company)).gstin) warn.push('Your company GSTIN is blank. Fill it in Company Profile before sending GST invoices.')
  if (def.tax === 'out' && def.gl && (d.items ?? []).some((x: Row) => !x.hsn)) warn.push('Some lines have no HSN/SAC code')
  if (['purchase_invoice', 'job_work_bill', 'asset_purchase'].includes(r.doctype)) {
    const dup = await c.t.one("select no from records where doctype=any($1::text[]) and status='submitted' and company_id=$2 and data->>'supplier_id'=$3 and lower(data->>'bill_no')=lower($4) and fy=$5 and id<>$6", [['purchase_invoice', 'job_work_bill', 'asset_purchase'], c.company, d.supplier_id, d.bill_no, r.fy, r.id])
    if (dup) throw new Fail(`Bill ${d.bill_no} of this supplier is already entered as ${dup.no}`)
  }
  if (r.doctype === 'purchase_invoice') { // PO - GRN - bill match
    const agg = (rows: Row[] = [], f = 'qty') => { const m = new Map<string, number>(); for (const x of rows) if (x.item_id) m.set(x.item_id, (m.get(x.item_id) ?? 0) + n(x[f])); return m }
    const mine = agg(d.items), name = async (id: string) => (await c.t.one('select title from records where id=$1', [id]))?.title
    if (d.grn_id) {
      const done = agg((await c.t.q("select data from records where doctype='purchase_invoice' and status='submitted' and data->>'grn_id'=$1", [d.grn_id])).flatMap(x => x.data.items))
      for (const [i, q] of mine) { const got = agg((await data(c, d.grn_id)).items).get(i) ?? 0; if (q + (done.get(i) ?? 0) > got + 0.0001) throw new Fail(`Billed quantity of ${await name(i)} (${q + (done.get(i) ?? 0)}) is more than received in the GRN (${got})`) }
    }
    if (d.po_id) for (const x of d.items) { const p = (await data(c, d.po_id)).items?.find((y: Row) => y.item_id && y.item_id === x.item_id); if (p) { const pr = n(p.rate) * (1 - n(p.disc) / 100), br = n(x.rate) * (1 - n(x.disc) / 100); if (br > pr + 0.01) warn.push(`Rate of ${x.description} (${br}) is above the PO rate (${pr})`) } }
  }
  if (r.doctype === 'grn' && d.po_id) for (const x of d.items) {
    const o = ((await data(c, d.po_id)).items ?? []).filter((y: Row) => y.item_id === x.item_id).reduce((a: number, y: Row) => a + n(y.qty), 0)
    const got = (await c.t.q("select data from records where doctype='grn' and status='submitted' and data->>'po_id'=$1", [d.po_id])).flatMap(z => z.data.items).filter((y: Row) => y.item_id === x.item_id).reduce((a: number, y: Row) => a + n(y.qty), 0)
    if (got + n(x.qty) > o + 0.0001) warn.push(`${x.description ?? 'Item'}: received ${got + n(x.qty)} against ordered ${o}`)
  }
  if (r.doctype === 'incoming_inspection') for (const x of d.items) if (n(x.accepted) + n(x.rejected) > n(x.qty) + 0.0001) throw new Fail('Accepted + rejected is more than received')
  if (r.doctype === 'rental_agreement') for (const x of d.items) if (x.fleet_id) { const b = await clash(c, x.fleet_id, d.from_date, d.to_date, r.id); if (b) throw new Fail(`${x.description} is already booked in ${b.no} from ${b.from} to ${b.to}`); if (['Retired', 'Under Repair'].includes((await data(c, x.fleet_id)).status)) throw new Fail(`${x.description} is not available for rent`) }
  if (r.doctype === 'rental_extension') { const a = await data(c, d.agreement_id); for (const x of a.items ?? []) if (x.fleet_id) { const b = await clash(c, x.fleet_id, a.from_date, d.to_date, d.agreement_id); if (b) throw new Fail(`${x.description} is booked in ${b.no} from ${b.from}`) } }
  if (r.doctype === 'deposit_refund' && n(d.amount) + n(d.adjusted) > n(await held(c, d.agreement_id)) + 0.01) throw new Fail(`Only ₹${(await held(c, d.agreement_id)).toFixed(2)} of deposit is held for this agreement`)
  if (['asset_disposal'].includes(r.doctype)) { const a = await data(c, d.asset_id); if (a.status === 'Disposed') throw new Fail('This asset is already disposed'); if (!n(d.cost)) throw new Fail('Press "Calculate book value" first') }
  if (r.doctype === 'emd_refund') { const e = await c.t.one("select p.amount::float8 paid, coalesce((select sum(amount+coalesce((data->>'forfeited')::numeric,0)) from records where doctype='emd_refund' and status='submitted' and data->>'emd_id'=$1),0)::float8 back from records p where p.id=$1::uuid", [d.emd_id]); if (e && n(d.amount) + n(d.forfeited) > e.paid - e.back + 0.01) throw new Fail('Refund is more than the EMD still pending') }
  if (r.doctype === 'payroll_voucher') { const p = await c.t.one("select no from records where doctype='payroll_voucher' and status='submitted' and company_id=$1 and data->>'month'=$2 and id<>$3 and exists (select 1 from jsonb_array_elements(data->'rows') x where x->>'employee_id'=any($4::text[]))", [c.company, d.month, r.id, d.rows.map((x: Row) => x.employee_id)]); if (p) throw new Fail(`Salary for this month is already in ${p.no}`) }
  if (r.doctype === 'depreciation_schedule') { const p = await c.t.one("select no from records where doctype='depreciation_schedule' and status='submitted' and company_id=$1 and data->>'period_from'<=$3 and data->>'period_to'>=$2", [c.company, d.period_from, d.period_to]); if (p) throw new Fail(`Depreciation for this period is already in ${p.no}`) }
  return warn
}
const held = async (c: Ctx, ag: string) => (await c.t.one("select coalesce(sum(case when doctype='deposit_receipt' then amount else -(amount+coalesce((data->>'adjusted')::numeric,0)) end),0)::float8 h from records where doctype in ('deposit_receipt','deposit_refund') and status='submitted' and data->>'agreement_id'=$1", [ag]))!.h
export async function clash(c: Ctx, fleet: string, from: string, to: string, not?: string) {
  return c.t.one(`select no, data->>'from_date' "from", data->>'to_date' "to" from records a where doctype='rental_agreement' and status='submitted' and id<>$4 and coalesce(data->>'status','') not in ('Returned','Closed') and data->>'from_date'<=$3 and data->>'to_date'>=$2 and exists (select 1 from jsonb_array_elements(data->'items') x where x->>'fleet_id'=$1) limit 1`, [fleet, from, to, not ?? '00000000-0000-0000-0000-000000000000'])
}
const fleet = async (c: Ctx, ids: (string | undefined)[], status: string) => { for (const i of ids) if (i) await patch(c, i, { status }) }

export async function afterSubmit(c: Ctx, r: Rec) {
  const d = r.data, items: Row[] = d.items ?? []
  switch (r.doctype) {
    case 'quotation': if (d.enquiry_id) await patch(c, d.enquiry_id, { status: 'Quoted' }); break
    case 'sales_order': {
      const q = d.quotation_id || (await data(c, d.customer_po_id)).quotation_id
      if (q) { await patch(c, q, { outcome: 'Won' }); const e = (await data(c, q)).enquiry_id; if (e) { await patch(c, e, { status: 'Won' }); const l = (await data(c, e)).lead_id; if (l) await patch(c, l, { status: 'Converted', customer_id: d.customer_id }) } } break
    }
    case 'so_amendment': case 'po_amendment': {
      const id = d.so_id ?? d.po_id, o = await data(c, id), doc = await c.t.one('select doctype from records where id=$1', [id])
      await patch(c, r.id, { _before: { items: o.items, delivery_date: o.delivery_date, taxable: o.taxable, cgst: o.cgst, sgst: o.sgst, igst: o.igst, total: o.total, round_off: o.round_off } })
      await replaceItems(c, id, doc!.doctype, { items: d.items, ...(d.delivery_date ? { delivery_date: d.delivery_date } : {}), taxable: d.taxable, cgst: d.cgst, sgst: d.sgst, igst: d.igst, total: d.total, round_off: d.round_off }); break
    }
    case 'tax_invoice': case 'export_invoice': case 'service_invoice': await adjustAdvance(c, r); if (d.ticket_id) await patch(c, d.ticket_id, { status: 'Closed' }); break
    case 'commissioning_report': if (d.serial_id) await patch(c, d.serial_id, { commissioned_on: d.commissioned_on, warranty_from: d.commissioned_on, warranty_to: addDays(addMonths(d.commissioned_on, n(d.warranty_months)), -1), customer_id: d.customer_id, ...(d.site ? { site: d.site } : {}) }); break
    case 'warranty_certificate': if (d.serial_id) await patch(c, d.serial_id, { warranty_from: d.warranty_from, warranty_to: d.warranty_to }); break
    case 'amc_contract': if (d.serial_id) await patch(c, d.serial_id, { amc_to: d.to_date }); if (d.renewal_of) for (const x of await c.t.q("select id from records where doctype='amc_renewal' and data->>'amc_id'=$1", [d.renewal_of])) await patch(c, x.id, { status: 'Renewed' }); break
    case 'production_completion_report': await patch(c, d.job_card_id, { stage: 'Completed' }); break
    case 'material_issue_slip': if (d.requisition_id) await patch(c, d.requisition_id, { status: 'Issued' }); { const j = await data(c, d.job_card_id); if (j.stage === 'Not Started' || !j.stage) await patch(c, d.job_card_id, { stage: 'Fabrication' }) } break
    case 'purchase_order': if (d.indent_id) await patch(c, d.indent_id, { status: 'Ordered' }); break
    case 'rental_agreement': await patch(c, r.id, { status: 'Confirmed' }); await fleet(c, items.map(x => x.fleet_id), 'Booked'); if (d.rental_quotation_id) { const e = (await data(c, d.rental_quotation_id)).enquiry_id; if (e) await patch(c, e, { status: 'Confirmed' }) } break
    case 'rental_dispatch_challan': await patch(c, d.agreement_id, { status: 'On Rent' }); await fleet(c, items.map(x => x.fleet_id), 'On Rent'); break
    case 'rental_extension': await patch(c, r.id, { _before: (await data(c, d.agreement_id)).to_date }); await patch(c, d.agreement_id, { to_date: d.to_date }); break
    case 'rental_return_note': await patch(c, d.agreement_id, { status: 'Returned' }); await fleet(c, items.map(x => x.fleet_id), 'Under Inspection'); break
    case 'return_inspection_damage_report': await fleet(c, [d.fleet_id], d.machine_status); break
    case 'deposit_refund': await patch(c, d.agreement_id, { status: 'Closed' }); break
    case 'rental_invoice': if (d.agreement_id) { await patch(c, r.id, { _before: (await data(c, d.agreement_id)).billed_till ?? null }); await patch(c, d.agreement_id, { billed_till: d.period_to }) } break
    case 'asset_purchase': { const a = await save(c, 'asset_register', null, { date: r.date, name: d.asset_name, category: d.category, purchase_date: r.date, cost: d.itc === 'Ineligible' ? r2(n(d.taxable) + n(d.cgst) + n(d.sgst) + n(d.igst)) : d.taxable, method: d.method || 'SLM', life_years: d.life_years, rate: d.rate_wdv, residual_pct: 5, status: 'In Use', ledger_id: d.expense_ledger_id }, true); await patch(c, r.id, { _asset: a.id }); break }
    case 'asset_disposal': await patch(c, d.asset_id, { status: 'Disposed', _disposed_on: r.date }); break
  }
  emit('submitted', r)
}
async function replaceItems(c: Ctx, id: string, doctype: string, p: Row) {
  const allowed = DOCS[doctype].lines[0].fields.map(f => f.key)
  await patch(c, id, { ...p, items: (p.items ?? []).map((x: Row) => Object.fromEntries(Object.entries(x).filter(([k]) => allowed.includes(k)))) })
  await c.t.q('update records set amount=$2 where id=$1', [id, n(p.total)])
}
/** Advances received against the same order are knocked off the new invoice automatically. */
async function adjustAdvance(c: Ctx, r: Rec) {
  const d = r.data; if (!d.so_id && !d.pi_id) return
  const adv = await c.t.q("select no from records where doctype='advance_receipt' and status='submitted' and company_id=$1 and ((data->>'so_id')=$2 or (data->>'pi_id')=$3) order by date", [c.company, d.so_id ?? '-', d.pi_id ?? '-'])
  let left = n((await c.t.one('select sum(dr-cr)::float8 b from gl where record_id=$1 and ledger_id=$2 and bill_ref=$3', [r.id, d.customer_id, r.no]))?.b)
  for (const a of adv) {
    const p = (await c.t.q(`select pending from (${BILLS_SQL}) b where ledger_id=$3 and bill_ref=$4`, [c.company, '2999-12-31', d.customer_id, a.no]))[0]
    const use = r2(Math.min(left, -n(p?.pending))); if (use <= 0) continue
    for (const [ref, dr, cr] of [[a.no, use, 0], [r.no, 0, use]] as const) await c.t.q('insert into gl(company_id,record_id,date,ledger_id,dr,cr,bill_ref,narration) values ($1,$2,$3,$4,$5,$6,$7,$8)', [c.company, r.id, r.date, d.customer_id, dr, cr, ref, `Advance ${a.no} adjusted against ${r.no}`])
    left = r2(left - use)
  }
}
export { adjustAdvance }

export async function afterCancel(c: Ctx, r: Rec) {
  const d = r.data, items: Row[] = d.items ?? []
  switch (r.doctype) {
    case 'so_amendment': case 'po_amendment': if (d._before) await replaceItems(c, d.so_id ?? d.po_id, d.so_id ? 'sales_order' : 'purchase_order', d._before); break
    case 'rental_agreement': await fleet(c, items.map(x => x.fleet_id), 'Available'); break
    case 'rental_dispatch_challan': await patch(c, d.agreement_id, { status: 'Confirmed' }); await fleet(c, items.map(x => x.fleet_id), 'Booked'); break
    case 'rental_return_note': await patch(c, d.agreement_id, { status: 'On Rent' }); await fleet(c, items.map(x => x.fleet_id), 'On Rent'); break
    case 'rental_extension': await patch(c, d.agreement_id, { to_date: d._before }); break
    case 'rental_invoice': if (d.agreement_id) await patch(c, d.agreement_id, { billed_till: d._before ?? null }); break
    case 'deposit_refund': await patch(c, d.agreement_id, { status: 'Returned' }); break
    case 'return_inspection_damage_report': await fleet(c, [d.fleet_id], 'Under Inspection'); break
    case 'asset_disposal': await patch(c, d.asset_id, { status: 'In Use', _disposed_on: null }); break
    case 'asset_purchase': if (d._asset) await patch(c, d._asset, { status: 'Disposed', _disposed_on: r.date }); break
    case 'production_completion_report': await patch(c, d.job_card_id, { stage: 'Testing' }); break
    case 'purchase_order': if (d.indent_id) await patch(c, d.indent_id, { status: 'Open' }); break
    case 'sales_order': if (d.quotation_id) await patch(c, d.quotation_id, { outcome: 'Open' }); break
  }
  emit('cancelled', r)
}
const FREQ: Record<string, (d: string) => string> = { Daily: d => addDays(d, 1), Weekly: d => addDays(d, 7), Monthly: d => addMonths(d, 1), Quarterly: d => addMonths(d, 3), 'Half-Yearly': d => addMonths(d, 6), Yearly: d => addMonths(d, 12) }
export async function afterSave(c: Ctx, r: Rec, prev?: Rec) {
  const d = r.data, set = async (p: Row) => { await patch(c, r.id, p); Object.assign(d, p); r.rev++ }
  switch (r.doctype) {
    case 'service_ticket': { const m = await data(c, d.serial_id), cov = !d.serial_id ? 'Chargeable' : m.warranty_to >= r.date ? 'Under Warranty' : m.amc_to >= r.date ? 'Under AMC' : 'Chargeable'; if (d.coverage !== cov) await set({ coverage: cov }); if (d.status === 'Resolved' && !d.resolved_on) await set({ resolved_on: today() }); break }
    case 'engineer_schedule': if (d.ticket_id && !prev) await patch(c, d.ticket_id, { status: 'Assigned', engineer_id: d.engineer_id }); break
    case 'site_visit_report': if (d.schedule_id) await patch(c, d.schedule_id, { status: 'Done' }); if (d.ticket_id && !prev) await patch(c, d.ticket_id, { status: 'In Progress' }); break
    case 'job_completion_sign_off': if (d.ticket_id) await patch(c, d.ticket_id, { status: 'Resolved', resolved_on: d.completed_on }); break
    case 'installation_report': if (d.request_id) await patch(c, d.request_id, { status: 'Done' }); break
    case 'maintenance_log': if (!prev) { const m = await data(c, d.machine_id), next = d.next_due || (FREQ[m.frequency] ?? FREQ.Monthly)(r.date); await patch(c, d.machine_id, { last_done: r.date, due: next }); if (d.breakdown_id) await patch(c, d.breakdown_id, { status: 'Closed' }); if (!d.next_due) await set({ next_due: next }) } break
    case 'call_log': case 'visit_report': case 'follow_up':
      if (d.next_date && prev?.data.next_date !== d.next_date) await save(c, 'follow_up', null, { subject: `Next step: ${d.subject ?? d.purpose ?? d.person ?? r.title}`, customer_id: d.customer_id, lead_id: d.lead_id, quotation_id: d.quotation_id, due: d.next_date, status: 'Open', assigned_to: d.assigned_to ?? d.by_employee, mode: 'Call' }, true)
      if (d.lead_id && !prev) { const l = await data(c, d.lead_id); if (l.status === 'New') await patch(c, d.lead_id, { status: 'Contacted' }) } break
    case 'enquiry': case 'rental_enquiry': if (d.lead_id && !prev) await patch(c, d.lead_id, { status: 'Qualified', customer_id: d.customer_id }); break
    case 'incoming_inspection': break
    case 'standard_bom': case 'order_wise_bom': { const t = r2((d.items ?? []).reduce((a: number, x: Row) => a + n(x.amount), 0)); if (t !== d.total) await set({ total: t }); break }
    case 'create_financial_year': if (d.end <= d.start) throw new Fail('Year end must be after its start'); break
    case 'employee': if (d.group_id && !prev) break
  }
  if (!prev) emit('created', r)
}
