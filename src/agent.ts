import { log, notify } from './audit.ts'
import { token } from './crypto.ts'
import { many, one, run, type Db, type Row } from './db.ts'
import { roughly } from './format.ts'
import { activate } from './tickets.ts'

const OPS_PER_TURN = 150
const MAC = /^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/i
const int = (s: string | undefined) => (s && /^\d{1,15}$/.test(s) ? Number(s) : 0)

/** Adresse de la page de connexion du hotspot, si elle est exploitable. */
function loginHost(s: string | undefined): string | null {
  return s && s !== '0.0.0.0' && /^[a-z0-9][a-z0-9.-]{0,120}$/i.test(s) ? s.toLowerCase() : null
}

/**
 * Un échange avec un routeur. Corps reçu, une ligne par élément :
 *   wz1|lot confirmé|ordres refusés|version|modèle|uptime|heure sûre|hôte|connectés
 *   C|code|commentaire du ticket      S|code|mac|ip|secondes|octets reçus|octets envoyés
 * Réponse : wz1|heure|vite|lot|  puis  numéro|ordre|valeurs|  puis  end
 */
export async function exchange(db: Db, router: Row, body: string): Promise<string> {
  const lines = body.split(/\r?\n/).filter(Boolean)
  const head = (lines.shift() ?? '').split('|')
  if (head[0] !== 'wz1') throw new Error('en-tête inconnu')
  const [, batch, failed, version, board, uptimeS, clock, host, total] = head

  if (batch) {
    await run(db, `with done as (
        update router_ops set acked_at = now(), failed = id = any($3::bigint[])
        where router_id = $1 and sent_batch = $2 and acked_at is null returning ticket_id, failed)
      update tickets set synced_at = now() where id in (select ticket_id from done where not failed)`,
    router.id, batch, (failed ?? '').split(',').map(int).filter(Boolean))
  }

  const active: object[] = []
  for (const line of lines) {
    const f = line.split('|')
    if (f[0] === 'C') {
      const [tag, kind, end, start, mac = ''] = (f[2] ?? '').split(',')
      if (tag !== 'wz' || !int(end) || !int(start)) continue
      await activate(db, router.id, f[1]!, int(start), int(end), MAC.test(mac) ? mac.toUpperCase() : '')
      if (kind === 'X') {
        await run(db, `update tickets set status = 'expired', expires_at = least(expires_at, now())
          where router_id = $1 and code = $2 and status = 'active'`, router.id, f[1])
      }
    } else if (f[0] === 'S' && active.length < 200) {
      active.push({ code: (f[1] ?? '').slice(0, 64), mac: MAC.test(f[2] ?? '') ? f[2]!.toUpperCase() : '', ip: (f[3] ?? '').slice(0, 45), s: int(f[4]), up: int(f[5]), down: int(f[6]) })
    }
  }

  const now = Date.now()
  const uptime = int(uptimeS)
  const gap = router.last_seen ? Math.round((now - router.last_seen.getTime()) / 1000) : 0
  // Une durée d'allumage plus courte que prévu veut dire que le routeur a redémarré entre-temps.
  const restarted = router.last_seen && router.uptime_s !== null && uptime < router.uptime_s + gap - 60
  if (router.state !== 'online') {
    await run(db, `insert into router_events (router_id, kind, gap_s) values ($1, 'online', $2)`, router.id, gap)
    if (router.state === 'pending') await log(db, router.org_id, 'Plateforme', `Le routeur « ${router.name} » est relié.`)
    else {
      await notify(db, router.org_id, `🟢 ${router.name} est revenu en ligne après ${roughly(gap)}. ${restarted
        ? 'Il a redémarré : coupure de courant probable.' : 'Il est resté allumé : coupure internet probable.'}`, { kind: 'online', title: 'Routeur de nouveau en ligne', link: `/app/routeurs/${router.id}` })
    }
  } else if (restarted) {
    await run(db, `insert into router_events (router_id, kind, gap_s) values ($1, 'restart', $2)`, router.id, gap)
    const count = await one(db, `select count(*)::int n from router_events where router_id = $1 and kind = 'restart' and at > now() - interval '24 hours'`, router.id)
    const recent = await one(db, `select 1 from notifications where org_id = $1 and kind = 'restart' and link = $2 and created_at > now() - interval '6 hours' limit 1`, router.org_id, `/app/routeurs/${router.id}`)
    if ((count?.n ?? 0) >= 3 && !recent) {
      await notify(db, router.org_id, `⚠️ ${router.name} a redémarré ${count!.n} fois au cours des dernières 24 heures. Vérifiez son alimentation électrique.`, { kind: 'restart', title: 'Routeur qui redémarre souvent', link: `/app/routeurs/${router.id}` })
    }
  }
  await run(db, `update routers set state = 'online', state_since = case when state = 'online' then state_since else now() end,
      last_seen = now(), version = $2, board = $3, uptime_s = $4, clock_ok = $5, login_host = $6, active_count = $7, active_list = $8
    where id = $1`,
  router.id, (version ?? '').slice(0, 40), (board ?? '').slice(0, 60), uptime, clock === '1', loginHost(host), int(total), JSON.stringify(active))

  // Inutile d'ajouter un ticket déjà utilisé, terminé ou supprimé.
  await run(db, `update router_ops o set acked_at = now() from tickets t
    where o.router_id = $1 and o.acked_at is null and t.id = o.ticket_id
      and (t.status in ('expired','deleted') or (t.status = 'active' and o.line like '%|||'))`, router.id)
  const ops = await many(db, `select id, line from router_ops where router_id = $1 and acked_at is null order by id limit ${OPS_PER_TURN}`, router.id)
  let next = ''
  if (ops.length) {
    next = token(9)
    // Le redémarrage est confirmé dès l'envoi : le rejouer ferait redémarrer en boucle.
    await run(db, `update router_ops set sent_batch = $2, acked_at = case when line = 'R|' then now() end where id = any($1::bigint[])`,
      ops.map((o) => o.id), next)
  }
  const fast = router.fast_until && router.fast_until.getTime() > now ? 1 : 0
  return [`wz1|${Math.floor(now / 1000)}|${fast}|${next}|`, ...ops.map((o) => `${o.id}|${o.line}`), 'end', ''].join('\n')
}

/** Déclare hors ligne les routeurs silencieux, et prévient leur gérant. */
export async function detectOffline(db: Db, afterS: number): Promise<number> {
  const lost = await many(db, `update routers set state = 'offline', state_since = now(), active_count = 0, active_list = '[]'
    where state = 'online' and deleted_at is null and last_seen < now() - make_interval(secs => $1) returning *`, afterS)
  for (const r of lost) {
    await run(db, `insert into router_events (router_id, kind) values ($1, 'offline')`, r.id)
    await notify(db, r.org_id, `🔴 ${r.name} ne répond plus depuis ${roughly(Math.round((Date.now() - r.last_seen.getTime()) / 1000))}. Vérifiez le courant et internet. Les tickets déjà actifs continuent de fonctionner si le routeur est allumé.`, { kind: 'offline', title: 'Routeur hors ligne', link: `/app/routeurs/${r.id}` })
  }
  return lost.length
}

export async function routerByToken(db: Db, hash: string): Promise<Row | undefined> {
  return one(db, 'select * from routers where token_hash = $1 and deleted_at is null for update', hash)
}
