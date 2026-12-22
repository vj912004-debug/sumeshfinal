import { DOCS } from './docs.ts'
import type { DocDef } from './dsl.ts'
export type Row = Record<string, any>
export const n = (v: unknown) => { const x = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(/,/g, '')); return Number.isFinite(x) ? x : 0 }
export const r2 = (v: number) => Math.round((v + Math.sign(v) * 1e-9) * 100) / 100
const sum = (rows: Row[] | undefined, k: string) => (rows ?? []).reduce((a, r) => a + n(r[k]), 0)

/** Recalculates line amounts, GST split and totals. Runs in the browser while typing and again on the server, where it is final. */
export function calc(key: string, input: Row, companyState?: string): Row {
  const def = DOCS[key]; if (!def) return input
  const d: Row = { ...input }
  for (const l of def.lines) {
    const has = (k: string) => l.fields.some(f => f.key === k)
    if (!d[l.key]) d[l.key] = []
    d[l.key] = d[l.key].map((x: Row) => has('amount') && l.fields.find(f => f.key === 'amount')?.ro ? { ...x, amount: r2(n(x.qty) * n(x.rate) * (1 - n(x.disc) / 100)) } : x)
  }
  if (def.tax) {
    const inter = !!(d.pos && companyState && d.pos !== companyState) || key === 'export_invoice' || d.pos === 'Outside India'
    const noTax = key === 'export_invoice' && d.export_type !== 'With IGST'
    let cgst = 0, sgst = 0, igst = 0, taxable = 0
    for (const x of d.items ?? []) {
      const a = n(x.amount), g = noTax ? 0 : n(x.gst); taxable += a
      if (inter) igst += r2(a * g / 100); else { const h = r2(a * g / 200); cgst += h; sgst += h }
    }
    d.taxable = r2(taxable); d.cgst = r2(cgst); d.sgst = r2(sgst); d.igst = r2(igst)
    const charged = d.reverse_charge ? 0 : cgst + sgst + igst
    d.tcs = d.tcs_id ? r2((taxable + charged) * n(d.tcs_rate) / 100) : 0
    const raw = taxable + charged + d.tcs
    d.total = Math.round(r2(raw)); d.round_off = r2(d.total - raw)
    if (key === 'export_invoice') { d.total = r2(raw); d.round_off = 0 }
    if (def.tax === 'in' && def.gl) d.tds_amount = d.tds_id ? r2(taxable * n(d.tds_rate) / 100) : 0
  } else if (def.fields.some(f => f.key === 'total')) d.total = r2(sum(d.items, 'amount'))
  switch (key) {
    case 'cost_sheet': {
      d.material_cost = r2(sum(d.items, 'amount'))
      const base = d.material_cost + n(d.labour)
      d.total_cost = r2(base * (1 + n(d.overhead_pct) / 100) + n(d.freight))
      d.total = r2(d.total_cost * (1 + n(d.margin_pct) / 100)); break
    }
    case 'salary_structure': d.gross = r2(['basic', 'da', 'hra', 'conveyance', 'special', 'other'].reduce((a, k) => a + n(d[k]), 0)); break
    case 'payroll_voucher':
      d.rows = d.rows.map((x: Row) => { const gross = r2(n(x.basic) + n(x.hra) + n(x.allowances) + n(x.ot)); return { ...x, gross, net: r2(gross - n(x.pf) - n(x.esi) - n(x.pt) - n(x.tds) - n(x.advance)) } })
      d.total_gross = r2(sum(d.rows, 'gross')); d.total_net = r2(sum(d.rows, 'net')); break
    case 'bonus': d.total = r2(sum(d.rows, 'amount')); break
    case 'leave_application': if (d.from_date && d.to_date) d.days = Math.max(0, Math.round((+new Date(d.to_date) - +new Date(d.from_date)) / 864e5) + 1); break
    case 'gst_payment_challan': d.amount = r2(n(d.cgst) + n(d.sgst) + n(d.igst) + n(d.interest) + n(d.late_fee)); break
    case 'tds_challan': d.amount = r2(n(d.tax_amount) + n(d.interest)); break
    case 'full_final_settlement': d.amount = r2(n(d.salary_due) + n(d.leave_encashment) + n(d.bonus) + n(d.gratuity) - n(d.notice_recovery) - n(d.advance_recovery) - n(d.other_deduction)); break
    case 'gratuity': if (d.join_date && d.exit_date) { const y = (+new Date(d.exit_date) - +new Date(d.join_date)) / (365.25 * 864e5); d.years = Math.max(0, y % 1 >= 0.5 ? Math.ceil(y) : Math.floor(y)) } break
  }
  return d
}
export const docTotal = (def: DocDef, d: Row) => n(def.tax || def.fields.some(f => f.key === 'total') ? d.total : d.amount ?? d.total_net ?? 0)

