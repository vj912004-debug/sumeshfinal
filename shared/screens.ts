import { F, type Field } from './dsl.ts'
import { CATALOG } from './catalog.ts'
import { DOCS, ALIAS } from './docs.ts'

export interface SettingsDef { help: string; fields: Field[]; actions?: [string, string][]; report?: string; feature?: boolean }
const s = (help: string, fields: string, o: Partial<SettingsDef> = {}): SettingsDef => ({ help, fields: F(fields), ...o })
const feat = (help: string, extra = '') => s(help, 'enabled:bool|Switched On' + extra, { feature: true })

export const SETTINGS: Record<string, SettingsDef> = {
  bill_wise_details: feat('Receipts and payments are adjusted against individual bills, which gives bill-wise outstanding and ageing.'),
  cost_centres_categories: feat('Shows a Cost Centre field on invoices, vouchers and job cards, and enables the Cost Centre Report.'),
  multi_currency: feat('Shows currency and exchange rate on quotations, orders and purchase bills. Books are always kept in rupees.'),
  interest_calculation: feat('Calculates interest on overdue bills. The rate on the customer master wins over this default.', ';rate:num|Default Interest % p.a.;grace:num|Grace Days'),
  budgets_scenarios: feat('Enables budget entry and the Budget vs Actual report.'),
  batch_expiry_tracking: feat('Shows batch and expiry columns on stock documents and enables the Batch / Expiry Report.'),
  multiple_price_levels: feat('Selling rates are picked from the price list named on the customer master.'),
  godown_location_tracking: feat('Shows a godown column on stock documents. When off, all stock sits in the default godown.'),
  credit_limit_control: feat('Checks outstanding + new document against the customer credit limit before a sales order, challan or invoice is submitted.', ';action=Block,Warn Only|When Limit Is Crossed'),
  zero_valued_entries: feat('Allows free-of-cost lines (rate zero) on tax invoices.'),
  password_policy: s('Applies to every new password. Users are asked to change expired passwords at login.', 'min_length:num|Minimum Length;need_mixed:bool|Capital + Small Letter;need_digit:bool|Digit;need_symbol:bool|Symbol;expiry_days:num|Expires After (days, 0 = never);max_failed:num|Lock After Wrong Attempts;lock_minutes:num|Lock Duration (minutes);session_hours:num|Sign Out After (hours)'),
  e_invoice_e_way_bill_settings: s('Connect a GST Suvidha Provider (GSP) for one-click IRN and e-way bills. Without a GSP you can still download the government JSON and upload it on the portal yourself.', 'einvoice_on:bool|E-Invoice Applicable;eway_limit:money|E-Way Bill Above (₹);mode=Manual (JSON upload),GSP API;gsp_url|GSP Base URL;irn_path|Generate IRN Path;eway_path|Generate E-Way Path;cancel_path|Cancel IRN Path;client_id;client_secret:secret;username|GST API Username;password:secret|GST API Password;extra_headers:area|Extra Headers (one per line, Name: value)', { actions: [['test_gsp', 'Test connection']] }),
  email_whatsapp_settings: s('Email leaves through the Gmail or Outlook account you connect; WhatsApp leaves through the Meta Cloud API number.', 'email_via=Gmail,Outlook / Microsoft 365;from_name;signature:area;reply_to:email;wa_country_code|Default Country Code;digest_to:phone|Owner WhatsApp for Digests', { actions: [['test_email', 'Queue a test email to myself']] }),
  portal_lead_auto_capture: s('New buy-leads are pulled into the Lead screen automatically. Duplicates are skipped by portal lead ID.', 'indiamart_on:bool|IndiaMART On;indiamart_key:secret|IndiaMART CRM Key;tradeindia_on:bool|TradeIndia On;tradeindia_userid|TradeIndia User ID;tradeindia_profile|TradeIndia Profile ID;tradeindia_key:secret|TradeIndia Key;every_minutes:num|Check Every (minutes);assign_to>employee|Assign New Leads To', { actions: [['pull_leads', 'Pull leads now']], report: 'log_leads' }),
  gmail_connect: s('Create an OAuth client in Google Cloud Console, enter it here and save, then press Connect. The ERP reads mail, saves drafts, and sends only after a person approves.', 'client_id|Google Client ID;client_secret:secret|Google Client Secret;account!|Connected Account', { actions: [['google_connect', 'Connect Google account'], ['google_disconnect', 'Disconnect'], ['mail_sync', 'Sync mail now']] }),
  outlook_microsoft_365: s('Optional. Register an app in Microsoft Entra ID with Mail.ReadWrite, Mail.Send and Calendars.ReadWrite permission. The ERP then reads mail, saves reply drafts and writes calendar events there. If it was connected before, connect once more.', 'tenant|Tenant ID;client_id|Application (Client) ID;client_secret:secret|Client Secret;account!|Connected Account', { actions: [['ms_connect', 'Connect Microsoft account'], ['ms_disconnect', 'Disconnect'], ['mail_sync', 'Sync mail now']] }),
  google_calendar_sync: s('Follow-ups, visits and engineer schedules are written to the connected calendar.', 'enabled:bool;provider=Google Calendar,Outlook Calendar|Calendar;calendar_id|Google Calendar ID (primary = main);follow_ups:bool|Sync Follow-ups;visits:bool|Sync Engineer Schedules;tasks:bool|Sync Meetings / Tasks', { actions: [['calendar_sync', 'Sync now']], report: 'follow_up_visit_engineer_events' }),
  business_number_setup: s('From Meta Business Suite > WhatsApp > API Setup. Set the webhook URL in Meta to  <your ERP address>/api/hooks/whatsapp', 'phone_id|Phone Number ID;waba_id|Business Account ID;display_number:phone;token:secret|Permanent Access Token;verify_token:secret|Webhook Verify Token;app_secret:secret|App Secret (verifies incoming messages)', { actions: [['wa_test', 'Check number'], ['wa_templates', 'Sync template status']] }),
  payment_amc_rental_reminders: s('Reminders are prepared each morning and wait in the approval queue.', 'payment:bool|Payment Reminders;payment_days|Days After Due (e.g. 1,7,15,30);amc:bool|AMC Expiry Reminders;amc_days:num|Days Before AMC Expiry;rental:bool|Rental End Reminders;rental_days:num|Days Before Rental End;channel=WhatsApp,Email', { actions: [['reminders_run', 'Prepare reminders now']], report: 'log_outbox' }),
  auto_reminder_for_pending_tasks: s('The assigned person gets a WhatsApp reminder the day after a task is due, until it is marked Done.', 'enabled:bool;at:time|Send At;max:num|Maximum Reminders per Task', { actions: [['task_reminders', 'Run now']], report: 'log_task_reminders' }),
  reminder_notifications: s('Which events raise a notification in the bell menu.', 'follow_up:bool|Follow-ups Due;approval:bool|Approvals Waiting;overdue:bool|Overdue Receivables;reorder:bool|Stock Below Reorder Level;amc:bool|AMC Expiring;warranty:bool|Warranty Expiring;calibration:bool|Calibration Due;maintenance:bool|Maintenance Due;bg:bool|Bank Guarantee Expiring;rental:bool|Rental Ending;days:num|Days in Advance', { actions: [['notify_run', 'Check now']] }),
  pending_mail_digest: s('Every morning Claude reads mail waiting over 24 hours, marks each urgent / normal / ignore, writes one line for each and saves reply drafts.', 'enabled:bool;at:time|Run At;waiting_hours:num|Waiting Over (hours);drafts:bool|Save Reply Drafts in the Mailbox;whatsapp:bool|Queue WhatsApp Digest to Owner', { actions: [['mail_digest', 'Run digest now']], report: 'log_digest' }),
  scheduled_ai_summaries: s('Claude writes a short summary from live ERP reports on a schedule.', 'enabled:bool;day=Every Day,Monday,Tuesday,Wednesday,Thursday,Friday,Saturday;at:time|Run At;ask:area|What to Summarise', { actions: [['ai_summary', 'Write summary now']], report: 'log_summaries' }),
  chatbot_access_levels: s('Limits what the assistant may look at. A user can never see more through the chatbot than their own role allows.', 'staff_financials:bool|Staff May Ask About Accounts;staff_salary:bool|Staff May Ask About Salary;whatsapp_bot:bool|Answer Employees on WhatsApp;daily_limit:num|Questions per User per Day'),
  api_key_management: s('Keys are encrypted before they are stored and are never shown again.', 'anthropic_key:secret|Claude API Key;ai_model|Claude Model;inbound_key:secret|Key for n8n / Other Systems Calling This ERP', { actions: [['ai_test', 'Test Claude connection']] }),
  tally_9_bridge: s('Read-only link to the Tally PC during transition. Use the VPN address, never a public one.', 'enabled:bool;url|Tally Address (e.g. http://100.64.0.5:9000);company|Company Name in Tally', { actions: [['tally_ping', 'Test connection']] }),
  shanti_erp_bridge: s('Reads masters from the old ERP through its JSON export address during transition.', 'enabled:bool;url|Export URL;token:secret|Access Token;target=customer,supplier,item|Import Into', { actions: [['shanti_pull', 'Import now']], report: 'import_log_error_report' }),
}
/** Payroll and statutory limits, shown on Professional Tax / PF screens. */
SETTINGS.payroll_settings = s('Statutory limits used by payroll. Change them here when the government notifies new figures.', 'pf_rate:num|Employee PF %;pf_ceiling:money|PF Wage Ceiling;eps_rate:num|Employer EPS %;esi_emp:num|Employee ESI %;esi_er:num|Employer ESI %;esi_ceiling:money|ESI Wage Ceiling;pt_limit:money|Professional Tax Above;pt_amount:money|Professional Tax per Month;month_days=Calendar Days,26 Days,30 Days|Salary Days')

