let send: ((e: unknown) => void) | undefined
/** Error tracking is off unless SENTRY_DSN is set. No request data, user or form content is sent. */
export async function startReports() {
  if (!process.env.SENTRY_DSN || send) return
  const S = await import('@sentry/node')
  S.init({ dsn: process.env.SENTRY_DSN, environment: process.env.NODE_ENV, tracesSampleRate: 0, defaultIntegrations: false, beforeSend: e => { delete e.request; delete e.user; delete e.server_name; delete e.breadcrumbs; return e } })
  send = e => { const code = (e as any)?.code, x = new Error(code ? `Database error ${code}` : ((e as Error)?.name ?? 'Error')); x.stack = `${x.name}: ${x.message}\n` + String((e as Error)?.stack ?? '').split('\n').filter(l => /^\s+at /.test(l)).join('\n'); S.captureException(x) }
}
export const report = (e: unknown) => send?.(e)
