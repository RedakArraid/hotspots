import { many, run, type Db, type Row } from './db.ts'

/** Fermeture du Wi-Fi, chaque jour, à l'heure du routeur. Elle peut passer minuit. */
export interface Closure { label: string; from: string; to: string }
export const MAX_CLOSURES = 8

const DAY = 1440
/** Minutes depuis minuit, ou -1 si l'heure n'existe pas. */
export const minutes = (s: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s) ? Number(s.slice(0, 2)) * 60 + Number(s.slice(3)) : -1
const valid = (org: Row) => (Array.isArray(org.closures) ? org.closures as Closure[] : []).filter((c) => minutes(c.from) >= 0 && minutes(c.to) >= 0 && c.from !== c.to).slice(0, MAX_CLOSURES)

const localMinute = (tz: string, now: Date) => minutes(now.toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }))
const inside = (c: Closure, m: number) => { const a = minutes(c.from), b = minutes(c.to); return a < b ? m >= a && m < b : m >= a || m < b }

/** Heure de réouverture si le Wi-Fi est fermé en ce moment, sinon rien. */
export function closedUntil(org: Row, tz: string, now = new Date()): string | null {
  const list = valid(org)
  let m = localMinute(tz, now), end: string | null = null
  // Deux fermetures peuvent se suivre.
  for (let i = 0; i < list.length; i++) {
    const c = list.find((x) => inside(x, m))
    if (!c) break
    end = c.to
    m = minutes(c.to)
  }
  return end
}

export const closureText = (org: Row) => valid(org).map((c) => `de ${c.from} à ${c.to}`).join(' et ')

/** Ordre envoyé au routeur : plages en minutes UTC, augmentées de 1000 pour garder quatre chiffres. */
export function hoursLine(org: Row, tz: string, now = new Date()): string {
  const shift = localMinute(tz, now) - (now.getUTCHours() * 60 + now.getUTCMinutes())
  const utc = (s: string) => (minutes(s) - shift + 2 * DAY) % DAY
  const ranges = valid(org).flatMap((c) => {
    const a = utc(c.from), b = utc(c.to)
    return a < b ? [[a, b]] : b ? [[a, DAY], [0, b]] : [[a, DAY]]
  })
  return `H|${ranges.map(([a, b]) => `${a! + 1000}-${b! + 1000},`).join('')}|`
}

/** Envoie l'horaire aux routeurs où il a changé : réglage modifié, ou passage à l'heure d'été. */
export async function syncHours(db: Db, orgId?: number): Promise<void> {
  const list = await many(db, `select r.id, r.timezone, r.hours, o.closures from routers r join orgs o on o.id = r.org_id
    where r.deleted_at is null and r.token_hash is not null and ($1::bigint is null or r.org_id = $1) and (r.hours <> '' or o.closures <> '[]')`, orgId ?? null)
  for (const r of list) {
    const line = hoursLine(r, r.timezone)
    if (line === (r.hours || 'H||')) continue
    await run(db, 'update routers set hours = $2 where id = $1', r.id, line)
    await run(db, 'insert into router_ops (router_id, line) values ($1, $2)', r.id, line)
  }
}
