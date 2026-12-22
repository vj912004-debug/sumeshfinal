import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Row } from '../../shared/calc.ts'
import { start, sum, type Kit } from './kit.ts'
let k: Kit, t: string, bank: string; const seen = new Set<string>()
beforeAll(async () => { k = await start(); t = k.core.today(); bank = k.x.bank.id; for (const r of await k.db.q("select distinct doctype from records where status='submitted'")) { const g = k.DOCS[r.doctype]?.gl; if (g) seen.add(g) } }); afterAll(() => k.close())
/** Submits a voucher and checks the exact ledger entries, by ledger code or party name; + is debit. */
const post = async (type: string, d: Row, want: Record<string, number>) => { const r = await k.make(type, { date: t, ...d }), g = await k.gl(r.id), got: Record<string, number> = {}; for (const x of g) { const n = x.t === 'ledgers' ? x.code ?? x.l : x.l; got[n] = Math.round(((got[n] ?? 0) + x.dr - x.cr) * 100) / 100 } expect(sum(g, 'dr')).toBe(sum(g, 'cr')); expect(got).toMatchObject(want); seen.add(k.DOCS[type].gl!); return r }
const line = (rate: number, gst = 18) => [{ description: 'x', hsn: '84219900', qty: 1, rate, gst }], S = 'Demo Steel Rolling Mills', M = 'Demo Metal Traders', R = 'Demo Rakesh (Sales)', B = 'Demo Bank Current A/c'

