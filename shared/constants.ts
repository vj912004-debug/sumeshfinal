export const STATES: Record<string, string> = { 'Jammu & Kashmir': '01', 'Himachal Pradesh': '02', Punjab: '03', Chandigarh: '04', Uttarakhand: '05', Haryana: '06', Delhi: '07', Rajasthan: '08', 'Uttar Pradesh': '09', Bihar: '10', Sikkim: '11', 'Arunachal Pradesh': '12', Nagaland: '13', Manipur: '14', Mizoram: '15', Tripura: '16', Meghalaya: '17', Assam: '18', 'West Bengal': '19', Jharkhand: '20', Odisha: '21', Chhattisgarh: '22', 'Madhya Pradesh': '23', Gujarat: '24', 'Dadra & Nagar Haveli and Daman & Diu': '26', Maharashtra: '27', Karnataka: '29', Goa: '30', Lakshadweep: '31', Kerala: '32', 'Tamil Nadu': '33', Puducherry: '34', 'Andaman & Nicobar': '35', Telangana: '36', 'Andhra Pradesh': '37', Ladakh: '38', 'Outside India': '96' }
export const FEATURES: Record<string, string> = { bill: 'bill_wise_details', cc: 'cost_centres_categories', fx: 'multi_currency', interest: 'interest_calculation', budget: 'budgets_scenarios', batch: 'batch_expiry_tracking', price: 'multiple_price_levels', godown: 'godown_location_tracking', credit: 'credit_limit_control', zero: 'zero_valued_entries' }
/** Chart of accounts groups: [code, name, parent, nature]. Same 28 groups as Tally. */
export const GROUPS: [string, string, string | null, 'A' | 'L' | 'I' | 'E'][] = [
  ['capital', 'Capital Account', null, 'L'], ['reserves', 'Reserves & Surplus', 'capital', 'L'],
  ['loans', 'Loans (Liability)', null, 'L'], ['bank_od', 'Bank OD A/c', 'loans', 'L'], ['secured', 'Secured Loans', 'loans', 'L'], ['unsecured', 'Unsecured Loans', 'loans', 'L'],
  ['cur_liab', 'Current Liabilities', null, 'L'], ['duties', 'Duties & Taxes', 'cur_liab', 'L'], ['provisions', 'Provisions', 'cur_liab', 'L'], ['creditors', 'Sundry Creditors', 'cur_liab', 'L'],
  ['fixed', 'Fixed Assets', null, 'A'], ['investments', 'Investments', null, 'A'],
  ['cur_assets', 'Current Assets', null, 'A'], ['bank', 'Bank Accounts', 'cur_assets', 'A'], ['cash', 'Cash-in-hand', 'cur_assets', 'A'], ['deposits', 'Deposits (Asset)', 'cur_assets', 'A'], ['advances', 'Loans & Advances (Asset)', 'cur_assets', 'A'], ['stock', 'Stock-in-hand', 'cur_assets', 'A'], ['debtors', 'Sundry Debtors', 'cur_assets', 'A'],
  ['misc', 'Misc. Expenses (Asset)', null, 'A'], ['suspense', 'Suspense A/c', null, 'L'], ['branch', 'Branch / Divisions', null, 'L'],
  ['sales', 'Sales Accounts', null, 'I'], ['purchase', 'Purchase Accounts', null, 'E'],
  ['dir_inc', 'Direct Incomes', null, 'I'], ['ind_inc', 'Indirect Incomes', null, 'I'], ['dir_exp', 'Direct Expenses', null, 'E'], ['ind_exp', 'Indirect Expenses', null, 'E'],
]
/** System ledgers used by automatic posting: [code, name, group]. */
export const LEDGERS: [string, string, string][] = [
  ['cash', 'Cash', 'cash'], ['petty', 'Petty Cash', 'cash'],
  ['sales', 'Machine Sales', 'sales'], ['sales_export', 'Export Sales', 'sales'], ['rental_inc', 'Rental Income', 'sales'], ['service_inc', 'Service & AMC Income', 'sales'], ['damage_inc', 'Damage Recovery', 'dir_inc'],
  ['purchase', 'Purchases', 'purchase'], ['jobwork', 'Job Work Charges', 'dir_exp'],
  ['out_cgst', 'Output CGST', 'duties'], ['out_sgst', 'Output SGST', 'duties'], ['out_igst', 'Output IGST', 'duties'], ['in_cgst', 'Input CGST', 'duties'], ['in_sgst', 'Input SGST', 'duties'], ['in_igst', 'Input IGST', 'duties'],
  ['tds_payable', 'TDS Payable', 'duties'], ['tcs_payable', 'TCS Payable', 'duties'], ['tds_recv', 'TDS Receivable', 'advances'],
  ['round', 'Round Off', 'ind_exp'], ['interest_inc', 'Interest Received', 'ind_inc'], ['bank_chg', 'Bank Charges', 'ind_exp'], ['fx', 'Forex Gain / Loss', 'ind_inc'],
  ['deposit_recv', 'Rental Security Deposits', 'cur_liab'], ['emd', 'EMD Deposits', 'deposits'], ['staff_adv', 'Staff Advances', 'advances'],
  ['salary', 'Salaries & Wages', 'ind_exp'], ['er_pf', 'Employer PF Contribution', 'ind_exp'], ['er_esi', 'Employer ESI Contribution', 'ind_exp'], ['bonus', 'Bonus', 'ind_exp'], ['gratuity', 'Gratuity', 'ind_exp'], ['travel', 'Travelling & Conveyance', 'ind_exp'], ['general', 'General Expenses', 'ind_exp'],
  ['salary_payable', 'Salary Payable', 'provisions'], ['pf_payable', 'PF Payable', 'duties'], ['esi_payable', 'ESI Payable', 'duties'], ['pt_payable', 'Professional Tax Payable', 'duties'],
  ['fixed', 'Plant & Machinery', 'fixed'], ['rental_fleet', 'Rental Fleet Machines', 'fixed'], ['acc_dep', 'Accumulated Depreciation', 'fixed'], ['depreciation', 'Depreciation', 'ind_exp'], ['asset_pl', 'Profit / Loss on Sale of Assets', 'ind_inc'],
  ['open_stock', 'Opening Stock', 'stock'], ['open_diff', 'Opening Balance Difference', 'suspense'], ['capital', 'Capital / Share Capital', 'capital'],
]
