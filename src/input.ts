import { UserError } from './errors.ts'

type Body = Record<string, string | string[] | undefined>
export const body = (req: { body: unknown }) => (req.body ?? {}) as Body
export const query = (req: { query: unknown }) => (req.query ?? {}) as Record<string, string | undefined>

export function text(b: Body, name: string, label: string, max = 120, required = true): string {
  const v = String(b[name] ?? '').trim()
  if (!v && required) throw new UserError(`Remplissez « ${label} ».`)
  if (v.length > max) throw new UserError(`« ${label} » est trop long (${max} caractères au plus).`)
  return v
}

export function integer(b: Body, name: string, label: string, min: number, max: number): number {
  const v = Number(String(b[name] ?? '').replace(/\s/g, ''))
  if (!Number.isInteger(v) || v < min || v > max) throw new UserError(`« ${label} » doit être un nombre entre ${min} et ${max}.`)
  return v
}

/** Montant saisi en unité courante, rendu dans l'unité enregistrée. */
export function amount(b: Body, name: string, label: string, decimals: number): number {
  const s = String(b[name] ?? '').replace(/[\s\u202f\u00a0]/g, '').replace(',', '.')
  const v = Number(s) * 10 ** decimals
  if (!s || !Number.isFinite(v) || v < 0 || v > 1e10 || Math.abs(v - Math.round(v)) > 1e-6) {
    throw new UserError(`« ${label} » n’est pas un montant valable${decimals ? '' : ' (nombre entier)'}.`)
  }
  return Math.round(v)
}

export function id(v: unknown): number {
  const n = Number(v)
  if (!Number.isSafeInteger(n) || n < 1) throw new UserError('Page introuvable.', 404)
  return n
}

export const ids = (v: string | string[] | undefined) => (v === undefined ? [] : [v].flat()).slice(0, 1000).map(id)

export function found<T>(row: T | undefined): T {
  if (!row) throw new UserError('Page introuvable.', 404)
  return row
}

export function mac(v: string): string {
  const hex = v.replace(/[^0-9a-f]/gi, '').toUpperCase()
  if (hex.length !== 12) throw new UserError('L’adresse MAC doit ressembler à 6C:3B:6B:12:34:56.')
  return hex.match(/../g)!.join(':')
}
