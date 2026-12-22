import { DOCS } from '../../shared/docs.ts'
import { n, r2, type Row } from '../../shared/calc.ts'
import { Fail, addDays } from './core.ts'
import type { Q } from './db.ts'

export interface Rec { id: string; doctype: string; company_id: string; no: string | null; date: string; fy: string; title: string; party_id: string | null; amount: number; status: string; data: Row; rev: number }
interface Gl { ledger: string; dr: number; cr: number; bill?: string; due?: string; cc?: string; text?: string; date?: string }
interface St { item: string; godown: string; batch?: string; expiry?: string; qty: number; value: number }

const cache = new Map<string, string>()
export const clearLedgerCache = () => cache.clear()
/** Record id of a system ledger / godown by its code. */
export async function sys(t: Q, code: string, doctype = 'ledgers'): Promise<string> {
  const k = doctype + ':' + code
  if (!cache.has(k)) { const r = await t.one("select id from records where doctype=$1 and data->>'code'=$2 limit 1", [doctype, code]); if (!r) throw new Fail(`System record "${code}" is missing`, 500); cache.set(k, r.id) }
  return cache.get(k)!
}
export async function avgCost(t: Q, company: string, item: string, date: string) {
  const r = await t.one('select sum(qty)::float8 q, sum(value)::float8 v from stock where company_id=$1 and item_id=$2 and date<=$3', [company, item, date])
  if (r && r.q > 0.0001) return r.v / r.q
  const i = await t.one("select data->>'purchase_rate' p from records where id=$1", [item]); return n(i?.p)
}