test('credit, debit and damage notes', async () => {
  const s = { customer_id: k.x.steel.id, pos: 'Gujarat' }, reason = (d: string) => k.DOCS[d].fields.find(f => f.key === 'reason')!.options![0]
  await post('credit_note', { ...s, invoice_id: k.x.sp.id, reason: reason('credit_note'), items: line(1000) }, { sales: 1000, out_cgst: 90, out_sgst: 90, [S]: -1180 }); await post('debit_note', { ...s, reason: reason('debit_note'), items: line(200) }, { sales: -200, out_cgst: -18, [S]: 236 }); await post('damage_invoice', { ...s, items: line(500) }, { damage_inc: -500, [S]: 590 })
  await post('purchase_debit_note', { supplier_id: k.x.metal.id, pos: 'Gujarat', reason: reason('purchase_debit_note'), items: line(100) }, { purchase: -100, in_cgst: -9, [M]: 118 })
})
test('export in foreign currency posts in rupees', async () => { const usd = (await k.make('currencies', { name: 'EUR', symbol: '€', rate: 88 })).id; await post('export_invoice', { customer_id: k.x.steel.id, pos: 'Outside India', currency_id: usd, ex_rate: 88, export_type: k.DOCS.export_invoice.fields.find(f => f.key === 'export_type')!.options!.find(o => o !== 'With IGST'), items: line(1000) }, { sales_export: -88000, [S]: 88000 }) })
test('journals with later dates', async () => {
  const L = await k.led('general'), P = await k.led('cash'), r = await post('reversing_journal', { reverse_on: k.core.addDays(t, 5), narration: 'accrual', entries: [{ ledger_id: L, dr: 700 }, { ledger_id: P, cr: 700 }] }, { general: 0, cash: 0 }); expect((await k.gl(r.id)).filter(x => x.date === k.core.addDays(t, 5))).toHaveLength(2)
  const p = await post('post_dated_voucher', { type: 'Receipt', effective_on: k.core.addDays(t, 9), account_id: bank, party_id: k.x.steel.id, amount: 5000 }, { [B]: 5000, [S]: -5000 }); expect(new Set((await k.gl(p.id)).map(x => x.date))).toEqual(new Set([k.core.addDays(t, 9)]))
})
test('deposits', async () => { const e = await k.db.one("select id from records where doctype='emd_payment' limit 1"); await post('emd_refund', { emd_id: e!.id, amount: 60000, forfeited: 4000, account_id: bank }, { [B]: 60000, general: 4000, emd: -64000 }); await post('deposit_refund', { agreement_id: k.x.ra.id, customer_id: k.x.psu.id, adjusted: 20000, amount: 180000, account_id: bank }, { deposit_recv: 200000, [B]: -180000, 'Demo State Power Utility': -20000 }) })
test('statutory payments', async () => {
  const tds = await k.one('tds_nature_of_payment', 'Contractor / Job work (company, firm)'), tcs = (await k.db.one("select id from records where doctype='tcs_nature_of_goods' limit 1"))!.id, mth = t.slice(0, 7)
  await post('tds_deduction_entry', { party_id: k.x.metal.id, tds_id: tds, base: 50000, rate: 2, amount: 1000 }, { tds_payable: -1000, [M]: 1000 }); await post('tcs_collection_entry', { party_id: k.x.steel.id, tcs_id: tcs, base: 10000, rate: 1, amount: 100 }, { tcs_payable: -100, [S]: 100 }); await post('tds_challan', { month: mth, tax: 'TDS', account_id: bank, tax_amount: 1000, interest: 15 }, { tds_payable: 1000, general: 15, [B]: -1015 })
  await post('gst_payment_challan', { month: mth, account_id: bank, cgst: 100, sgst: 100, igst: 50, interest: 10, late_fee: 40 }, { out_cgst: 100, out_sgst: 100, out_igst: 50, general: 50, [B]: -300 })
})
test('fixed assets: buy, depreciate, sell', async () => {
  const cat = k.DOCS.asset_purchase.fields.find(f => f.key === 'category')!.options!.find(o => o !== 'Rental Fleet')!, a = await post('asset_purchase', { supplier_id: k.x.metal.id, pos: 'Gujarat', asset_name: 'Lathe', category: cat, bill_no: 'A-1', bill_date: t, method: 'SLM', life_years: 10, items: line(100000) }, { fixed: 100000, in_cgst: 9000, [M]: -118000 }); void a
  const as = (await k.db.one("select id,data from records where doctype='asset_register' and title like '%Lathe%'"))!; expect(as).toBeTruthy(); const y = k.core.fyOf(t), dep = await k.load('depreciation', 'depreciation_schedule', { date: t, period_from: k.core.fyStart(y), period_to: t }); expect(dep.items.length).toBeGreaterThan(0); await post('depreciation_schedule', dep, { depreciation: sum(dep.items, 'amount'), acc_dep: -sum(dep.items, 'amount') })
  const w = await k.load('asset_wdv', 'asset_disposal', { date: t, asset_id: as.id }), acc = Number(w.accumulated ?? 0); await post('asset_disposal', { ...w, mode: k.DOCS.asset_disposal.fields.find(f => f.key === 'mode')!.options![0], amount: 90000, account_id: bank }, { [B]: 90000, fixed: -100000, ...(acc ? { acc_dep: acc } : {}) })
})
test('staff vouchers', async () => {
  const e = { employee_id: k.x.emp.sales.id }; await post('salary_advance', { ...e, amount: 6000, recover_monthly: 2000, account_id: bank }, { staff_adv: 6000, [B]: -6000 }); await post('ta_da_claim', { ...e, purpose: 'Visit', items: [{ on_date: t, particulars: 'Train', amount: 850 }] }, { travel: 850, [R]: -850 })
  await post('bonus', { year: k.core.fyOf(t), rate: 8.33, rows: [{ ...e, wages: 84000, amount: 6997 }] }, { bonus: 6997, [R]: -6997 }); await post('gratuity', { ...e, join_date: '2015-06-01', exit_date: t, last_basic: 26000, amount: 165000 }, { gratuity: 165000, [R]: -165000 }); const f = await k.make('full_final_settlement', { date: t, ...e, last_day: t, salary_due: 20000, advance_recovery: 6000, notice_recovery: 1000 }), g = await k.gl(f.id); seen.add('fnf'); expect(sum(g, 'dr')).toBe(sum(g, 'cr')); expect(g.find(x => x.l === R)!.cr).toBe(13000)
})
test('payroll: PF, ESI, professional tax and net pay', async () => { const p = (await k.db.one("select id,data from records where doctype='payroll_voucher' limit 1"))!, g = await k.gl(p.id); for (const r of p.data.rows) expect(Math.abs(r.gross - r.pf - r.esi - r.pt - (r.tds ?? 0) - (r.advance ?? 0) - r.net)).toBeLessThan(1.01); expect(sum(g, 'dr')).toBe(sum(g, 'cr')) })
test('no posting rule is left without a check', () => { expect([...new Set(Object.values(k.DOCS).map(d => d.gl).filter(Boolean))].filter(g => !seen.has(g!))).toEqual([]) })
