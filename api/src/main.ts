import 'dotenv/config'
import 'reflect-metadata'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { Catch, HttpException, Module, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import express, { type NextFunction, type Request, type Response } from 'express'
import { openDb } from './db.ts'
import { AuthApi, DocsApi, TalkApi, ToolsApi, limit } from './api.ts'
import { seed } from './seed.ts'
import { start } from './jobs.ts'
import { changed, hangUp } from './live.ts'
import { report, startReports } from './errors.ts'

@Module({ controllers: [AuthApi, DocsApi, ToolsApi, TalkApi] })
class App {}

@Catch()
class Errors implements ExceptionFilter {
  catch(e: any, host: ArgumentsHost) {
    const r = host.switchToHttp().getResponse<Response>(), q = host.switchToHttp().getRequest<Request>(); if (r.headersSent) return void r.end()
    if (e instanceof HttpException) { const b = e.getResponse(); return void r.status(e.getStatus()).json(typeof b === 'string' ? { message: b } : b) }
    if (e?.code === '22P02' || e?.code === '22007' || e?.code === '22008') return void r.status(400).json({ message: 'A value has the wrong format' })
    if (e?.code === '23505') return void r.status(409).json({ message: 'This record already exists' }); if (e?.code === '23503') return void r.status(409).json({ message: 'This record is used elsewhere' })
    if (e?.type === 'entity.too.large') return void r.status(413).json({ message: 'The file is too large' }); if (e?.status === 400) return void r.status(400).json({ message: 'The request could not be read' })
    console.error(`${q.method} ${q.path}:`, e); report(e); r.status(500).json({ message: 'Something went wrong on the server. It has been written to the server log.' })
  }
}
function secret() {
  if (process.env.APP_SECRET) return; if (process.env.NODE_ENV === 'production') throw new Error('APP_SECRET must be set in production')
  const f = 'data/app-secret'; mkdirSync('data', { recursive: true }); if (!existsSync(f)) writeFileSync(f, randomBytes(32).toString('hex'), { mode: 0o600 }); process.env.APP_SECRET = readFileSync(f, 'utf8').trim()
}
export async function boot(o: { memory?: boolean; port?: number; quiet?: boolean; jobs?: boolean; before?: () => Promise<void> } = {}) {
  secret(); await startReports(); const db = await openDb({ memory: o.memory }); const first = await seed(o.quiet); await o.before?.()
  const app = await NestFactory.create<NestExpressApplication>(App, { logger: ['error', 'warn'], bodyParser: false }); app.disable('x-powered-by'); if (process.env.TRUST_PROXY) app.set('trust proxy', +process.env.TRUST_PROXY || 1)
  app.use((q: Request, r: Response, next: NextFunction) => {
    r.setHeader('x-content-type-options', 'nosniff'); r.setHeader('referrer-policy', 'same-origin'); r.setHeader('x-frame-options', 'SAMEORIGIN'); r.setHeader('permissions-policy', 'camera=(self), geolocation=(self), microphone=()')
    r.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'"); if ((process.env.PUBLIC_URL ?? '').startsWith('https:')) r.setHeader('strict-transport-security', 'max-age=31536000')
    if (q.path.startsWith('/api/')) { r.setHeader('cache-control', 'no-store'); if (q.path !== '/api/health') try { limit('all:' + (/erp_session=([\w-]{20,})/.exec(q.headers.cookie ?? '')?.[1] ?? q.ip), 1200, 6e4) } catch { return void r.status(429).json({ message: 'Too many requests. Wait a minute.' }) }
      // Browsers cannot send these content types across sites without asking first, so together with SameSite cookies this stops forged requests.
      if (!['GET', 'HEAD', 'OPTIONS'].includes(q.method) && +(q.headers['content-length'] ?? 0) > 0 && !/^application\/(json|octet-stream)/.test(q.headers['content-type'] ?? '')) return void r.status(415).json({ message: 'Unsupported content type' }) }
    if (q.path.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(q.method)) r.on('finish', () => { if (r.statusCode < 400) changed() })
    next()
  })
  app.use(express.json({ limit: '12mb', verify: (q: any, _r, b) => { if (q.url?.startsWith('/api/hooks/')) q.rawBody = b } })); app.use(express.raw({ type: 'application/octet-stream', limit: '60mb' })); app.useGlobalFilters(new Errors())
  const dist = join(import.meta.dirname, '../../dist'); if (existsSync(dist)) { app.use(express.static(dist, { index: false, maxAge: '1h', setHeaders: (r, p) => { if (/\/assets\//.test(p)) r.setHeader('cache-control', 'public, max-age=31536000, immutable'); if (/sw\.js$/.test(p)) r.setHeader('cache-control', 'no-cache') } })); app.use((q: Request, r: Response, next: NextFunction) => (['GET', 'HEAD'].includes(q.method) && !q.path.startsWith('/api') ? r.setHeader('cache-control', 'no-cache').sendFile(join(dist, 'index.html')) : next())) }
  const srv = await app.listen(o.port ?? +(process.env.PORT ?? 3000)), port = (srv.address() as { port: number }).port; const stop = o.jobs === false || process.env.JOBS === 'off' ? () => {} : start(); if (!o.quiet) console.log(`Sumesh ERP is running on http://localhost:${port}  (${db.kind})`)
  return { app, first, port, async close() { stop(); hangUp(); await app.close(); await (await import('./print.ts')).closeBrowser(); await db.close() } }
}
if (import.meta.filename === process.argv[1]) boot().then(s => { for (const k of ['SIGINT', 'SIGTERM'] as const) process.on(k, () => { s.close().finally(() => process.exit(0)) }) }).catch(e => { console.error(e); process.exit(1) })