export const SETTINGS_DEFAULTS: Record<string, Record<string, unknown>> = {
  bill_wise_details: { enabled: true }, cost_centres_categories: { enabled: true }, multi_currency: { enabled: false }, interest_calculation: { enabled: true, rate: 18, grace: 0 }, budgets_scenarios: { enabled: true },
  batch_expiry_tracking: { enabled: false }, multiple_price_levels: { enabled: false }, godown_location_tracking: { enabled: true }, credit_limit_control: { enabled: true, action: 'Block' }, zero_valued_entries: { enabled: false },
  password_policy: { min_length: 10, need_mixed: true, need_digit: true, need_symbol: false, expiry_days: 0, max_failed: 5, lock_minutes: 15, session_hours: 12 },
  e_invoice_e_way_bill_settings: { einvoice_on: true, eway_limit: 50000, mode: 'Manual (JSON upload)' }, email_whatsapp_settings: { email_via: 'Gmail', from_name: 'Sumesh Petroleum', wa_country_code: '91' },
  portal_lead_auto_capture: { every_minutes: 15 }, google_calendar_sync: { provider: 'Google Calendar', calendar_id: 'primary', follow_ups: true, visits: true, tasks: true }, payment_amc_rental_reminders: { payment: false, payment_days: '1,7,15,30', amc: false, amc_days: 30, rental: false, rental_days: 5, channel: 'WhatsApp' },
  auto_reminder_for_pending_tasks: { enabled: false, at: '10:00', max: 5 }, reminder_notifications: { follow_up: true, approval: true, overdue: true, reorder: true, amc: true, warranty: true, calibration: true, maintenance: true, bg: true, rental: true, days: 15 },
  pending_mail_digest: { enabled: false, at: '09:00', waiting_hours: 24, drafts: true, whatsapp: true }, scheduled_ai_summaries: { enabled: false, day: 'Monday', at: '09:30', ask: 'List overdue receivables by customer, biggest first, and say which ones need a call today.' },
  chatbot_access_levels: { staff_financials: false, staff_salary: false, whatsapp_bot: false, daily_limit: 50 }, api_key_management: { ai_model: 'claude-opus-5-6' },
  payroll_settings: { pf_rate: 12, pf_ceiling: 25000, eps_rate: 8.33, esi_emp: 0.75, esi_er: 3.25, esi_ceiling: 21000, pt_limit: 12000, pt_amount: 200, month_days: 'Calendar Days' },
}

