import { STATES } from '../../shared/constants.ts'
import { dmy, n, r2, type Row } from '../../shared/calc.ts'
import { db } from './db.ts'
import { Fail, need, setting, type Ctx, type User } from './core.ts'
import { get, patch } from './engine.ts'
import { run } from './comms.ts'
import { call, json } from './net.ts'

export const EDOCS = ['tax_invoice', 'export_invoice', 'rental_invoice', 'service_invoice', 'damage_invoice', 'credit_note', 'debit_note']
const slash = (d: string) => dmy(d).replaceAll('-', '/')
async function parts(c: Ctx, id: string) {
  const r = await get(c, id); if (!EDOCS.includes(r.doctype)) throw new Fail('E-invoice is not needed for this document'); if (r.status !== 'submitted') throw new Fail('Submit the document first')
  const co = (await c.t.one('select data from records where id=$1', [c.company]))!.data as Row, cu = await c.t.one('select title,data from records where id=$1', [r.data.customer_id]), U = new Map((await c.t.q("select id,title,data from records where doctype='uom'")).map(u => [u.id, String(u.data.uqc || u.title).toUpperCase().slice(0, 3)]))
  if (!co.gstin) throw new Fail('Fill your GSTIN in Company Profile first'); if (!co.pincode || !co.address) throw new Fail('Fill address and pincode in Company Profile first')
  return { r, d: r.data, co, cu: cu!, cd: cu!.data as Row, U, fx: r.data.currency_id ? n(r.data.ex_rate) || 1 : 1 }
}
/** Government e-invoice JSON, schema version 1.1. */
export async function irnJson(c: Ctx, id: string) {
  const { r, d, co, cu, cd, U, fx } = await parts(c, id), exp = r.doctype === 'export_invoice'
  if (!exp && !d.gstin) throw new Fail('This customer has no GSTIN. E-invoice is only for B2B and export.')
  if (!cd.address || (!exp && !cd.pincode)) throw new Fail(`Fill address and pincode of ${cu.title} first`)
  const addr = (s: string) => { const a = s.replace(/\s+/g, ' ').trim(); return { Addr1: a.slice(0, 100).padEnd(3, '.'), ...(a.length > 103 ? { Addr2: a.slice(100, 200) } : {}) } }
  const lut = d.export_type === 'Under LUT', items = (d.items as Row[]).map((x, i) => { const ass = r2(n(x.amount) * fx), gst = lut ? 0 : n(x.gst), inter = n(d.igst) > 0, tot = r2(n(x.qty) * n(x.rate) * fx), t = r2(ass * gst / 100), h = r2(ass * gst / 200); return { SlNo: String(i + 1), PrdDesc: String(x.description).slice(0, 300), IsServc: String(x.hsn ?? '').startsWith('99') ? 'Y' : 'N', HsnCd: String(x.hsn ?? ''), Qty: n(x.qty), Unit: U.get(x.uom) ?? 'NOS', UnitPrice: r2(n(x.rate) * fx), TotAmt: tot, Discount: r2(tot - ass), AssAmt: ass, GstRt: gst, IgstAmt: inter ? t : 0, CgstAmt: inter ? 0 : gst ? h : 0, SgstAmt: inter ? 0 : gst ? h : 0, TotItemVal: r2(ass + (inter ? t : gst ? h * 2 : 0)) } })
  if (items.some(i => !i.HsnCd)) throw new Fail('Every line needs an HSN/SAC code')
  const cur = d.currency_id && (await c.t.one('select title from records where id=$1', [d.currency_id]))?.title
  const against = d.invoice_id && (await c.t.one('select no,date::text date from records where id=$1', [d.invoice_id]))
  return { Version: '1.1', TranDtls: { TaxSch: 'GST', SupTyp: exp ? (lut ? 'EXPWOP' : 'EXPWP') : 'B2B', RegRev: d.reverse_charge ? 'Y' : 'N' }, DocDtls: { Typ: r.doctype === 'credit_note' ? 'CRN' : r.doctype === 'debit_note' ? 'DBN' : 'INV', No: r.no, Dt: slash(r.date) },
    SellerDtls: { Gstin: co.gstin, LglNm: co.name, ...addr(co.address), Loc: co.city, Pin: +co.pincode, Stcd: STATES[co.state] },
    BuyerDtls: { Gstin: exp ? 'URP' : d.gstin, LglNm: cu.title, Pos: exp ? '96' : STATES[d.pos], ...addr(d.billing_address || cd.address), Loc: cd.city || cd.state, Pin: exp ? 999999 : +cd.pincode, Stcd: exp ? '96' : STATES[cd.state] },
    ItemList: items, ValDtls: { AssVal: r2(n(d.taxable) * fx), CgstVal: r2(n(d.cgst) * fx), SgstVal: r2(n(d.sgst) * fx), IgstVal: r2(n(d.igst) * fx), OthChrg: r2(n(d.tcs) * fx), RndOffAmt: r2(n(d.round_off) * fx), TotInvVal: r2(n(d.total) * fx) },
    ...(against ? { RefDtls: { PrecDocDtls: [{ InvNo: against.no, InvDt: slash(against.date) }] } } : {}), ...(exp ? { ExpDtls: { ShipBNo: d.shipping_bill, ShipBDt: d.shipping_date && slash(d.shipping_date), Port: d.port_code, ForCur: cur } } : {}) }
}
/** E-way bill JSON in the bulk-upload format of ewaybillgst.gov.in. */
export async function ewayJson(c: Ctx, id: string) {
  const { r, d, co, cu, cd, U, fx } = await parts(c, id), t = d.transporter_id && (await c.t.one('select title,data from records where id=$1', [d.transporter_id])); if (!n(d.distance)) throw new Fail('Fill Distance (km) on the invoice first'); if (!d.vehicle_no && !t?.data.gstin) throw new Fail('Fill Vehicle No. or a transporter with GSTIN / Transporter ID')
  return { version: '1.0.0621', billLists: [{ userGstin: co.gstin, supplyType: 'O', subSupplyType: r.doctype === 'export_invoice' ? 3 : 1, docType: r.doctype === 'credit_note' ? 'CNT' : 'INV', docNo: r.no, docDate: slash(r.date), transType: 1, fromGstin: co.gstin, fromTrdName: co.name, fromAddr1: co.address.slice(0, 120), fromPlace: co.city, fromPincode: +co.pincode, fromStateCode: +STATES[co.state], actualFromStateCode: +STATES[co.state], toGstin: d.gstin || 'URP', toTrdName: cu.title, toAddr1: String(d.site || cd.address || '').slice(0, 120), toPlace: cd.city || '', toPincode: +cd.pincode || 0, toStateCode: +(STATES[cd.state] ?? 0), actualToStateCode: +(STATES[d.pos] ?? 0), totalValue: r2(n(d.taxable) * fx), cgstValue: n(d.cgst), sgstValue: n(d.sgst), igstValue: r2(n(d.igst) * fx), cessValue: 0, OthValue: r2(n(d.tcs) + n(d.round_off)), totInvValue: r2(n(d.total) * fx), transMode: 1, transDistance: n(d.distance), transporterName: t?.title ?? '', transporterId: t?.data.gstin ?? '', transDocNo: d.lr_no ?? '', transDocDate: d.lr_no ? slash(r.date) : '', vehicleNo: String(d.vehicle_no ?? '').replace(/[\s-]/g, '').toUpperCase(), vehicleType: 'R', itemList: (d.items as Row[]).map((x, i) => ({ itemNo: i + 1, productName: String(x.description).slice(0, 100), productDesc: String(x.description).slice(0, 100), hsnCode: +x.hsn || 0, quantity: n(x.qty), qtyUnit: U.get(x.uom) ?? 'NOS', taxableAmount: r2(n(x.amount) * fx), sgstRate: n(d.igst) ? 0 : n(x.gst) / 2, cgstRate: n(d.igst) ? 0 : n(x.gst) / 2, igstRate: n(d.igst) ? n(x.gst) : 0, cessRate: 0 })) }] }
}
async function gsp(company: string, path: string, body: unknown) {
  const s = await setting(db, company, 'e_invoice_e_way_bill_settings'); if (s.mode !== 'GSP API' || !s.gsp_url) throw new Fail('GSP is not connected. Download the JSON and upload it on the government portal, then enter the number here.')
  const co = (await db.one('select data from records where id=$1', [company]))!.data, extra = Object.fromEntries(String(s.extra_headers ?? '').split('\n').map(x => x.split(/:(.*)/)).filter(x => x[1]).map(x => [x[0].trim(), x[1].trim()]))
  const a = await call('GSP', s.gsp_url.replace(/\/$/, '') + '/' + String(path ?? '').replace(/^\//, ''), json(body, { client_id: s.client_id ?? '', client_secret: s.client_secret ?? '', user_name: s.username ?? '', password: s.password ?? '', gstin: co.gstin ?? '', ...extra }))
  if (a.Status === 0 || a.status === 0 || a.success === false) throw new Fail('GST portal: ' + (a.ErrorDetails?.map((e: Row) => e.ErrorMessage).join('; ') ?? a.message ?? 'request was refused'), 502)
  const d = a.Data ?? a.data ?? a.result ?? a; return typeof d === 'string' ? JSON.parse(d) : d
}
const pick = (o: Row, ...k: string[]) => k.map(x => o[x]).find(v => v !== undefined && v !== null)
export async function generate(user: User, company: string, id: string, kind: 'irn' | 'eway') {
  const s = await setting(db, company, 'e_invoice_e_way_bill_settings'), rec = await run(user, company, async c => { const r = await get(c, id); need(user, r.doctype, 'edit'); if (r.data[kind === 'irn' ? 'irn' : 'eway_no']) throw new Fail('This document already has one'); return kind === 'irn' ? irnJson(c, id) : ewayJson(c, id) })
  const a = await gsp(company, kind === 'irn' ? s.irn_path : s.eway_path, rec)
  const p: Row = kind === 'irn' ? { irn: pick(a, 'Irn', 'irn'), ack_no: String(pick(a, 'AckNo', 'ackNo') ?? ''), ack_date: pick(a, 'AckDt', 'ackDt'), signed_qr: pick(a, 'SignedQRCode', 'signedQRCode'), _irn_at: new Date().toISOString() } : { eway_no: String(pick(a, 'ewayBillNo', 'EwbNo') ?? ''), eway_valid: pick(a, 'validUpto', 'EwbValidTill') }
  if (!p.irn && !p.eway_no) throw new Fail('The GSP answered without a number. Check the paths in E-Invoice settings.', 502)
  await run(user, company, c => patch(c, id, p)); return p
}
export async function enterNumber(c: Ctx, id: string, b: Row) {
  const r = await get(c, id); need(c.user, r.doctype, 'edit'); if (r.status !== 'submitted' || !EDOCS.includes(r.doctype)) throw new Fail('Submit the invoice first')
  if (b.irn) { if (r.data.irn) throw new Fail('This document already has an IRN'); if (!/^[0-9a-f]{64}$/i.test(b.irn)) throw new Fail('An IRN has 64 letters and digits'); await patch(c, id, { irn: b.irn.toLowerCase(), ack_no: b.ack_no, ack_date: b.ack_date, signed_qr: b.signed_qr, _irn_at: new Date().toISOString() }) }
  else { if (!/^\d{12}$/.test(b.eway_no ?? '')) throw new Fail('An e-way bill number has 12 digits'); await patch(c, id, { eway_no: b.eway_no, eway_valid: b.eway_valid }) }
}
export async function cancelIrn(user: User, company: string, id: string, reason: string, done: boolean) {
  const r = await run(user, company, async c => { const r = await get(c, id); need(user, r.doctype, 'full'); return r }); if (!r.data.irn || r.data._irn_cancelled) throw new Fail('There is no active IRN')
  if (r.data._irn_at && Date.now() - Date.parse(r.data._irn_at) > 864e5) throw new Fail('An IRN can only be cancelled within 24 hours. Issue a credit note instead.')
  if (!done) { const s = await setting(db, company, 'e_invoice_e_way_bill_settings'); await gsp(company, s.cancel_path, { Irn: r.data.irn, CnlRsn: '2', CnlRem: reason.slice(0, 100) || 'Data entry mistake' }) }
  await run(user, company, c => patch(c, id, { _irn_cancelled: true }))
}
export async function gspTest(company: string) { const s = await setting(db, company, 'e_invoice_e_way_bill_settings'); if (!s.gsp_url) throw new Fail('Enter the GSP base URL first'); try { const r = await fetch(s.gsp_url, { signal: AbortSignal.timeout(10000) }); return `GSP address answered (${r.status}). Credentials are checked on the first IRN.` } catch { throw new Fail('The GSP address could not be reached', 502) } }
