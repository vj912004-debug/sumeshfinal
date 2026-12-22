import { PARTY_GROUP } from '../../shared/docs.ts'
import { r2, type Row } from '../../shared/calc.ts'
import { addDays, fyOf, fyStart, type Ctx } from './core.ts'

export interface Bal { id: string; name: string; doctype: string; code?: string; group: string; groupCode: string; root: string; nature: 'A' | 'L' | 'I' | 'E'; open: number; dr: number; cr: number; close: number }
export interface Grp { id: string; name: string; code?: string; parent?: string; nature: 'A' | 'L' | 'I' | 'E' }
export async function groups(c: Ctx) {
  const rows = await c.t.q("select id,title,data from records where doctype='ledger_groups'")
  const m = new Map<string, Grp>(rows.map(r => [r.id, { id: r.id, name: r.title, code: r.data.code, parent: r.data.parent_id, nature: (r.data.nature as string)[0] as Grp['nature'] }]))
  const root = (g: Grp): Grp => { let x = g, i = 0; while (x.parent && m.get(x.parent) && i++ < 20) x = m.get(x.parent)!; return x }
  /** Nearest system code going up, so custom sub-groups behave like the group they sit under. */
  const code = (g: Grp): string => { let x: Grp | undefined = g, i = 0; while (x && !x.code && i++ < 20) x = m.get(x.parent ?? ''); return x?.code ?? '' }
  return { m, root, code, byCode: (k: string) => [...m.values()].find(g => g.code === k)! }
}
/** Ledger balances between two dates. Income and expense ledgers restart every financial year; earlier profit is `prior`. */
export async function balances(c: Ctx, from: string, to: string): Promise<{ rows: Bal[]; prior: number }> {
  const G = await groups(c), fs = fyStart(fyOf(from))
  const raw = await c.t.q(`select l.id,l.title,l.doctype,l.data->>'code' code,l.data->>'group_id' gid,
    coalesce(sum(g.dr-g.cr) filter (where g.date<$2),0)::float8 o, coalesce(sum(g.dr-g.cr) filter (where g.date<$4),0)::float8 oldyears,
    coalesce(sum(g.dr) filter (where g.date>=$2),0)::float8 dr, coalesce(sum(g.cr) filter (where g.date>=$2),0)::float8 cr
    from gl g join records l on l.id=g.ledger_id where g.company_id=$1 and g.date<=$3 group by 1,2,3,4,5 order by l.title`, [c.company, from, to, fs])
  let prior = 0; const rows: Bal[] = []
  for (const r of raw) {
    const g = r.doctype === 'ledgers' ? G.m.get(r.gid)! : G.byCode(PARTY_GROUP[r.doctype]), nature = G.root(g).nature
    let open = r.o; if (nature === 'I' || nature === 'E') { prior -= r.oldyears; open = r2(r.o - r.oldyears) }
    rows.push({ id: r.id, name: r.title, doctype: r.doctype, code: r.code, group: g.name, groupCode: G.code(g), root: G.root(g).name, nature, open: r2(open), dr: r2(r.dr), cr: r2(r.cr), close: r2(open + r.dr - r.cr) })
  }
  return { rows, prior: r2(prior) }
}
export async function stockValue(c: Ctx, date: string) { return (await c.t.one('select coalesce(sum(value),0)::float8 v from stock where company_id=$1 and date<=$2', [c.company, date]))!.v as number }

export async function profitLoss(c: Ctx, from: string, to: string) {
  const { rows } = await balances(c, from, to), os = await stockValue(c, addDays(from, -1)), osAll = await openingIn(c, from, to), cs = await stockValue(c, to)
  const mv = (b: Bal) => r2(b.dr - b.cr), sum = (codes: string[]) => rows.filter(b => codes.includes(b.groupCode) && (b.nature === 'I' || b.nature === 'E')), tot = (x: Bal[]) => r2(x.reduce((a, b) => a + mv(b), 0))
  const sales = sum(['sales']), purchase = sum(['purchase']), di = sum(['dir_inc']), de = sum(['dir_exp']), ii = sum(['ind_inc']), ie = sum(['ind_exp']), open = r2(os + osAll)
  const gross = r2(-tot(sales) - tot(di) + cs - open - tot(purchase) - tot(de)), net = r2(gross - tot(ii) - tot(ie))
  return { sales, purchase, di, de, ii, ie, open, close: r2(cs), gross, net, revenue: r2(-tot(sales)), tot }
}
/** Opening stock vouchers dated inside the period are opening stock, not this period's production. */
async function openingIn(c: Ctx, from: string, to: string) { return (await c.t.one("select coalesce(sum(s.value),0)::float8 v from stock s join records r on r.id=s.record_id where s.company_id=$1 and s.date between $2 and $3 and r.doctype='m17_opening_stock'", [c.company, from, to]))!.v as number }

export async function balanceSheet(c: Ctx, on: string) {
  const fs = fyStart(fyOf(on)), { rows, prior } = await balances(c, fs, on), cs = await stockValue(c, on), pl = await profitLoss(c, fs, on)
  const assets: Row[] = [], liab: Row[] = [], g = new Map<string, { nature: string; total: number; rows: Bal[] }>()
  for (const b of rows) if ((b.nature === 'A' || b.nature === 'L') && b.groupCode !== 'stock' && Math.abs(b.close) > 0.004) { const k = b.group; const e = g.get(k) ?? { nature: b.nature, total: 0, rows: [] }; e.total = r2(e.total + b.close); e.rows.push(b); g.set(k, e) }
  for (const [name, e] of g) (e.nature === 'A' ? assets : liab).push({ name, amount: e.nature === 'A' ? e.total : -e.total, rows: e.rows })
  assets.push({ name: 'Closing Stock', amount: r2(cs), rows: [] })
  // Opening-stock ledger is replaced by the live stock value; earlier stock movement belongs to earlier profit.
  const osLedger = r2(rows.filter(b => b.groupCode === 'stock').reduce((a, b) => a + b.close, 0)), brought = r2(prior + (pl.open - osLedger))
  if (brought) liab.push({ name: 'Profit & Loss A/c (brought forward)', amount: brought, rows: [] })
  liab.push({ name: 'Profit & Loss A/c (current year)', amount: pl.net, rows: [] })
  const ta = r2(assets.reduce((a, x) => a + x.amount, 0)), tl = r2(liab.reduce((a, x) => a + x.amount, 0))
  return { assets, liab, ta, tl, diff: r2(ta - tl), pl, rows, stock: cs }
}