export interface Problem { field: string; message: string }
const RX: Record<string, [RegExp, string]> = {
  gstin: [/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'is not a valid GSTIN'], pan: [/^[A-Z]{5}\d{4}[A-Z]$/, 'is not a valid PAN'], ifsc: [/^[A-Z]{4}0[A-Z0-9]{6}$/, 'is not a valid IFSC'],
  email: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'is not a valid email'], phone: [/^\+?[\d\s-]{7,16}$/, 'is not a valid phone number'], date: [/^\d{4}-\d{2}-\d{2}$/, 'is not a valid date'], month: [/^\d{4}-\d{2}$/, 'is not a valid month'],
}
/** GSTIN check digit (mod-36). */
export function gstinOk(g: string) {
  const C = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'; let s = 0
  for (let i = 0; i < 14; i++) { const p = C.indexOf(g[i]) * (i % 2 ? 2 : 1); s += Math.floor(p / 36) + (p % 36) }
  return C[(36 - (s % 36)) % 36] === g[14]
}
export function validate(key: string, d: Row, features: Record<string, boolean> = {}): Problem[] {
  const def = DOCS[key]; const out: Problem[] = []
  const check = (fields: DocDef['fields'], row: Row, path: string, where: string) => {
    for (const f of fields) {
      if (f.feat && features[f.feat] === false) continue
      const v = row[f.key]; const empty = v === undefined || v === null || v === ''
      if (f.req && empty) { out.push({ field: path + f.key, message: `${where}${f.label} is required` }); continue }
      if (empty) continue
      const rx = RX[f.type]
      if (rx && !rx[0].test(String(v))) out.push({ field: path + f.key, message: `${where}${f.label} ${rx[1]}` })
      else if (f.type === 'gstin' && !gstinOk(String(v))) out.push({ field: path + f.key, message: `${where}${f.label} check digit is wrong` })
      if ((f.type === 'num' || f.type === 'money') && !Number.isFinite(Number(v))) out.push({ field: path + f.key, message: `${where}${f.label} must be a number` })
      if (f.type === 'select' && !f.options!.includes(String(v))) out.push({ field: path + f.key, message: `${where}${f.label} has an unknown option` })
    }
  }
  check(def.fields, d, '', '')
  for (const l of def.lines) {
    const rows: Row[] = d[l.key] ?? []
    if (l.min && rows.length < l.min) out.push({ field: l.key, message: `${l.label}: add at least ${l.min} line${l.min > 1 ? 's' : ''}` })
    rows.forEach((x, i) => check(l.fields, x, `${l.key}.${i}.`, `${l.label} line ${i + 1}: `))
  }
  const entries = d.entries as Row[] | undefined
  if (def.lines.some(l => l.key === 'entries' && l.fields.some(f => f.key === 'dr')) && entries?.length) {
    const diff = r2(sum(entries, 'dr') - sum(entries, 'cr'))
    if (diff) out.push({ field: 'entries', message: `Debit and credit differ by ${Math.abs(diff).toFixed(2)}` })
  }
  for (const [a, b] of [['from_date', 'to_date'], ['period_from', 'period_to'], ['start', 'end']]) if (d[a] && d[b] && d[a] > d[b] && String(d[b]).length === 10) out.push({ field: b, message: 'End date is before start date' })
  return out
}
export function words(num: number): string {
  const O = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'], T = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety']
  const w = (x: number): string => x < 20 ? O[x] : x < 100 ? T[Math.floor(x / 10)] + (x % 10 ? ' ' + O[x % 10] : '') : x < 1000 ? O[Math.floor(x / 100)] + ' Hundred' + (x % 100 ? ' ' + w(x % 100) : '') : x < 1e5 ? w(Math.floor(x / 1000)) + ' Thousand' + (x % 1000 ? ' ' + w(x % 1000) : '') : x < 1e7 ? w(Math.floor(x / 1e5)) + ' Lakh' + (x % 1e5 ? ' ' + w(x % 1e5) : '') : w(Math.floor(x / 1e7)) + ' Crore' + (x % 1e7 ? ' ' + w(x % 1e7) : '')
  const a = Math.abs(num), i = Math.floor(a + 1e-9), p = Math.round((a - i) * 100)
  return (i ? w(i) : 'Zero') + (p ? ` and ${w(p)} Paise` : '') + ' Only'
}
export const inr = (v: unknown) => n(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const dmy = (s?: string | null) => s && /^\d{4}-\d{2}-\d{2}/.test(s) ? `${s.slice(8, 10)}-${s.slice(5, 7)}-${s.slice(0, 4)}` : s ?? ''
