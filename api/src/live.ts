import type { Response } from 'express'
const open = new Set<Response>()
/** Streams end after ten minutes. The browser opens a new one by itself, which checks the login again. */
export function listen(r: Response) { open.add(r); const beat = setInterval(() => r.write(': \n\n'), 25_000), end = setTimeout(() => r.end(), 600_000); r.on('close', () => { clearInterval(beat); clearTimeout(end); open.delete(r) }) }
let wait: ReturnType<typeof setTimeout> | undefined
export function changed() { if (!open.size) return; wait ??= setTimeout(() => { wait = undefined; for (const r of open) r.write('data: changed\n\n') }, 300) }
export function hangUp() { for (const r of open) r.end(); open.clear() }