/** [component, mode] for screens that are neither a form, a report nor settings. */
export const CUSTOM: Record<string, [string, string?]> = {
  md_dashboard: ['Dashboard', 'md'], finance_dashboard: ['Dashboard', 'finance'], sales_crm_dashboard: ['Dashboard', 'sales'], production_dashboard: ['Dashboard', 'production'], rental_dashboard: ['Dashboard', 'rental'], service_dashboard: ['Dashboard', 'service'],
  my_tasks_follow_ups: ['MyTasks'], pending_approvals: ['Approvals'], alerts_notifications: ['Alerts'],
  multi_company_switch: ['Switcher', 'company'], switch_financial_year: ['Switcher', 'fy'], users: ['Users'], roles_permissions: ['Roles'],
  backup_restore: ['Backup'], split_company_data: ['SplitCompany'], import_export: ['ImportExport'], print_email_whatsapp_pdf_excel_export: ['ShareCentre', 'all'], send_quotation_pi_invoice_pdf: ['ShareCentre', 'sales'],
  year_end_closing: ['YearEnd', 'close'], lock_previous_year: ['YearEnd', 'lock'], number_series_reset: ['YearEnd', 'series'],
  ledger_groups_ledgers: ['TallyImport', 'ledgers'], stock_groups_stock_items: ['TallyImport', 'items'], units_godowns: ['TallyImport', 'units'], customers_suppliers: ['TallyImport', 'parties'], hsn_gst_details: ['TallyImport', 'hsn'], tally_cost_centres: ['TallyImport', 'cost_centres'],
  opening_ledger_balances: ['TallyImport', 'opening'], opening_stock: ['TallyImport', 'opening_stock'], bill_wise_outstanding: ['TallyImport', 'bills'], sales_purchase_vouchers: ['TallyImport', 'v_sales'], receipt_payment_journal_contra: ['TallyImport', 'v_cash'], credit_debit_notes: ['TallyImport', 'v_notes'], past_years_history: ['TallyImport', 'v_all'],
  tally_xml_excel_upload: ['TallyImport', 'auto'], field_mapping: ['TallyImport', 'mapping'], data_validation_duplicate_check: ['TallyImport', 'validate'], tally_sync: ['TallyImport', 'sync'],
  trial_balance_comparison: ['TallyCompare', 'tb'], stock_comparison: ['TallyCompare', 'stock'], outstanding_comparison: ['TallyCompare', 'outstanding'], voucher_export: ['TallyExport', 'vouchers'], master_export: ['TallyExport', 'masters'],
  lead_assignment: ['LeadAssign'], sales_pipeline_board: ['Board', 'opportunity'], task_board: ['Board', 'meeting_task'], customer_timeline: ['Customer360'],
  e_invoice: ['ECompliance', 'irn'], e_way_bill: ['ECompliance', 'eway'], quote_comparison: ['QuoteCompare'],
  bank_reconciliation: ['BankRecon'], bank_statement_import: ['BankRecon', 'import'], cheque_printing: ['ChequePrint'], e_payments: ['EPayments'], gstr_2a_2b_reconciliation: ['Gstr2b'],
  whatsapp_inbox: ['Inbox', 'whatsapp'], email_linked_to_customer_lead: ['Inbox', 'email'], email_to_enquiry_auto_capture: ['Inbox', 'enquiry'], ai_email_classification: ['Inbox', 'classify'], ai_reply_drafts: ['Inbox', 'drafts'],
  assign_task_by_whatsapp: ['AssignTask'], ask_the_erp: ['Chat', 'erp'], office_chatbot: ['Chat', 'office'], ai_drafting: ['AiDraft'], single_entry_auto_fill: ['FlowMap'], smart_reorder: ['Reorder'], ocr_bill_entry: ['Ocr'],
  human_approval_before_sending: ['Outbox'],
  order_status: ['PortalPreview', 'orders'], invoices: ['PortalPreview', 'invoices'], test_certificates: ['PortalPreview', 'certificates'], amc_schedule: ['PortalPreview', 'amc'], portal_service_ticket: ['PortalPreview', 'tickets'],
}

