import { randomBytes } from 'node:crypto'
import { CATALOG } from '../../shared/catalog.ts'
import { GROUPS, LEDGERS } from '../../shared/constants.ts'
import type { Row } from '../../shared/calc.ts'
import { db } from './db.ts'
import { NIL, fyEnd, fyOf, fyStart, systemUser, today, type Ctx, type Level } from './core.ts'
import { checkPolicy, hash } from './auth.ts'
import { save } from './engine.ts'
import { run } from './comms.ts'

const L = (o: Record<number, Level>, rest: Level = 'none') => Object.fromEntries(CATALOG.map(m => [m.no, o[m.no] ?? rest]))
/** Module number -> right. Mirrors who does what in the workflows of the specification; the administrator can change it. */
const ROLES: [string, Record<string, Level>][] = [
  ['Admin', L({}, 'full')],
  ['Accounts', L({ 1: 'view', 3: 'view', 4: 'edit', 5: 'edit', 6: 'view', 7: 'edit', 8: 'view', 9: 'view', 10: 'full', 14: 'view', 16: 'full', 17: 'view', 19: 'full', 20: 'view', 22: 'full', 23: 'full', 24: 'full', 26: 'view', 27: 'edit', 28: 'view', 29: 'view' })],
  ['Sales', L({ 1: 'view', 5: 'edit', 6: 'full', 7: 'full', 8: 'full', 9: 'edit', 10: 'view', 11: 'view', 12: 'view', 13: 'view', 17: 'view', 19: 'edit', 20: 'view', 26: 'view', 27: 'edit', 28: 'edit', 29: 'view' })],
  ['Production', L({ 1: 'view', 9: 'view', 11: 'edit', 12: 'full', 13: 'full', 14: 'full', 15: 'full', 16: 'edit', 17: 'view', 21: 'full', 26: 'view', 27: 'edit', 28: 'view' })],
  ['Stores & Purchase', L({ 1: 'view', 5: 'edit', 9: 'view', 10: 'edit', 12: 'view', 13: 'edit', 14: 'full', 15: 'full', 16: 'edit', 17: 'full', 18: 'full', 19: 'view', 20: 'view', 26: 'view', 27: 'edit', 28: 'view' })],
  ['Service', L({ 1: 'view', 5: 'view', 6: 'edit', 11: 'full', 15: 'view', 17: 'view', 19: 'edit', 20: 'full', 21: 'view', 26: 'view', 27: 'edit', 28: 'view', 29: 'view' })],
  ['HR', L({ 1: 'view', 5: 'view', 25: 'full', 26: 'view', 27: 'edit', 28: 'view' })],
  ['Gate', L({ 1: 'view', 18: 'full' })],
  ['Customer', L({ 29: 'view' })],
]
const HSN: [string, string, number][] = [['8421', 'Filtering or purifying machinery for liquids or gases', 18], ['84212900', 'Oil filtration machine', 18], ['84219900', 'Parts of filtration machines', 18], ['8414', 'Vacuum pumps, air compressors', 18], ['8413', 'Pumps for liquids', 18], ['7309', 'Oil storage tanks', 18], ['8537', 'Electrical control panels', 18], ['8516', 'Electric heaters', 18], ['7306', 'Steel pipes and tubes', 18], ['7208', 'Steel plates and sheets', 18], ['997319', 'Rental of machinery without operator', 18], ['998717', 'Maintenance and repair of machinery', 18], ['998898', 'Job work', 18]]
/** Rates as generally known for FY 2026-27. They are editable masters: the accountant must confirm them before use. */
const TDS: [string, string, string, number, number, number, number][] = [['Contractor / Job work (individual, HUF)', '194C', '393(1)', 1, 20, 30000, 100000], ['Contractor / Job work (company, firm)', '194C', '393(1)', 2, 20, 30000, 100000], ['Professional fees', '194J', '393(1)', 10, 20, 0, 50000], ['Technical services', '194J', '393(1)', 2, 20, 0, 50000], ['Rent of plant & machinery', '194I(a)', '393(1)', 2, 20, 50000, 0], ['Rent of land & building', '194I(b)', '393(1)', 10, 20, 50000, 0], ['Commission / brokerage', '194H', '393(1)', 2, 20, 0, 20000], ['Purchase of goods above ₹50 lakh', '194Q', '393(1)', 0.1, 5, 0, 5000000], ['Interest other than on securities', '194A', '393(1)', 10, 20, 0, 10000]]
const TERMS: Record<string, string> = {
  'Machine Sale': '1. Prices are ex-works Makarpura, Vadodara. GST extra as applicable.\n2. Payment: 30% advance with the order, balance against proforma invoice before dispatch.\n3. Delivery as stated from the date of advance and technically clear order.\n4. Freight, insurance, unloading and foundation are in the buyer’s scope.\n5. Warranty: 12 months from commissioning or 18 months from dispatch, whichever is earlier, against manufacturing defects. Seals, filters, heaters and oil are not covered.\n6. Subject to Vadodara jurisdiction.',
  Rental: '1. Rent is charged from dispatch till return to our works.\n2. Rent is payable in advance for each billing period. GST extra.\n3. The security deposit is refunded after return inspection, less recoverable damage.\n4. Electricity, oil handling and site security are in the customer’s scope.\n5. Damage or loss is charged at actual cost.\n6. The machine may not be shifted or sub-let without our written consent.',
  'Service / AMC': '1. Travel, lodging and boarding are charged at actuals unless stated otherwise.\n2. The customer provides power, scaffolding, manpower for shifting and safe access.\n3. Spares are charged extra unless the contract is comprehensive.\n4. Payment within 15 days of invoice. GST extra.',
}
const MSG: [string, string, string][] = [['task_assignment', 'Task Assignment', 'Hello {{1}}, you have a new task: {{2}}. Due: {{3}}. Reply Done or Delayed.'], ['task_reminder', 'Task Reminder', 'Hello {{1}}, reminder for pending task: {{2}}. It was due on {{3}}. Reply Done or Delayed.'], ['document_share', 'Document', 'Dear {{1}}, please find attached {{2}}. Regards, Sumesh Petroleum.'], ['payment_reminder', 'Payment Reminder', 'Dear {{1}}, payment of bill {{2}} for {{3}} is due. Please arrange it at the earliest. Regards, Sumesh Petroleum.'], ['amc_reminder', 'AMC Reminder', 'Dear {{1}}, your AMC {{2}} ends on {{3}}. Please confirm renewal. Regards, Sumesh Petroleum.'], ['rental_reminder', 'Rental Reminder', 'Dear {{1}}, your rental {{2}} ends on {{3}}. Please tell us if you need an extension.'], ['mail_digest', 'Mail Digest', 'Pending mail digest: {{1}}']]

