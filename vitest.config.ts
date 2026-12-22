import { defineConfig } from 'vitest/config'
export default defineConfig({ test: { include: ['tests/api/**/*.test.ts'], testTimeout: 20_000, hookTimeout: 60_000, maxWorkers: 4 } })