export interface ReportDef { filters: Field[]; actions?: [string, string][]; note?: string; rowPrint?: string }
const P = 'from:date;to:date'
const ON = 'to:date|As On'
const r = (f: string, o: Partial<ReportDef> = {}): ReportDef => ({ filters: F(f), ...o })
export const REPORTS: Record<string, ReportDef> = {
  edit_log_audit_trail: r(P + ';doctype|Document Key;user|User'), audit_log_report: r(P + ';doctype|Document Key;user|User'), login_history: r(P), data_encryption: r('', { note: 'Passwords are one-way hashed and API keys are encrypted with AES-256 using the APP_SECRET on the server. Disk encryption is provided by the database host.' }),
  data_verify_repair: r('', { actions: [['repair', 'Rebuild postings and links']], note: 'Rebuild recreates every ledger and stock posting from the submitted documents. Documents themselves are never changed.' }),
  opening_stock_carry_forward: r('', { note: 'Closing stock of the previous year is carried automatically as opening stock of this year.' }), carry_forward_balances: r('', { note: 'Balance-sheet ledgers carry forward by themselves. Income and expense ledgers restart from zero and their net goes to Profit & Loss A/c.' }),
  import_log_error_report: r(P), cheque_register: r(P + ';bank_id>bank|Bank'), cheque_register_report: r(P + ';bank_id>bank|Bank'), payment_advice: r(P + ';party_id>supplier|Supplier', { rowPrint: 'payment_voucher' }),
  acc_interest_calculation: r(ON + ';party_id>customer|Customer'), interest_report: r(ON + ';party_id>customer|Customer'), credit_limit_alert: r(''),
  budget_vs_actual: r('budget_id>budgets|Budget'), budget_variance_report: r('budget_id>budgets|Budget'), forex_gain_loss: r(ON), forex_report: r(P),
  statement_of_account: r(P + ';party_id>any_ledger|Party', { actions: [['soa_send', 'Queue email to party']] }), confirmation_of_accounts: r(P + ';party_id>any_ledger|Party', { actions: [['confirm_send', 'Queue confirmation letter']] }),
  gstr_1: r('month:month', { actions: [['gstr1_json', 'Download JSON for GST portal']] }), gstr_3b: r('month:month'), gstr_9: r('', { note: 'Annual figures for the selected financial year.' }), gstr_9c: r('turnover_audited:money|Turnover in Audited Accounts;tax_paid:money|Tax Paid in GSTR-9'), itc_04: r(P), hsn_summary: r('month:month;side=Sales,Purchase'),
  form_26q: r('quarter=Q1,Q2,Q3,Q4'), form_24q: r('quarter=Q1,Q2,Q3,Q4'), form_27q: r('quarter=Q1,Q2,Q3,Q4'), form_27eq: r('quarter=Q1,Q2,Q3,Q4'), form_16a: r('quarter=Q1,Q2,Q3,Q4;party_id>any_ledger|Deductee'), form_27d: r('quarter=Q1,Q2,Q3,Q4;party_id>customer|Buyer'), form_16: r('employee_id>employee|Employee'),
  salary_slip: r('month:month;employee_id>employee|Employee', { rowPrint: 'salary_slip' }), pf_ecr: r('month:month', { actions: [['ecr_file', 'Download ECR text file']] }), esi_return: r('month:month'), professional_tax: r('month:month'),
  crm_lead_report: r(P + ';status;source'), tender_emd_report: r(P), quotation_report: r(P + ';customer_id>customer|Customer'), sales_order_report: r(P + ';customer_id>customer|Customer'), proforma_invoice_report: r(P + ';customer_id>customer|Customer'), sales_report: r(P + ';customer_id>customer|Customer;group=Invoice,Customer,Item,Month'), dispatch_report: r(P + ';customer_id>customer|Customer'),
  purchase_report: r(P + ';supplier_id>supplier|Supplier;group=Invoice,Supplier,Item,Month'),
  stock_summary: r(P + ';group_id>item_group|Item Group'), stock_inventory_report: r(P + ';item_id>item|Item'), godown_summary: r(ON + ';godown_id>godown|Godown'), movement_analysis: r(P), ageing_analysis: r(ON), batch_expiry_report: r(ON), order_outstanding_report: r('side=Sales Orders,Purchase Orders'),
  production_report: r(P), job_work_report: r(P), quality_report: r(P), rental_report: r(P), service_report: r(P), amc_report: r(''), warranty_report: r(''),
  ledger_report: r(P + ';party_id>any_ledger|Ledger'), cash_bank_report: r(P + ';party_id>cash_bank|Account'), day_book_report: r(P), outstanding_report: r(ON + ';side=Receivable,Payable;party_id>any_ledger|Party'), financial_report: r(P + ';view=Trial Balance,Profit & Loss,Balance Sheet'), expense_report: r(P), profitability_report: r(P + ';by=Job Card,Customer,Rental Machine'), ratio_analysis: r(ON), cash_flow: r(P), funds_flow: r(P), receipts_payments: r(P), cost_centre_report: r(P + ';cost_centre_id>cost_centres|Cost Centre'),
  negative_stock: r(ON), negative_ledger_balance: r(ON), overdue_receivables_payables: r(ON), post_dated_vouchers: r(''), optional_memorandum_vouchers: r(P),
  gst_report: r(P), tds_report: r(P), tcs_report: r(P), e_invoice_e_way_bill_report: r(P), payroll_report: r('month:month'), attendance_report: r('month:month'), pf_esi_report: r('month:month'), asset_depreciation_report: r(ON),
  attachments_on_every_record: r(P + ';doctype|Document Key'), follow_up_visit_engineer_events: r(P), status_update_by_reply: r(P, { note: 'An employee replies Done or Delayed on WhatsApp and the task is updated.' }), ai_question_log_weekly_review: r(P + ';show=All,Not Reviewed', { actions: [['ai_reviewed', 'Mark all as reviewed']], note: 'Read the questions once a week and mark them as reviewed. An alert appears when a question waits longer than seven days.' }), integration_api_logs: r(P + ';service'),
  log_leads: r(P), log_outbox: r(P), log_task_reminders: r(P), log_digest: r(P), log_summaries: r(P),
}
for (const [, d] of Object.entries(REPORTS)) d.filters.forEach(f => (f.list = false))

