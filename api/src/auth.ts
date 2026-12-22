import { createHash, createHmac, randomBytes, scrypt as _s, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { db, type Q } from './db.ts'
import { Fail, NIL, seal, setting, unseal, type User } from './core.ts'
const scrypt = promisify(_s) as (p: string, s: Buffer, n: number) => Promise<Buffer>
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
export async function hash(p: string) { const s = randomBytes(16); return s.toString('hex') + ':' + (await scrypt(p, s, 64)).toString('hex') }
export async function verify(p: string, h: string) { const [s, k] = h.split(':'); return timingSafeEqual(await scrypt(p, Buffer.from(s, 'hex'), 64), Buffer.from(k, 'hex')) }
export async function checkPolicy(t: Q, p: string) {
  const c = await setting(t, NIL, 'password_policy'); const e: string[] = []
  if ((p ?? '').length < Math.max(8, +c.min_length || 0)) e.push(`at least ${Math.max(8, +c.min_length || 0)} characters`)
  if (c.need_mixed && !(/[a-z]/.test(p) && /[A-Z]/.test(p))) e.push('a capital and a small letter')
  if (c.need_digit && !/\d/.test(p)) e.push('a digit')
  if (c.need_symbol && !/[^\w\s]/.test(p)) e.push('a symbol')
  if (e.length) throw new Fail('Password needs ' + e.join(', '))
}
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
export const newTotp = () => Array.from(randomBytes(32), b => B32[b & 31]).join('')
export function totp(secret: string, step = Math.floor(Date.now() / 30000)) {
  const bits = [...secret].map(c => B32.indexOf(c).toString(2).padStart(5, '0')).join('')
  const k = Buffer.from(bits.match(/.{8}/g)!.map(b => parseInt(b, 2))); const m = Buffer.alloc(8); m.writeBigUInt64BE(BigInt(step))
  const h = createHmac('sha1', k).update(m).digest(), o = h[19] & 15
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0')
}
export const totpOk = (secret: string, code: string) => { const s = Math.floor(Date.now() / 30000); return [s, s - 1, s + 1].some(x => totp(secret, x) === String(code).trim()) }
const dummy = hash('not-a-real-password')
export async function login(email: string, password: string, code: string | undefined, ip: string, agent: string) {
  email = String(email ?? '').trim().toLowerCase(); password = String(password ?? '')
  const u = await db.one('select * from users where email=$1', [email]); const c = await setting(db, NIL, 'password_policy')
  const deny = async (reason: string, msg = 'Wrong email or password') => { await db.q('insert into login_log(email,user_id,ok,reason,ip,agent) values ($1,$2,false,$3,$4,$5)', [email.slice(0, 200), u?.id ?? null, reason, ip, agent?.slice(0, 300)]); throw new Fail(msg, 401) }
  const good = await verify(password, u?.password ?? (await dummy))
  if (!u || !u.active) return deny('unknown or inactive user')
  if (u.locked_until && new Date(u.locked_until) > new Date()) return deny('locked', 'Too many wrong attempts. Try again later or ask the administrator.')
  const wrong = async (why: string, msg?: string) => { const lock = u.failed + 1 >= (+c.max_failed || 5); await db.q(`update users set failed=$2, locked_until=$3 where id=$1`, [u.id, lock ? 0 : u.failed + 1, lock ? new Date(Date.now() + (+c.lock_minutes || 15) * 6e4) : null]); return deny(why, msg) }
  if (!good) return wrong('wrong password')
  if (u.totp_on) { if (!code) throw new Fail('Enter the 6-digit code from your authenticator app', 401, { need_code: true }); if (!totpOk(unseal(u.totp_secret), code)) return wrong('wrong 2FA code', 'Wrong authenticator code') }
  const expired = +c.expiry_days > 0 && Date.now() - +new Date(u.password_at) > c.expiry_days * 864e5
  await db.q('update users set failed=0, locked_until=null, must_change = must_change or $2 where id=$1', [u.id, expired])
  const token = randomBytes(32).toString('base64url'), hours = +c.session_hours || 12
  await db.q('delete from sessions where expires_at < now()')
  await db.q('insert into sessions(token_hash,user_id,expires_at) values ($1,$2,$3)', [sha(token), u.id, new Date(Date.now() + hours * 36e5)])
  await db.q('insert into login_log(email,user_id,ok,reason,ip,agent) values ($1,$2,true,null,$3,$4)', [email, u.id, ip, agent?.slice(0, 300)])
  return { token, maxAge: hours * 36e5 }
}
export async function session(token?: string): Promise<(User & { must_change: boolean; totp_on: boolean }) | null> {
  if (!token) return null
  return (await db.one(`select u.id,u.email,u.name,u.role,u.companies,u.employee_id,u.customer_id,u.must_change,u.totp_on,r.perms from sessions s join users u on u.id=s.user_id join roles r on r.name=u.role where s.token_hash=$1 and s.expires_at>now() and u.active`, [sha(token)])) ?? null
}
export const logout = (token?: string) => db.q('delete from sessions where token_hash=$1', [sha(token ?? '')])
export async function setPassword(t: Q, userId: string, p: string, mustChange: boolean, keep?: string) {
  await checkPolicy(t, p)
  await t.q('update users set password=$2,password_at=now(),must_change=$3,failed=0,locked_until=null where id=$1', [userId, await hash(p), mustChange])
  await t.q('delete from sessions where user_id=$1 and token_hash<>$2', [userId, sha(keep ?? '')])
}
export { seal, unseal }
