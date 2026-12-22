import ExcelJS from 'exceljs'
import { XMLParser } from 'fast-xml-parser'
import { DOCS, VLINK } from '../../shared/docs.ts'
import type { DocDef, Field } from '../../shared/dsl.ts'
import type { Row } from '../../shared/calc.ts'
import { Fail, need, type Ctx } from './core.ts'
import { defOf, labels, list, save } from './engine.ts'
import type { Report } from './reports.ts'

const style = (ws: ExcelJS.Worksheet) => { const r = ws.getRow(1); r.font = { bold: true, color: { argb: 'FFFFFFFF' } }; r.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A5F' } }; ws.views = [{ state: 'frozen', ySplit: 1 }] }
const buf = async (wb: ExcelJS.Workbook) => Buffer.from(await wb.xlsx.writeBuffer())
const asDate = (v: any) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(v + 'T00:00:00Z') : v)
export async function reportXlsx(title: string, sub: string, r: Report) {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet(title.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31))
  ws.columns = r.columns.map(k => ({ header: k.label, key: k.key, width: Math.min(46, Math.max(11, k.label.length + 3, ...r.rows.slice(0, 200).map(x => String(x[k.key] ?? '').length + 2))), style: k.type === 'money' ? { numFmt: '#,##0.00' } : k.type === 'date' ? { numFmt: 'dd-mm-yyyy' } : {} }))
  for (const x of r.rows) { const row = ws.addRow(Object.fromEntries(r.columns.map(k => [k.key, k.type === 'date' ? asDate(x[k.key]) : x[k.key] ?? null]))); if (x._b) row.font = { bold: true } }
  if (r.totals) ws.addRow({ [r.columns[0].key]: 'Total', ...r.totals }).font = { bold: true }
  style(ws); wb.title = `${title} ${sub}`; return buf(wb)
}
const usable = (fs: Field[]) => fs.filter(f => !['photo', 'sign', 'geo', 'secret'].includes(f.type) && !f.ro)
/** Heading for each column. Line columns carry the table name so one flat sheet can hold a whole document. */
const heads = (def: DocDef) => [...usable(def.fields).map(f => ({ f, line: '', head: f.label })), ...(def.lines[0] ? usable(def.lines[0].fields).map(f => ({ f, line: def.lines[0].key, head: `${def.lines[0].label}: ${f.label}` })) : [])]
export async function template(doctype: string) {
  const def = defOf(doctype), wb = new ExcelJS.Workbook(), ws = wb.addWorksheet(def.title.slice(0, 31).replace(/[\\/?*[\]:]/g, ' ')), H = heads(def); const first = [...(def.kind === 'master' ? [] : ['Date']), ...(def.lines.length ? ['Entry No.'] : [])]
  ws.columns = [...first, ...H.map(h => h.head + (h.f.req ? ' *' : ''))].map(header => ({ header, width: Math.max(14, header.length + 2) })); style(ws)
  const help = wb.addWorksheet('Help'); help.columns = [{ header: 'Column', width: 34 }, { header: 'What to enter', width: 80 }]
  if (def.lines.length) help.addRow(['Entry No.', 'Give the same number to all rows that belong to one document. Fill the main columns on its first row.'])
  for (const h of H) help.addRow([h.head, (h.f.req ? 'Required. ' : '') + (h.f.options ? 'One of: ' + h.f.options.join(', ').slice(0, 900) : h.f.type === 'link' ? `Name, code or number of an existing ${DOCS[h.f.link!]?.title ?? 'ledger'}` : h.f.type === 'date' ? 'Date' : h.f.type === 'bool' ? 'Yes or No' : h.f.type === 'num' || h.f.type === 'money' ? 'Number' : 'Text')]); style(help); return buf(wb)
}
export async function exportDocs(c: Ctx, doctype: string, format: string, o: Row) {
  const def = defOf(doctype); if (def.sensitive) need(c.user, 25, 'view'); const rows: Row[] = [], L: Record<string, string> = {}
  for (let page = 1; page <= 100; page++) { const r = await list(c, doctype, { ...o, page, size: 500 }); rows.push(...r.rows); Object.assign(L, r.labels); if (rows.length >= r.total) break }
  Object.assign(L, await labels(c.t, rows.map(r => r.data), def)); const val = (f: Field, v: any) => (f.type === 'link' ? L[v] : f.type === 'bool' ? (v === undefined ? null : v ? 'Yes' : 'No') : f.type === 'date' ? asDate(v) : v) ?? null, H = heads(def)
  const plain = () => rows.map(r => { const o: Row = { no: r.no, date: r.date, status: r.status }; for (const f of usable(def.fields)) if (r.data[f.key] !== undefined) o[f.key] = f.type === 'link' ? L[r.data[f.key]] : r.data[f.key]; for (const l of def.lines) o[l.key] = (r.data[l.key] ?? []).map((x: Row) => Object.fromEntries(usable(l.fields).filter(f => x[f.key] !== undefined).map(f => [f.key, f.type === 'link' ? L[x[f.key]] : x[f.key]]))); return o })
  if (format === 'json') return Buffer.from(JSON.stringify({ doctype: def.key, records: plain() }, null, 1))
  if (format === 'xml') { const { XMLBuilder } = await import('fast-xml-parser'); return Buffer.from('<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLBuilder({ format: true }).build({ [def.key + '_list']: { record: plain() } })) }
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet(def.title.slice(0, 31).replace(/[\\/?*[\]:]/g, ' ')); ws.addRow(['Number', ...(def.kind === 'master' ? [] : ['Date']), 'Status', ...H.map(h => h.head)])
  for (const r of rows) { const lines: Row[] = def.lines[0] ? r.data[def.lines[0].key] ?? [] : []; for (let i = 0; i < Math.max(1, lines.length); i++) ws.addRow([r.no, ...(def.kind === 'master' ? [] : [asDate(r.date)]), r.status, ...H.map(h => (h.line ? val(h.f, lines[i]?.[h.f.key]) : i ? null : val(h.f, r.data[h.f.key])))]) }
  ws.columns.forEach(k => (k.width = 18)); style(ws); return buf(wb)
}
const cell = (v: any): any => (v === null || v === undefined ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === 'object' ? cell(v.result ?? v.text ?? v.richText?.map((x: any) => x.text).join('') ?? '') : v)
export async function sheet(file: Buffer): Promise<Row[]> {
  const wb = new ExcelJS.Workbook(); try { await wb.xlsx.load(file as any) } catch { throw new Fail('This is not a readable .xlsx file') }
  const ws = wb.worksheets[0]; if (!ws) throw new Fail('The file has no sheet'); if (ws.rowCount > 100000) throw new Fail('The sheet is longer than 1,00,000 rows. Split it.')
  let h = 1; for (let i = 1; i <= Math.min(15, ws.rowCount); i++) if ((ws.getRow(i).values as any[]).filter(x => cell(x) !== '').length >= 2) { h = i; break }
  const names = (ws.getRow(h).values as any[]).map(x => String(cell(x)).trim()), out: Row[] = []; ws.eachRow((r, i) => { if (i <= h) return; const o: Row = {}; names.forEach((k, j) => { if (k) o[k] = cell(r.getCell(j).value) }); if (Object.values(o).some(v => v !== '')) out.push(o) }); return out
}
export const isoDate = (v: any): string => { const s = String(v ?? '').trim(); let m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(s); if (m) return `${m[1]}-${m[2]}-${m[3]}`; m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(s); if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; m = /^(\d{1,2})[- ]([A-Za-z]{3})[a-z]*[- ](\d{2,4})$/.exec(s); if (m) { const k = 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(m[2].toLowerCase()) / 3 + 1; if (k >= 1) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${String(k).padStart(2, '0')}-${m[1].padStart(2, '0')}` } return s }
export async function find(c: Ctx, types: string[], name: string) { return (await c.t.one("select id from records where doctype=any($1::text[]) and (company_id is null or company_id=$2) and status in ('active','submitted') and (lower(title)=lower($3) or lower(no)=lower($3) or lower(data->>'code')=lower($3) or lower(no||' · '||title)=lower($3)) order by (lower(title)=lower($3)) desc limit 1", [types, c.company, name.trim()]))?.id as string | undefined }
async function convert(c: Ctx, f: Field, v: any): Promise<any> {
  if (v === '' || v === undefined || v === null) return undefined; if (f.type === 'date') return isoDate(v); if (f.type === 'bool') return /^(y|yes|true|1)$/i.test(String(v)); if (f.type === 'num' || f.type === 'money') return typeof v === 'number' ? v : String(v).replace(/[,₹\s]/g, '')
  if (f.type === 'link') { const id = await find(c, VLINK[f.link!] ?? [f.link!], String(v)); if (!id) throw new Fail(`${f.label} "${v}" was not found`); return id } if (f.options) return f.options.find(o => o.toLowerCase() === String(v).trim().toLowerCase()) ?? String(v); return String(v)
}
/** Each document is saved on its own, so one bad row never blocks the good ones. */
export async function importDocs(run: <T>(fn: (c: Ctx) => Promise<T>) => Promise<T>, doctype: string, name: string, file: Buffer) {
  const def = defOf(doctype), H = heads(def), docs: { at: number; raw: Row; lines: Row[] }[] = []
  if (/\.xlsx$/i.test(name)) { const rows = await sheet(file), by = new Map<string, { at: number; raw: Row; lines: Row[] }>(); rows.forEach((r, i) => { const norm = Object.fromEntries(Object.entries(r).map(([k, v]) => [k.replace(/\s*\*$/, ''), v])), key = String(norm['Entry No.'] || norm['Number'] || '') || `row${i}`; let e = def.lines.length ? by.get(key) : undefined; if (!e) { e = { at: i + 2, raw: norm, lines: [] }; by.set(key, e); docs.push(e) } e.lines.push(norm) }) }
  else { let recs: Row[]; try { recs = /\.xml$/i.test(name) ? [new XMLParser({ parseTagValue: false }).parse(file.toString('utf8'))[def.key + '_list']?.record ?? []].flat() : JSON.parse(file.toString('utf8')).records } catch { throw new Fail('The file could not be read') } if (!Array.isArray(recs)) throw new Fail('The file has no records'); recs.forEach((r, i) => docs.push({ at: i + 1, raw: { ...Object.fromEntries(usable(def.fields).map(f => [f.label, r[f.key]])), Date: r.date }, lines: def.lines[0] ? [r[def.lines[0].key] ?? []].flat().map((x: Row) => Object.fromEntries(usable(def.lines[0].fields).map(f => [`${def.lines[0].label}: ${f.label}`, x[f.key]]))) : [] })) }
  if (docs.length > 10000) throw new Fail('Import at most 10,000 records at a time'); let saved = 0; const errors: Row[] = []
  for (const e of docs) try { await run(async c => { const d: Row = {}; if (e.raw.Date) d.date = isoDate(e.raw.Date); for (const h of H.filter(h => !h.line)) d[h.f.key] = await convert(c, h.f, e.raw[h.head]); if (def.lines[0]) { d[def.lines[0].key] = []; for (const l of e.lines) { const x: Row = {}; for (const h of H.filter(h => h.line)) { const v = await convert(c, h.f, l[h.head]); if (v !== undefined) x[h.f.key] = v } if (Object.keys(x).length) d[def.lines[0].key].push(x) } } await save(c, doctype, null, d) }); saved++ } catch (x: any) { errors.push({ row: e.at, message: x?.message ?? String(x) }) }
  return { saved, failed: errors.length, errors: errors.slice(0, 500) }
}
