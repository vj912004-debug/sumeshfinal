import { expect, test } from 'vitest'
import { calc, gstinOk, inr, validate, words } from '../../shared/calc.ts'
import { CATALOG } from '../../shared/catalog.ts'
import { ALIAS, DOCS } from '../../shared/docs.ts'
import { CUSTOM, REPORTS, SETTINGS } from '../../shared/screens.ts'

test('GST splits by state and rounds to the rupee', () => {
  const items = [{ qty: 3, rate: 333.33, gst: 18 }], a = calc('tax_invoice', { pos: 'Gujarat', items }, 'Gujarat'), b = calc('tax_invoice', { pos: 'Goa', items }, 'Gujarat')
  expect([a.taxable, a.cgst, a.sgst, a.igst, a.total, a.round_off]).toEqual([999.99, 90, 90, 0, 1180, 0.01]); expect([b.cgst, b.igst, b.total]).toEqual([0, 180, 1180])
})
test('reverse charge tax is shown but not billed', () => { const d = calc('tax_invoice', { pos: 'Gujarat', reverse_charge: true, items: [{ qty: 1, rate: 1000, gst: 18 }] }, 'Gujarat'); expect([d.cgst, d.total]).toEqual([90, 1000]) })
test('Indian numbers', () => { expect(inr(12345678.5)).toBe('1,23,45,678.50'); expect(words(10250000.5)).toMatch(/One Crore Two Lakh Fifty Thousand/i) })
test('GSTIN check digit', () => { expect(gstinOk('27AAPFU0939F1ZV')).toBe(true); expect(gstinOk('27AAPFU0939F1ZW')).toBe(false) })
test('required fields', () => { expect(validate('customer', {}).map(e => e.field)).toContain('name') })
test('every entry of the specification has a screen', () => {
  const all = CATALOG.flatMap(m => m.subs.flatMap(s => s[1])); expect([CATALOG.length, CATALOG.reduce((a, m) => a + m.subs.length, 0), all.length]).toEqual([29, 116, 383]); expect(new Set(all.map(x => x[0])).size).toBe(383)
  expect(all.map(x => x[0]).filter(k => !(DOCS[k] || ALIAS[k] || REPORTS[k] || SETTINGS[k] || (CUSTOM as any)[k]))).toEqual([])
})
test('links between documents point to documents', () => { for (const d of Object.values(DOCS)) for (const k of d.next ?? []) expect(DOCS[k] ?? ALIAS[k] ?? d.key + ' -> ' + k).toBeTypeOf('object') })