export async function buildGl(t: Q, rec: Rec): Promise<Gl[]> {
  const def = DOCS[rec.doctype], d = rec.data, out: Gl[] = []
  if (!def.gl) return out
  const k = d.currency_id ? n(d.ex_rate) || 1 : 1, cc = d.cost_centre_id || undefined, me = rec.no!
  // Signed posting: a negative debit becomes a credit.
  const put = (ledger: string | undefined, amt: number, o: Partial<Gl> = {}) => { const a = r2(amt); if (!a) return; if (!ledger) throw new Fail('Choose the ledger / account for this voucher'); out.push({ ledger, dr: a > 0 ? a : 0, cr: a < 0 ? -a : 0, cc, ...o }) }
  const dr = async (l: string, a: number, o?: Partial<Gl>) => put(await sys(t, l), a, o)
  const cr = async (l: string, a: number, o?: Partial<Gl>) => put(await sys(t, l), -a, o)
  const balance = () => -r2(out.reduce((a, g) => a + g.dr - g.cr, 0))
  const due = d.due_date || (n(d.credit_days) ? addDays(d.bill_date || rec.date, n(d.credit_days)) : rec.date)
  const against = async (id?: string, field = 'no') => id ? (await t.one('select no, data from records where id=$1', [id]))?.[field] : undefined

  const outward = async (income: string, sign = 1, bill = me) => {
    const l = d.income_ledger_id || (await sys(t, income))
    put(l, -sign * n(d.taxable) * k)
    if (!d.reverse_charge) { await cr('out_cgst', sign * n(d.cgst) * k); await cr('out_sgst', sign * n(d.sgst) * k); await cr('out_igst', sign * n(d.igst) * k) }
    await cr('tcs_payable', sign * n(d.tcs) * k); await cr('round', sign * n(d.round_off) * k)
    put(d.customer_id, balance(), { bill, due, cc: undefined })
  }
  const inward = async (expense: string, sign = 1, bill?: string) => {
    const l = d.expense_ledger_id || (await sys(t, expense)), tax = n(d.cgst) + n(d.sgst) + n(d.igst), blocked = d.itc === 'Ineligible'
    if (rec.doctype === 'expense_voucher') for (const x of d.items) put(x.ledger_id, x.amount * k); else put(l, sign * n(d.taxable) * k)
    if (blocked) put(rec.doctype === 'expense_voucher' ? d.items[0]?.ledger_id : l, sign * tax * k)
    else { await dr('in_cgst', sign * n(d.cgst) * k); await dr('in_sgst', sign * n(d.sgst) * k); await dr('in_igst', sign * n(d.igst) * k) }
    if (d.reverse_charge) { await cr('out_cgst', sign * n(d.cgst) * k); await cr('out_sgst', sign * n(d.sgst) * k); await cr('out_igst', sign * n(d.igst) * k) }
    await dr('round', sign * n(d.round_off) * k)
    if (sign > 0) await cr('tds_payable', n(d.tds_amount) * k)
    if (rec.doctype === 'expense_voucher') put(d.account_id, balance(), { cc: undefined }); else put(d.supplier_id, balance(), { bill, due, cc: undefined })
  }
  /** Party side of a receipt (+1) or payment (-1): one entry per bill, the rest on account. */
  const party = (s: 1 | -1, total: number, date?: string) => {
    let left = total
    for (const b of d.bills ?? []) if (n(b.amount)) { put(d.party_id, -s * n(b.amount), { bill: b.bill_ref, date }); left = r2(left - n(b.amount)) }
    if (left < -0.009) throw new Fail('Bill-wise adjustment is more than the voucher amount')
    put(d.party_id, -s * left, { bill: me, date })
  }
  switch (def.gl) {
    case 'sale': await outward('sales'); break
    case 'sale_export': await outward('sales_export'); break
    case 'rental': await outward('rental_inc'); break
    case 'service': await outward('service_inc'); break
    case 'damage': await outward('damage_inc'); break
    case 'credit_note': await outward('sales', -1, (await against(d.invoice_id)) ?? me); break
    case 'debit_note': await outward('sales', 1, (await against(d.invoice_id)) ?? me); break
    case 'purchase': await inward('purchase', 1, d.bill_no); break
    case 'jobwork_bill': await inward('jobwork', 1, d.bill_no); break
    case 'purchase_dn': await inward('purchase', -1, ((await against(d.purchase_invoice_id, 'data')) as any)?.bill_no ?? me); break
    case 'asset_buy': d.expense_ledger_id ??= await sys(t, d.category === 'Rental Fleet' ? 'rental_fleet' : 'fixed'); await inward('fixed', 1, d.bill_no); break
    case 'expense': await inward('general'); break
    case 'petty': for (const x of d.items) put(x.ledger_id, n(x.amount), { text: x.description }); await cr('petty', n(d.total)); break
    case 'advance': put(d.account_id, n(d.amount)); put(d.customer_id, -n(d.amount), { bill: me }); break
    case 'receipt': put(d.account_id, n(d.amount)); await dr('tds_recv', n(d.tds_amount)); party(1, n(d.amount) + n(d.tds_amount)); break
    case 'payment': put(d.account_id, -n(d.amount)); party(-1, n(d.amount)); break
    case 'post_dated': { const s = d.type === 'Receipt' ? 1 : -1; put(d.account_id, s * n(d.amount), { date: d.effective_on }); party(s, n(d.amount), d.effective_on); break }
    case 'contra': put(d.to_account_id, n(d.amount)); put(d.from_account_id, -n(d.amount)); break
    case 'jv': case 'reversing':
      for (const x of d.entries ?? []) {
        put(x.ledger_id, n(x.dr) - n(x.cr), { cc: x.cost_centre_id || undefined, bill: x.bill_ref || undefined, text: x.narration || d.narration, due: x.due_date || undefined })
        if (def.gl === 'reversing') put(x.ledger_id, n(x.cr) - n(x.dr), { cc: x.cost_centre_id || undefined, text: 'Reversal of ' + me, date: d.reverse_on })
      } break
    case 'emd_pay': await dr('emd', n(d.amount)); put(d.account_id, -n(d.amount)); break
    case 'emd_refund': put(d.account_id, n(d.amount)); await dr('general', n(d.forfeited), { text: 'EMD forfeited' }); await cr('emd', n(d.amount) + n(d.forfeited)); break
    case 'deposit_in': put(d.account_id, n(d.amount)); await cr('deposit_recv', n(d.amount)); break
    case 'deposit_out': await dr('deposit_recv', n(d.amount) + n(d.adjusted)); put(d.account_id, -n(d.amount)); put(d.customer_id, -n(d.adjusted), { bill: me }); break
    case 'open_stock': break
    case 'gst_pay': await dr('out_cgst', n(d.cgst)); await dr('out_sgst', n(d.sgst)); await dr('out_igst', n(d.igst)); await dr('general', n(d.interest) + n(d.late_fee), { text: 'GST interest / late fee' }); put(d.account_id, -n(d.amount)); break
    case 'tds': put(d.party_id, n(d.amount), { bill: d.bill_ref || me }); await cr('tds_payable', n(d.amount)); break
    case 'tcs': put(d.party_id, n(d.amount), { bill: d.bill_ref || me }); await cr('tcs_payable', n(d.amount)); break
    case 'tds_pay': await dr(d.tax === 'TCS' ? 'tcs_payable' : 'tds_payable', n(d.tax_amount)); await dr('general', n(d.interest), { text: 'Interest on late deposit' }); put(d.account_id, -n(d.amount)); break
    case 'asset_sell': {
      const a = await t.one('select data from records where id=$1', [d.asset_id])
      if (n(d.amount)) put(d.account_id, n(d.amount)); await dr('acc_dep', n(d.accumulated)); put(a?.data.ledger_id || (await sys(t, a?.data.category === 'Rental Fleet' ? 'rental_fleet' : 'fixed')), -n(d.cost)); await dr('asset_pl', balance()); break
    }
    case 'depreciation': await dr('depreciation', n(d.total)); await cr('acc_dep', n(d.total)); break
    case 'payroll': {
      const s = (f: string) => r2(d.rows.reduce((a: number, x: Row) => a + n(x[f]), 0)), er = s('er_eps') + s('er_epf')
      await dr('salary', s('gross')); await dr('er_pf', er); await dr('er_esi', s('er_esi'))
      await cr('pf_payable', s('pf') + er); await cr('esi_payable', s('esi') + s('er_esi')); await cr('pt_payable', s('pt')); await cr('tds_payable', s('tds')); await cr('staff_adv', s('advance'))
      for (const x of d.rows) { put(x.employee_id, -n(x.net), { bill: me }); if (d.paid_from) put(x.employee_id, n(x.net), { bill: me }) }
      if (d.paid_from) put(d.paid_from, -s('net')); break
    }
    case 'advance_staff': await dr('staff_adv', n(d.amount)); put(d.account_id, -n(d.amount)); break
    case 'tada': await dr('travel', n(d.total)); put(d.employee_id, -n(d.total), { bill: me }); break
    case 'bonus': await dr('bonus', n(d.total)); for (const x of d.rows) put(x.employee_id, -n(x.amount), { bill: me }); break
    case 'gratuity': await dr('gratuity', n(d.amount)); put(d.employee_id, -n(d.amount), { bill: me }); break
    case 'fnf': await dr('salary', n(d.salary_due) + n(d.leave_encashment) - n(d.notice_recovery) - n(d.other_deduction)); await dr('bonus', n(d.bonus)); await dr('gratuity', n(d.gratuity)); await cr('staff_adv', n(d.advance_recovery)); put(d.employee_id, -n(d.amount), { bill: me }); break
    default: throw new Fail('No posting rule for ' + def.gl, 500)
  }
  const diff = balance()
  if (Math.abs(diff) > 0.05) throw new Fail(`Entry does not balance (difference ${diff.toFixed(2)})`)
  if (diff) await dr('round', diff)
  return out
}

