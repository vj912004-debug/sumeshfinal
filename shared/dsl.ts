// Compact field language used by every screen definition.
//   name[*][!][^][:type | >linkedScreen | =Opt A,Opt B][%feature][|Label]
//   *  required    !  calculated / read-only    ^  shown in the list view
//   %feature  only visible while that Company Feature is switched on
export type FieldType = 'text' | 'area' | 'num' | 'money' | 'date' | 'time' | 'bool' | 'email' | 'phone' | 'gstin' | 'pan' | 'ifsc' | 'select' | 'link' | 'secret' | 'sign' | 'geo' | 'photo' | 'month'
export interface Field { key: string; label: string; type: FieldType; req?: boolean; ro?: boolean; list?: boolean; link?: string; options?: string[]; feat?: string }
export type Kind = 'master' | 'entry' | 'doc'
export interface LineDef { key: string; label: string; fields: Field[]; min?: number }
export interface DocDef {
  key: string; title: string
  /** master: reference data. entry: numbered on save, stays editable. doc: draft -> submit (posts to accounts/stock) -> cancel */
  kind: Kind
  prefix?: string; fields: Field[]; lines: LineDef[]
  tax?: 'out' | 'in'; gl?: string; stock?: string
  next?: string[]; load?: [string, string][]; fill?: Record<string, string>
  /** masters shared by both companies unless scoped */
  scoped?: boolean; module?: string; titleField: string; sensitive?: boolean; print?: 'tax' | 'letter' | 'form'
}
const title = (k: string) => k.replace(/_id$/, '').split('_').map(w => ({ gst: 'GST', pan: 'PAN', gstin: 'GSTIN', no: 'No.', qty: 'Qty', hsn: 'HSN/SAC', uom: 'UOM', po: 'PO', lr: 'LR', tds: 'TDS', tcs: 'TCS', pf: 'PF', esi: 'ESI', uan: 'UAN', ifsc: 'IFSC', irn: 'IRN' } as Record<string, string>)[w] ?? w[0].toUpperCase() + w.slice(1)).join(' ')
export function F(src: string): Field[] {
  return src.split(';').map(s => s.trim()).filter(Boolean).map(s => {
    const m = /^([a-z0-9_]+)([*!^]*)(?::([a-z]+)|>([a-z0-9_]+)|=([^%|]+))?(?:%([a-z]+))?(?:\|(.+))?$/.exec(s)
    if (!m) throw new Error('Bad field definition: ' + s)
    const [, key, flags, type, link, opts, feat, label] = m
    const f: Field = { key, label: label ?? title(key), type: link ? 'link' : opts ? 'select' : (type as FieldType) ?? 'text' }
    if (flags.includes('*')) f.req = true
    if (flags.includes('!')) f.ro = true
    if (flags.includes('^')) f.list = true
    if (link) f.link = link
    if (opts) f.options = opts.split(',').map(o => o.trim())
    if (feat) f.feat = feat
    return f
  })
}
