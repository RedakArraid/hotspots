import { log, notify } from './audit.ts'
import { many, one, run, type Db, type Row } from './db.ts'
import { plural, roughly } from './format.ts'
import { replaceTicket } from './ops.ts'

/**
 * Rend aux clients le temps perdu pendant une coupure qui vient de finir.
 * Chaque ticket reçoit la part de la coupure tombée pendant sa validité, même s'il s'est terminé entre-temps.
 */
export async function giveBack(db: Db, router: Row, eventId: number, author: string): Promise<number | null> {
  const e = await one(db, `update router_events set credited = 0 where id = $1 and router_id = $2 and kind = 'online' and gap_s > 0 and credited is null and at > now() - interval '3 days' returning *`, eventId, router.id)
  if (!e) return null
  const done = await many(db, `update tickets set status = 'active', expires_at = greatest(expires_at, now())
      + (least(expires_at, $3::timestamptz) - greatest(activated_at, $2::timestamptz))
    where router_id = $1 and status in ('active','expired') and not cut and activated_at < $3 and expires_at > $2 returning id`,
  router.id, new Date(e.at.getTime() - e.gap_s * 1000), e.at)
  for (const t of done) await replaceTicket(db, t.id)
  await run(db, 'update router_events set credited = $2 where id = $1', e.id, done.length)
  if (done.length) {
    const text = `Temps rendu à ${plural(done.length, 'client')} de « ${router.name} » après une coupure de ${roughly(e.gap_s)}.`
    await log(db, router.org_id, author, text)
    if (author === 'Plateforme') await notify(db, router.org_id, `⏱️ ${text}`)
  }
  return done.length
}

/** Au retour d'un routeur : temps rendu si la coupure est assez longue, puis alerte si elles se répètent. */
export async function afterOutage(db: Db, router: Row, eventId: number, gapS: number): Promise<void> {
  const org = (await one(db, 'select credit_min from orgs where id = $1', router.org_id))!
  // Si la plateforme elle-même était arrêtée, le silence du routeur ne prouve pas une coupure chez les clients.
  if (org.credit_min && gapS >= org.credit_min * 60 && process.uptime() > gapS) await giveBack(db, router, eventId, 'Plateforme')
  await unstable(db, router)
}

export async function unstable(db: Db, router: Row): Promise<void> {
  const n = (await one(db, `select count(*) n from router_events where router_id = $1 and kind in ('online','restart') and coalesce(gap_s, 0) > 0 and at > now() - interval '24 hours'`, router.id))!.n
  if (n < 4 || !await run(db, `update routers set flap_at = now() where id = $1 and (flap_at is null or flap_at < now() - interval '24 hours')`, router.id)) return
  await notify(db, router.org_id, `⚠️ ${router.name} a décroché ou redémarré ${n} fois en 24 heures. Vérifiez son alimentation, la multiprise et le câble internet.`, undefined, 'restart')
}
