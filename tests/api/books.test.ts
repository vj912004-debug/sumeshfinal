import { afterAll, beforeAll, expect, test } from 'vitest'
import { REPORTS } from '../../shared/screens.ts'
import { DOCS } from '../../shared/docs.ts'
import { start, sum, type Kit } from './kit.ts'
let k: Kit; beforeAll(async () => { k = await start() }); afterAll(() => k.close())

test('every posted document balances and the balance sheet agrees', async () => {
  expect(await k.db.q('select record_id from gl group by 1 having abs(sum(dr-cr))>0.001')).toEqual([])
  const { balanceSheet, balances } = await import('../../api/src/books.ts'), t = k.core.today(), b: any = await k.C(c => balanceSheet(c, t)), tb = await k.C(c => balances(c, k.core.fyStart(k.core.fyOf(t)), t)); expect(Math.abs(b.diff ?? 0)).toBeLessThan(0.01); expect(sum(tb.rows, 'close')).toBe(0)
})
test('machine order: quotation to invoice carries everything', async () => {
  const { ti, so, trf } = k.x; expect(ti.data.customer_id).toBe(trf.id); expect(ti.data.so_id).toBe(so.id); expect([ti.data.taxable, ti.data.igst, ti.amount]).toEqual([1450000, 261000, 1711000]); expect(ti.data.due_date).toBe(k.core.addDays(ti.date, 30)); const g = await k.gl(ti.id); expect(g.find(x => x.l === trf.title)!.dr).toBe(1711000)
})
test('all reports open for the administrator, also as Excel', async () => {
  const f = await k.client('admin@erp.local'), bad: string[] = []; for (const key of Object.keys(REPORTS)) { const r = await f('GET', 'report/' + key); if (r.s !== 200) bad.push(`${key} ${r.s} ${r.b.message}`); else for (const row of r.b.rows) for (const c of r.b.columns) if (row[c.key] !== undefined && /NaN|undefined|Infinity|\[object/.test(String(row[c.key]))) bad.push(`${key}.${c.key}=${row[c.key]}`) }
  expect(bad).toEqual([]); const x = await f('GET', 'report/financial_report?format=xlsx'); expect(x.b.subarray(0, 2).toString()).toBe('PK')
})
test('every document type that prints gives a page', async () => {
  const f = await k.client('admin@erp.local'), bad: string[] = []; for (const d of Object.values(DOCS).filter(d => d.print)) { const r = await k.db.one('select id from records where doctype=$1 and company_id=$2 limit 1', [d.key, k.co]); if (!r) continue; const p = await f('GET', `doc/${r.id}/print`), h = p.b.toString(); if (p.s !== 200 || /undefined|NaN|\[object/.test(h)) bad.push(`${d.key}: ${p.s} ${/.{30}(undefined|NaN|\[object).{20}/.exec(h)?.[0]}`) }
  expect(bad).toEqual([])
})
test('numbers run without gaps, even when saved together', async () => {
  const u = await k.led('general'), cash = await k.led('cash'), r = await Promise.all(Array.from({ length: 8 }, () => k.make('expense_voucher', { date: k.core.today(), account_id: cash, narration: 'x', items: [{ ledger_id: u, description: 'x', qty: 1, rate: 10 }] }))), n = r.map(x => +x.no!.split('/').at(-1)!).sort((a, b) => a - b); expect(n.at(-1)! - n[0]).toBe(7); expect(new Set(n).size).toBe(8)
})
test('cancel takes the document out of accounts and stock; used documents are protected', async () => {
  await expect(k.C(c => k.E.cancel(c, k.x.so.id, 'test'))).rejects.toThrow(); const i = await k.make('tax_invoice', { date: k.core.today(), customer_id: k.x.steel.id, pos: 'Gujarat', update_stock: true, items: [{ item_id: k.x.filt.id, description: 'f', hsn: '8421', qty: 1, rate: 100, gst: 18 }] }); expect(await k.gl(i.id)).not.toEqual([])
  await k.C(c => k.E.cancel(c, i.id, 'typed twice')); expect(await k.gl(i.id)).toEqual([]); expect(await k.db.q('select 1 from stock where record_id=$1', [i.id])).toEqual([]); expect((await k.C(c => k.E.get(c, i.id))).no).toBe(i.no)
})
test('a draft posts nothing and a submitted document cannot be edited', async () => { const d = await k.C(c => k.E.save(c, 'tax_invoice', null, { date: k.core.today(), customer_id: k.x.steel.id, pos: 'Gujarat', items: [{ description: 'x', hsn: '8421', qty: 1, rate: 5, gst: 18 }] })); expect(await k.gl(d.id)).toEqual([]); await expect(k.C(c => k.E.save(c, 'tax_invoice', k.x.ti.id, { ...k.x.ti.data, date: k.x.ti.date }))).rejects.toThrow() })
test('GSTR-1 and GSTR-3B agree with the ledgers', async () => {
  await k.db.q("update records set data=data||'{\"gstin\":\"24AAPFU0939F1Z1\"}' where id=$1", [k.co])
  const { gstr3b, gstr1Json } = await import('../../api/src/reports.ts'), t = k.core.today(), j: any = await k.C(c => gstr1Json(c, { from: t.slice(0, 8) + '01', to: t, month: t.slice(0, 7) })); expect(j).toHaveProperty('fp'); const r: any = await k.C(c => gstr3b(c, { from: k.core.fyStart(k.core.fyOf(t)), to: t })), out = await k.db.one("select sum(cr-dr)::float8 v from gl g join records l on l.id=g.ledger_id where l.data->>'code' in ('out_igst') and g.company_id=$1", [k.co]); expect(Math.abs(r.o.igst - out!.v)).toBeLessThan(0.01)
})
test('Excel template, import and export round trip', async () => {
  const f = await k.client('admin@erp.local'), ExcelJS = (await import('exceljs')).default, w = new ExcelJS.Workbook(); await w.xlsx.load((await f('GET', 'template/customer')).b); const s = w.worksheets[0], head = Array.from(s.getRow(1).values as any[], (v: any) => String(v?.richText?.[0]?.text ?? v ?? '')), at = (h: string) => head.findIndex(x => x.replace(/\s*\*$/, '') === h)
  const name = head.findIndex(h => /^Name|^Customer/.test(h)), st = at('State'); expect(name).toBeGreaterThan(0); for (const c of [2, 3, 4, 5, 6]) s.getRow(c).values = []; s.getCell(2, name).value = 'Excel Buyer One'; s.getCell(2, st).value = 'Gujarat'; s.getCell(3, st).value = 'Gujarat'; s.getCell(3, at('City') > 0 ? at('City') : st).value = 'Surat'
  const r = await f('POST', 'import/customer?name=a.xlsx', Buffer.from(await w.xlsx.writeBuffer())); expect(r.b.saved).toBe(1); expect(r.b.failed).toBe(1); const x = new ExcelJS.Workbook(); await x.xlsx.load((await f('GET', 'export/customer/xlsx')).b); expect(JSON.stringify(x.worksheets[0].getSheetValues())).toContain('Excel Buyer One')
})
test('PDF', async () => { const f = await k.client('admin@erp.local'), r = await f('GET', `doc/${k.x.ti.id}/print?pdf=1`); expect(r.b.subarray(0, 4).toString()).toBe('%PDF') })
