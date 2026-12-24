import {
  createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, scrypt, timingSafeEqual,
} from 'node:crypto'
import { promisify } from 'node:util'
import { config } from './config.ts'

const kdf = promisify(scrypt) as (p: string, s: Buffer, n: number, o: object) => Promise<Buffer>
const COST = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  return `${salt.toString('hex')}:${(await kdf(password, salt, 32, COST)).toString('hex')}`
}

export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [salt = '', hash = ''] = stored.split(':')
  const got = await kdf(password, Buffer.from(salt, 'hex'), 32, COST)
  const want = Buffer.from(hash, 'hex')
  return got.length === want.length && timingSafeEqual(got, want)
}

export const token = (bytes = 24) => randomBytes(bytes).toString('base64url')
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

/** Chiffre un secret avant de l'enregistrer (AES-256-GCM). */
export function seal(plain: string): string {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', config.appKey, iv)
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()])
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64')
}

export function open(sealed: string): string {
  const b = Buffer.from(sealed, 'base64')
  const d = createDecipheriv('aes-256-gcm', config.appKey, b.subarray(0, 12))
  d.setAuthTag(b.subarray(12, 28))
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8')
}

// Sans 0/o, 1/l/i : les codes sont recopiés à la main depuis un papier.
const CODE_CHARS = '23456789abcdefghjkmnpqrstuvwxyz'
export const ticketCode = (length: number, digits = false) => {
  const chars = digits ? CODE_CHARS.slice(0, 8) : CODE_CHARS
  return Array.from({ length }, () => chars[randomInt(chars.length)]).join('')
}

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
export function newTotpSecret(): string {
  return Array.from(randomBytes(32), (b) => B32[b & 31]).join('')
}

export function totpAt(secret: string, step: number): string {
  let bits = ''
  for (const c of secret) bits += B32.indexOf(c).toString(2).padStart(5, '0')
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)))
  const msg = Buffer.alloc(8)
  msg.writeBigUInt64BE(BigInt(step))
  const h = createHmac('sha1', key).update(msg).digest()
  const o = h[19]! & 15
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

/** Renvoie le pas de temps utilisé, ou null. `after` empêche de rejouer un code. */
export function checkTotp(secret: string, code: string, after = 0): number | null {
  const now = Math.floor(Date.now() / 30000)
  for (const step of [now, now - 1, now + 1]) {
    if (step > after && totpAt(secret, step) === code) return step
  }
  return null
}