export async function seed(quiet = false): Promise<{ email: string; password: string } | null> {
  for (const [name, perms] of ROLES) await db.q('insert into roles(name,perms,system) values ($1,$2::jsonb,true) on conflict (name) do nothing', [name, JSON.stringify(perms)])
  if (!(await db.one("select 1 from records where doctype='company_profile'"))) {
    const addr = { state: 'Gujarat', address: 'Plot No 226-227, GIDC Makarpura', city: 'Vadodara', pincode: '390010', signatory: 'Authorised Signatory' }, fy = fyOf(today())
    await db.tx(null, async t => {
      const c: Ctx = { user: systemUser, company: NIL, t }, S = (k: string, d: Row) => save(c, k, null, d, true), code = (id: string, v: string) => t.q("update records set data=data||jsonb_build_object('code',$2::text) where id=$1", [id, v])
      const co = [await S('company_profile', { name: 'Sumesh Petroleum Pvt Ltd', legal_type: 'Private Limited', short_code: 'SPPL', ...addr }), await S('company_profile', { name: 'Sumesh Petroleum', legal_type: 'Proprietorship', short_code: 'SP', ...addr })]
      const gid: Record<string, string> = {}; for (const [k, name, par, nat] of GROUPS) { const r = await S('ledger_groups', { name, parent_id: par ? gid[par] : undefined, nature: { A: 'Assets', L: 'Liabilities', I: 'Income', E: 'Expenses' }[nat] }); gid[k] = r.id; await code(r.id, k) }
      for (const [k, name, g] of LEDGERS) await code((await S('ledgers', { name, group_id: gid[g] })).id, k)
      const loc = await S('locations', { name: 'Makarpura Works', type: 'Factory', address: addr.address, city: 'Vadodara', state: 'Gujarat', pincode: '390010' })
      for (const [k, name] of [['main', 'Main Store'], ['jobworker', 'With Job Workers']]) await code((await S('godown', { name, location_id: loc.id, is_jobworker: k === 'jobworker' })).id, k); await S('godown', { name: 'Finished Goods', location_id: loc.id }); await S('godown', { name: 'Scrap Yard', location_id: loc.id })
      for (const [name, full_name, uqc] of [['Nos', 'Numbers', 'NOS'], ['Set', 'Sets', 'SET'], ['Kg', 'Kilograms', 'KGS'], ['Mtr', 'Metres', 'MTR'], ['Ltr', 'Litres', 'LTR'], ['Pcs', 'Pieces', 'PCS'], ['Roll', 'Rolls', 'ROL'], ['Box', 'Boxes', 'BOX'], ['Sqm', 'Square Metres', 'SQM'], ['Job', 'Job', 'OTH'], ['Day', 'Day', 'OTH'], ['Month', 'Month', 'OTH'], ['Hour', 'Hour', 'OTH']]) await S('uom', { name, full_name, uqc })
      for (const rate of [0, 5, 18, 40]) await S('gst_rates', { name: `GST ${rate}%`, rate, active: true }); for (const rate of [12, 28]) await S('gst_rates', { name: `GST ${rate}% (old)`, rate, active: false })
      for (const [name, description, gst] of HSN) await S('hsn_sac', { name, description, gst, type: name.startsWith('99') ? 'Services' : 'Goods' })
      for (const [name, section, new_section, rate, rate_no_pan, single_limit, annual_limit] of TDS) await S('tds_nature_of_payment', { name, section, new_section, rate, rate_no_pan, single_limit, annual_limit }); await S('tcs_nature_of_goods', { name: 'Scrap', section: '206C(1)', rate: 2 })
      for (const name of ['Raw Material', 'Bought-out Components', 'Electrical', 'Consumables', 'Spares', 'Finished Machines', 'Services', 'Scrap']) await S('item_group', { name })
      for (const name of ['Production', 'Rental', 'Service']) await S('cost_centres', { name, type: 'Department' })
      const nb = { value: 1, paid: true }; for (const x of [{ name: 'Present', code: 'P', type: 'Attendance', ...nb }, { name: 'Half Day', code: 'HD', type: 'Attendance', value: 0.5, paid: true }, { name: 'Absent', code: 'A', type: 'Attendance', value: 0, paid: false }, { name: 'Paid Leave', code: 'PL', type: 'Leave', ...nb }, { name: 'Weekly Off', code: 'WO', type: 'Attendance', ...nb }, { name: 'Holiday', code: 'H', type: 'Attendance', ...nb }, { name: 'On Duty', code: 'OD', type: 'Attendance', ...nb }, { name: 'Overtime', code: 'OT', type: 'Overtime', value: 0, paid: true }]) await S('attendance_production_types', x)
      await S('employee_groups', { name: 'General Shift', shift_start: '09:00', shift_end: '18:00', weekly_off: 'Sunday' })
      for (const [name, type, calc, pf_wage] of [['Basic', 'Earning', 'Fixed', true], ['Dearness Allowance', 'Earning', 'Fixed', true], ['House Rent Allowance', 'Earning', 'Fixed', false], ['Conveyance', 'Earning', 'Fixed', false], ['Special Allowance', 'Earning', 'Fixed', false], ['Provident Fund', 'Deduction', 'Percent of Basic', false], ['ESI', 'Deduction', 'Percent of Basic', false], ['Professional Tax', 'Deduction', 'Fixed', false], ['Employer PF', 'Employer Contribution', 'Percent of Basic', false], ['Employer ESI', 'Employer Contribution', 'Percent of Basic', false]]) await S('pay_heads', { name, type, calc, pf_wage, esi_wage: type === 'Earning', taxable: type === 'Earning' })
      for (const base of ['Receipt', 'Payment', 'Journal', 'Contra', 'Sales', 'Purchase', 'Credit Note', 'Debit Note', 'Stock Journal']) await S('voucher_types', { name: base, base })
      for (const [name, text] of Object.entries(TERMS)) await S('terms_conditions', { name, text }); for (const [name, use_for, body] of MSG) await S('message_templates', { name, use_for, body, language: 'en', category: 'Utility', status: 'Draft' })
      for (const [name, type] of [['Price too high', 'Lost Reason'], ['Delivery too long', 'Lost Reason'], ['Budget dropped', 'Lost Reason'], ['Technical mismatch', 'Lost Reason'], ['No reply', 'Lost Reason']]) await S('lost_reason_competitor', { name, type })
      for (const k of co) { c.company = k.id; await S('create_financial_year', { name: fy, start: fyStart(fy), end: fyEnd(fy) }) }
    })
  }
  if (await db.one("select 1 from users where role='Admin'")) return null
  const email = (process.env.ADMIN_EMAIL || 'admin@erp.local').trim().toLowerCase(), given = process.env.ADMIN_PASSWORD, password = given || randomBytes(9).toString('base64url') + 'Aa1'
  await checkPolicy(db, password); await db.q("insert into users(email,name,role,companies,password,must_change) values ($1,'Administrator','Admin',(select array_agg(id) from records where doctype='company_profile'),$2,true)", [email, await hash(password)])
  if (!quiet) console.log(`\n  First login: ${email}  ${given ? '(password from ADMIN_PASSWORD)' : 'password: ' + password}\n  You will be asked to change it.\n`)
  return { email, password }
}
export { run }