export type ScreenKind = 'doc' | 'settings' | 'custom' | 'report'
export function screenKind(key: string): ScreenKind | null {
  return DOCS[key] || ALIAS[key] ? 'doc' : SETTINGS[key] ? 'settings' : CUSTOM[key] ? 'custom' : REPORTS[key] ? 'report' : null
}
const MOD: Record<string, number> = {}
const TITLE: Record<string, string> = {}
for (const m of CATALOG) for (const [, ss] of m.subs) for (const [k, t] of ss) { MOD[k] = m.no; TITLE[k] = t }
/** Reports and dashboards follow the permission of the module whose data they show. */
const SUBMOD: Record<string, number> = { 'Sales Reports': 10, 'Purchase Reports': 16, 'Inventory Reports': 17, 'Production Reports': 13, 'Rental & Service Reports': 20, 'Accounts Reports': 22, 'Exception Reports': 22, 'Tax Reports': 23, 'HR Reports': 25 }
for (const [sub, ss] of CATALOG.find(m => m.no === 26)!.subs) for (const [k] of ss) if (SUBMOD[sub]) MOD[k] = SUBMOD[sub]
Object.assign(MOD, { crm_lead_report: 6, tender_emd_report: 7, quotation_report: 8, sales_order_report: 9, proforma_invoice_report: 9, job_work_report: 14, quality_report: 15, rental_report: 19, negative_stock: 17, asset_depreciation_report: 24, audit_log_report: 2, md_dashboard: 22, finance_dashboard: 22, sales_crm_dashboard: 6, production_dashboard: 13, rental_dashboard: 19, service_dashboard: 20 })
export const screenTitle = (key: string) => TITLE[key] ?? DOCS[key]?.title ?? key
/** Module number that controls access to a screen or document type. */
export function moduleOf(key: string): number {
  if (MOD[key]) return MOD[key]
  const via = DOCS[key]?.module
  if (via && MOD[via]) return MOD[via]
  if (key.startsWith('log_')) return 28
  if (key === 'payroll_settings') return 25
  return 2
}
