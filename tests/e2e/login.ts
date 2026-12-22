import { expect, type Page } from '@playwright/test'
export async function login(page: Page, who: string) { const r = await page.request.post('/api/auth/login', { data: { email: `${who}@erp.local`, password: 'Admin-pass-123' } }); expect(r.ok()).toBeTruthy() }