const COSTED = new Set(['m17_opening_stock', 'material_in', 'fg_receipt_note', 'scrap_note', 'stock_adjustment'])
export async function buildStock(t: Q, rec: Rec): Promise<St[]> {
  const def = DOCS[rec.doctype], d = rec.data, out: St[] = []
  if (!def.stock) return out
  const main = await sys(t, 'main', 'godown'), jw = await sys(t, 'jobworker', 'godown')
  const ids = [...new Set([...(d.items ?? []), ...(d.consumed ?? [])].map((x: Row) => x.item_id).filter(Boolean))]
  const services = new Set((await t.q("select id from records where id = any($1::uuid[]) and data->>'type'='Service'", [ids])).map(r => r.id))
  const cost = (item: string) => avgCost(t, rec.company_id, item, rec.date)
  const k = d.currency_id ? n(d.ex_rate) || 1 : 1
  const put = async (x: Row, qty: number, rate?: number, godown?: string) => {
    if (!x.item_id || services.has(x.item_id) || !qty) return
    out.push({ item: x.item_id, godown: godown ?? (x.godown_id || main), batch: x.batch || undefined, expiry: x.expiry || undefined, qty, value: r2(qty * (rate ?? (await cost(x.item_id)))) })
  }
  const items: Row[] = d.items ?? []
  switch (def.stock) {
    case 'out': for (const x of items) await put(x, -n(x.qty)); break
    case 'in': for (const x of items) await put(x, n(x.qty), COSTED.has(rec.doctype) && n(x.rate) ? n(x.rate) : undefined); break
    case 'invoice_out': if (d.update_stock && !d.dc_id) for (const x of items) await put(x, -n(x.qty)); break
    case 'invoice_in': if (d.update_stock && !d.grn_id) for (const x of items) await put(x, n(x.qty), n(x.amount) / (n(x.qty) || 1) * k); break
    case 'grn': if (!d.qc_hold) for (const x of items) await put(x, n(x.qty), n(x.rate) || undefined); break
    case 'inspection': { const g = d.grn_id && (await t.one('select data from records where id=$1', [d.grn_id])); if (g?.data.qc_hold) for (const x of items) await put(x, n(x.accepted), n(x.rate) || undefined); break }
    case 'transfer': for (const x of items) { const c = await cost(x.item_id); await put(x, -n(x.qty), c, d.from_godown_id); await put(x, n(x.qty), c, d.to_godown_id) } break
    case 'jw_out': for (const x of items) { const c = await cost(x.item_id); await put(x, -n(x.qty), c); await put(x, n(x.qty), c, jw) } break
    case 'jw_in': for (const x of items) { const c = await cost(x.item_id); await put(x, -(n(x.qty) + n(x.scrap_qty)), c, jw); await put(x, n(x.qty), c) } break
    case 'journal': {
      for (const x of d.consumed ?? []) await put(x, -n(x.qty))
      const used = -out.reduce((a, s) => a + s.value, 0) + n(d.extra_cost), free = items.filter(x => !n(x.rate)).reduce((a, x) => a + n(x.qty), 0), fixed = items.reduce((a, x) => a + n(x.qty) * n(x.rate), 0)
      for (const x of items) await put(x, n(x.qty), n(x.rate) || Math.max(0, used - fixed) / (free || 1)); break
    }
    case 'tally': for (const x of items) await put(x, n(x.qty), n(x.qty) > 0 ? n(x.amount) / n(x.qty) : undefined); break
    case 'physical': for (const x of items) {
      const b = await t.one('select coalesce(sum(qty),0)::float8 q from stock where company_id=$1 and item_id=$2 and godown_id=$3 and date<=$4', [rec.company_id, x.item_id, x.godown_id || main, rec.date])
      await put(x, r2(n(x.qty) - b!.q))
    } break
  }
  return out
}
export async function post(t: Q, rec: Rec): Promise<string[]> {
  const warn: string[] = []
  const st = await buildStock(t, rec)
  for (const s of st) await t.q('insert into stock(company_id,record_id,date,item_id,godown_id,batch,expiry,qty,value) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [rec.company_id, rec.id, rec.date, s.item, s.godown, s.batch ?? null, s.expiry ?? null, s.qty, s.value])
  const gl = rec.doctype === 'm17_opening_stock' ? await openStockGl(t, rec, st) : await buildGl(t, rec)
  for (const g of gl) await t.q('insert into gl(company_id,record_id,date,ledger_id,dr,cr,bill_ref,due_date,cost_centre_id,narration) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [rec.company_id, rec.id, g.date ?? rec.date, g.ledger, g.dr, g.cr, g.bill ?? null, g.due ?? null, g.cc ?? null, (g.text ?? rec.data.narration ?? rec.data.remarks ?? null)?.slice(0, 500) ?? null])
  const outs = [...new Set(st.filter(s => s.qty < 0).map(s => s.item))]
  if (outs.length) for (const r of await t.q('select r.title, sum(s.qty)::float8 q from stock s join records r on r.id=s.item_id where s.company_id=$1 and s.item_id=any($2::uuid[]) group by 1 having sum(s.qty) < 0', [rec.company_id, outs])) warn.push(`Stock of ${r.title} is now negative (${r.q})`)
  return warn
}
async function openStockGl(t: Q, _r: Rec, st: St[]): Promise<Gl[]> { const v = r2(st.reduce((a, s) => a + s.value, 0)); return v ? [{ ledger: await sys(t, 'open_stock'), dr: v, cr: 0 }, { ledger: await sys(t, 'open_diff'), dr: 0, cr: v }] : [] }
export async function unpost(t: Q, id: string) { await t.q('delete from gl where record_id=$1', [id]); await t.q('delete from stock where record_id=$1', [id]) }
/** Pending amount per bill for party ledgers. Positive = receivable, negative = payable / advance. */
export const BILLS_SQL = `select g.ledger_id, r.title party, r.doctype ptype, coalesce(g.bill_ref,'On Account') bill_ref, min(g.date)::text bill_date, coalesce(min(g.due_date),min(g.date))::text due_date, sum(g.dr-g.cr)::float8 pending, sum(greatest(g.dr,g.cr)) filter (where g.due_date is not null)::float8 billed
  from gl g join records r on r.id=g.ledger_id where g.company_id=$1 and g.date<=$2 and r.doctype in ('customer','supplier','transporter','employee') group by 1,2,3,4 having abs(sum(g.dr-g.cr))>0.009`
