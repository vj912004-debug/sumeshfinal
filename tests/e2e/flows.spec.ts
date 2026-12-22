import { expect, test } from '@playwright/test'
import { login } from './login.ts'

test('dashboard shows the figures of the running company', async ({ page }) => {
  await login(page, 'admin'); await page.goto('/'); await expect(page.locator('main h1')).toHaveText('MD Dashboard'); await expect(page.locator('main dl')).toContainText('of 2 in fleet'); await expect(page.locator('main dl')).toContainText('L')
  await page.goto('/s/tax_invoice'); await expect(page.locator('main tbody tr')).toHaveCount(2)
})
test('enquiry becomes a quotation without typing again', async ({ page }) => {
  await login(page, 'sales'); await page.goto('/s/enquiry/new'); await page.getByLabel('Customer *').fill('Demo Steel'); await page.getByRole('option', { name: /Demo Steel/ }).click(); await page.getByLabel('Subject *').fill('Two plants'); await page.getByLabel('Machine Model').first().fill('SP-TOF'); await page.getByRole('option', { name: /SP-TOF-6000/ }).click()
  await page.getByLabel('Qty').first().fill('2'); await page.getByRole('button', { name: 'Save', exact: true }).click(); await expect(page.locator('main h1')).toContainText('ENQ/'); await page.getByRole('button', { name: 'Quotation', exact: true }).click(); await expect(page.locator('main h1')).toHaveText('New Quotation')
  await expect(page.getByLabel('Customer *')).toHaveValue(/Demo Steel/); await expect(page.getByLabel('Qty').first()).toHaveValue('2'); await page.getByRole('button', { name: 'Submit' }).click(); await expect(page.locator('main h1')).toContainText('QT/'); await expect(page.locator('main')).toContainText('34,22,000.00')
})
test('alerts and dashboards update without a reload', async ({ page }) => {
  await login(page, 'admin'); await page.goto('/s/md_dashboard'); await expect(page.getByRole('heading', { name: 'MD Dashboard' })).toBeVisible(); await page.waitForTimeout(1000)
  const again = page.waitForResponse(r => r.url().includes('/api/dash/md'), { timeout: 8000 }); await page.request.post('/api/docs/lead', { data: { name: 'Live Update Lead', source: 'Website', status: 'New' } }); expect((await again).ok()).toBe(true)
})
test('a wrong form is not saved and says why', async ({ page }) => { await login(page, 'admin'); await page.goto('/s/customer/new'); await page.getByRole('button', { name: 'Save', exact: true }).click(); await expect(page.locator('[aria-invalid=true]').first()).toBeVisible(); await expect(page.getByRole('alert').first()).toContainText('required') })
test('field form is kept without network and sent later', async ({ page, context }) => {
  await login(page, 'service'); await page.goto('/s/visit_report/new'); await page.getByLabel('Person Met *').fill('Site incharge'); await page.getByLabel('Discussion *').fill('Offline visit note'); await context.setOffline(true); await page.getByRole('button', { name: 'Save', exact: true }).click(); await expect(page.getByText('No network 1 to send')).toBeVisible()
  await context.setOffline(false); await expect(page.getByText('1 saved form sent to the server')).toBeVisible({ timeout: 15_000 }); await page.goto('/s/visit_report'); await page.reload(); await expect(page.locator('main tbody')).toContainText('Site incharge')
})
test('roles limit what is visible', async ({ page }) => { await login(page, 'gate'); await page.goto('/s/ledger_report'); await expect(page.getByRole('alert')).toContainText('cannot open'); expect((await page.request.get('/api/report/ledger_report')).status()).toBe(403); await expect(page.getByRole('navigation')).not.toContainText('Accounts') })
test('customer sees own records only', async ({ page }) => {
  await login(page, 'customer'); await page.goto('/'); await expect(page.locator('h1')).toHaveText('Demo Transformers Ltd'); await page.getByRole('tab', { name: 'Invoices' }).click(); await expect(page.locator('main')).toContainText('TI/'); await expect(page.locator('main')).not.toContainText('Demo Steel'); expect((await page.request.get('/api/docs/customer')).status()).toBe(403)
  await page.getByRole('tab', { name: 'Service' }).click(); await page.getByLabel('Problem in short').fill('Heater not working'); await page.getByRole('button', { name: 'Send' }).click(); await expect(page.locator('main')).toContainText('Heater not working')
})
test('invoice prints as PDF', async ({ page }) => { await login(page, 'admin'); const l = await (await page.request.get('/api/docs/tax_invoice')).json(), r = await page.request.get(`/api/doc/${l.rows[0].id}/print?pdf=1`, { timeout: 30_000 }); expect(r.headers()['content-type']).toBe('application/pdf'); expect((await r.body()).subarray(0, 4).toString()).toBe('%PDF') })
