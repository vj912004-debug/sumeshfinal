import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { inr, n, r2, type Row } from '../../../shared/calc.ts'
import { api, can, useApp } from '../api.ts'
import { Busy, Empty, Oops, Page, Table } from '../ui.tsx'
import type { P } from './index.tsx'

/** Lakh and crore short form, as used in Indian accounts. */
const short = (v: number, money: boolean) => { const a = Math.abs(v), f = (x: number, s: string) => (v < 0 ? '-' : '') + (money ? '₹' : '') + (Math.round(x * 100) / 100).toLocaleString('en-IN') + s; return a >= 1e7 ? f(a / 1e7, ' Cr') : a >= 1e5 ? f(a / 1e5, ' L') : a >= 1e4 && money ? f(Math.round(a / 100) / 10, 'K') : f(a, '') }
const COLOR = ['var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c4)']
function Chart({ c }: { c: Row }) {
  const [table, setTable] = useState(false), money = c.unit === '₹', S = c.series as { key: string; label: string }[], flat = c.type === 'hbar', none = c.rows.every((r: Row) => S.every(s => !n(r[s.key]))), stack = c.type === 'stack', top = (r: Row) => [...S].reverse().find(s => n(r[s.key]))?.key
  const tick = { fill: 'var(--dim)', fontSize: 12 }, axis = { stroke: 'var(--grid)' }
  return <section className="card p-4" aria-label={c.title}><div className="mb-2 flex items-start justify-between gap-2"><h2>{c.title}</h2>{!none && <button className="lnk text-[13px]" onClick={() => setTable(!table)}>{table ? 'Show chart' : 'Show table'}</button>}</div>
    {S.length > 1 && !table && !none && <ul className="mb-2 flex flex-wrap gap-x-4 text-[13px] text-dim">{S.map((s, i) => <li key={s.key} className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: COLOR[i] }} />{s.label}</li>)}</ul>}
    {none ? <Empty>No figures yet.</Empty> : table ? <Table columns={[{ key: 'name', label: '' }, ...S.map(s => ({ key: s.key, label: s.label, type: money ? 'money' : 'num' }))]} rows={c.rows} /> :
      <div style={{ height: flat ? Math.max(120, c.rows.length * 34 + 30) : 240 }}><ResponsiveContainer width="100%" height="100%"><BarChart data={c.rows} layout={flat ? 'vertical' : 'horizontal'} margin={{ top: 18, right: flat ? 36 : 4, bottom: 0, left: 0 }} barGap={2} accessibilityLayer>
        <CartesianGrid stroke="var(--grid)" vertical={flat} horizontal={!flat} />
        {flat ? <><XAxis type="number" hide allowDecimals={false} /><YAxis type="category" dataKey="name" width={118} tick={tick} axisLine={axis} tickLine={false} interval={0} /></> : <><XAxis dataKey="name" tick={tick} axisLine={axis} tickLine={false} interval={0} /><YAxis tick={tick} axisLine={false} tickLine={false} width={money ? 62 : 32} allowDecimals={money} tickFormatter={v => short(v, money)} /></>}
        <Tooltip cursor={{ fill: 'var(--soft)' }} content={({ active, payload, label }) => active && payload?.length ? <div className="rounded-md border border-line bg-card px-3 py-2 shadow-lg"><b>{label}</b>{payload.map((p: any) => <div key={p.dataKey} className="flex items-center gap-2"><span className="size-2.5 rounded-sm" style={{ background: p.color }} /><span className="text-dim">{p.name}</span><span className="ml-auto pl-4 tabular-nums">{money ? '₹' + inr(p.value) : p.value}</span></div>)}{stack && <div className="mt-1 flex border-t border-line pt-1"><span className="text-dim">Total</span><span className="ml-auto tabular-nums">₹{inr(r2(payload.reduce((a: number, p: any) => a + n(p.value), 0)))}</span></div>}</div> : null} />
        {S.map((s, i) => <Bar key={s.key} dataKey={s.key} name={s.label} fill={COLOR[i]} stackId={stack ? 'a' : undefined} maxBarSize={24} isAnimationActive={false} radius={stack ? undefined : flat ? [0, 4, 4, 0] : [4, 4, 0, 0]} shape={stack ? ((p: any) => { const h = Math.max(0, p.height - 2), last = top(p.payload) === s.key; return h > 0 ? <path fill={COLOR[i]} d={last ? `M${p.x},${p.y + p.height}V${p.y + 2 + Math.min(4, h)}q0,-${Math.min(4, h)} 4,-${Math.min(4, h)}h${p.width - 8}q4,0 4,${Math.min(4, h)}V${p.y + p.height}Z` : `M${p.x},${p.y + 2}h${p.width}v${h}h-${p.width}Z`} /> : <g /> }) : undefined}>{S.length === 1 && <LabelList dataKey={s.key} position={flat ? 'right' : 'top'} fill="var(--ink)" fontSize={12} formatter={(v: any) => (n(v) ? short(n(v), money) : '')} />}</Bar>)}
      </BarChart></ResponsiveContainer></div>}</section>
}
export function Dashboard({ title, mode }: P) {
  const company = useApp(s => s.company), name = useApp(s => s.me!.companies.find(c => c.id === s.company)?.name), q = useQuery({ queryKey: ['dash', mode, company], queryFn: () => api('dash/' + mode), refetchInterval: 300_000 })
  if (q.isPending) return <Busy />; if (q.isError) return <Oops e={q.error} retry={() => q.refetch()} />; const T: Record<string, string> = { bad: 'text-bad', warn: 'text-warn', good: 'text-good' }
  return <Page title={title} sub={name}><dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">{q.data.tiles.map((t: Row) => { const box = <><dt className="text-dim">{t.label}</dt><dd className={'mt-1 text-2xl font-semibold ' + (t.tone === 'bad' ? 'text-bad' : '')} title={t.type === 'money' ? '₹' + inr(t.value) : undefined}>{t.type === 'money' ? short(t.value, true) : t.value}</dd>{t.hint && <dd className={T[t.tone] ?? 'text-dim'}>{t.hint}</dd>}</>; return t.link && can(t.link) ? <Link key={t.label} to={'/s/' + t.link} className="card block p-4 hover:border-teal">{box}</Link> : <div key={t.label} className="card p-4">{box}</div> })}</dl>
    <div className="mt-3 grid gap-3 xl:grid-cols-2">{q.data.charts.map((c: Row) => <Chart key={c.title} c={c} />)}{q.data.lists.map((l: Row) => <section key={l.title} className="card"><div className="flex items-center justify-between px-4 pt-3 pb-2"><h2>{l.title}</h2>{can(l.link) && <Link className="lnk text-[13px]" to={'/s/' + l.link}>See all</Link>}</div>{l.rows.length ? <Table columns={l.columns.map(([key, label, type]: string[]) => ({ key, label, type }))} rows={l.rows} link /> : <Empty>Nothing here now.</Empty>}</section>)}</div></Page>
}
