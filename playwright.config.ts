import { defineConfig } from '@playwright/test'
import { existsSync } from 'node:fs'
const chrome = '/opt/pw-browsers/chromium'
export default defineConfig({
  testDir: 'tests/e2e', timeout: 40_000, workers: 4, fullyParallel: true, reporter: 'list',
  use: { baseURL: 'http://localhost:3100', actionTimeout: 8_000, serviceWorkers: 'block', launchOptions: existsSync(chrome) ? { executablePath: chrome } : {} },
  webServer: { command: 'tsx tests/serve.ts', url: 'http://localhost:3100/api/health', reuseExistingServer: !process.env.CI, timeout: 60_000 },
})
