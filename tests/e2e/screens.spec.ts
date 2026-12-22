import { expect, test, type Page } from '@playwright/test'
import { CATALOG } from '../../shared/catalog.ts'
import { DOCS, ALIAS } from '../../shared/docs.ts'
import { login } from './login.ts'

/** Opens every entry of the sidebar, and the New form of every document, and fails on any error. */
const watch = (page: Page, bad: string[]) => { page.on('pageerror', e => bad.push('script: ' + e.message)); page.on('console', m => { if (m.type() === 'error') bad.push('console: ' + m.text().slice(0, 300)) }); page.on('response', r => { if (r.status() >= 400) bad.push(`${r.status()} ${r.url()}`) }) }
for (const m of CATALOG) test(`module ${m.no} ${m.title}`, async ({ page }) => {
  test.setTimeout(240_000); const bad: string[] = [], problems: string[] = []; watch(page, bad); await login(page, 'admin')
  for (const [, screens] of m.subs) for (const [key, title] of screens) {
    bad.length = 0; await page.goto('/s/' + key); await expect(page.locator('main h1')).toContainText(title); await expect(page.getByRole('status').filter({ hasText: 'Loading' })).toHaveCount(0); if (await page.locator('main [role=alert]').count()) problems.push(`${key}: ${await page.locator('main [role=alert]').first().innerText()}`)
    if (bad.length) problems.push(`${key}: ${bad.join(' | ')}`)
    if (DOCS[key] || ALIAS[key]) { bad.length = 0; await page.goto(`/s/${key}/new`); await expect(page.locator('main h1')).toContainText('New'); await expect(page.locator('main form section').first()).toBeVisible(); if (bad.length) problems.push(`${key}/new: ${bad.join(' | ')}`) }
  }
  expect(problems).toEqual([])
})
