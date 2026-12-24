import { hoursLine } from './closures.ts'
import { many, one, run, type Db, type Row } from './db.ts'

/** Version des scripts installés sur les routeurs. À augmenter quand un ordre change. */
export const AGENT_VERSION = 4

const ros = (kbps: number) => (kbps % 1000 === 0 ? `${kbps / 1000}M` : `${kbps}k`)
export const profileName = (planId: number) => `wz${planId}`

export async function push(db: Db, routerId: number, line: string): Promise<void> {
  await run(db, 'insert into router_ops (router_id, line) values ($1, $2)', routerId, line)
}

/** Demande au routeur ses Wi-Fi, ses ports et ses comptes MikroTik. */
export async function askInventory(db: Db, routerId: number): Promise<void> {
  if (!await one(db, `select 1 from router_ops where router_id = $1 and line = 'J|' and sent_batch is null and acked_at is null`, routerId)) await push(db, routerId, 'J|')
}

export const planLine = (p: Row) => `P|${profileName(p.id)}|${ros(p.up_kbps)}/${ros(p.down_kbps)}|${p.devices}|${p.lock_device ? 1 : 0}|`

/** Envoie un ordre à tous les routeurs rattachés du compte. */
export async function pushAll(db: Db, orgId: number, line: string): Promise<void> {
  await run(db, `insert into router_ops (router_id, line)
    select id, $2 from routers where org_id = $1 and deleted_at is null and token_hash is not null order by id`, orgId, line)
}

/** Routeurs rattachés où un ticket doit exister : le sien, ou tous. */
const TARGETS = `tickets t join plans p on p.id = t.plan_id join routers r on r.org_id = t.org_id and r.deleted_at is null and r.token_hash is not null
  and (r.id = t.router_id or t.everywhere)`

/**
 * Envoie l'état complet de tickets : T crée s'il manque, E crée ou remplace.
 * Valeurs : code, forfait, durée, octets, fin, début, mot de passe, MAC, suspendu, compteurs à zéro.
 */
async function send(db: Db, op: 'T' | 'E', where: string, value: unknown, reset = false): Promise<void> {
  await run(db, `insert into router_ops (router_id, ticket_id, line)
    select r.id, t.id, '${op}|' || t.code || '|wz' || t.plan_id || '|' ||
      case when t.status = 'active' then greatest(t.duration_s, extract(epoch from t.expires_at - t.activated_at)::bigint) else t.duration_s end || '|' ||
      coalesce(t.quota_mb, 0)::bigint * 1048576 || '|' ||
      case when t.status = 'active' then extract(epoch from t.expires_at)::bigint || '|' || extract(epoch from t.activated_at)::bigint else '|' end || '|' ||
      coalesce(t.password, '') || '|' || case when p.lock_device and t.status = 'active' then coalesce(t.mac, '') else '' end || '|' ||
      case when t.suspended then 1 else 0 end || '|${reset ? 1 : 0}|'
    from ${TARGETS} where ${where} and (t.status = 'new' or (t.status = 'active' and t.expires_at > now()))
    order by t.id, r.id`, value)
}

/** Ajoute aux routeurs les tickets qui répondent au filtre. */
export const pushTickets = (db: Db, where: 'batch_id' | 'router_id' | 'id', value: number) =>
  send(db, 'T', where === 'router_id' ? 'r.id = $1' : `t.${where} = $1`, value)

/** Impose l'état d'un ticket déjà présent : prolongation, ou première connexion sur un autre routeur. */
export const replaceTicket = (db: Db, id: number, reset = false) => send(db, 'E', 't.id = $1', id, reset)

/** Même ordre pour chaque ticket, sur tous les routeurs où il existe. */
export async function pushFor(db: Db, ids: number[], op: 'D' | 'C' | 'F' | 'S' | 'K', value = ''): Promise<void> {
  await run(db, `insert into router_ops (router_id, line) select r.id, $2 || '|' || t.code || '|' || $3 from ${TARGETS}
    where t.id = any($1::bigint[]) order by t.id, r.id`, ids, op, value && `${value}|`)
}

/** Reconstruit tout l'état d'un routeur neuf, remplacé ou réinitialisé. */
export async function resync(db: Db, router: Row): Promise<void> {
  await run(db, 'delete from router_ops where router_id = $1 and acked_at is null', router.id)
  const plans = await many(db, `select * from plans p where org_id = $1
    and (archived_at is null or exists (select 1 from tickets t where t.plan_id = p.id and (t.router_id = $2 or t.everywhere) and t.status in ('new','active')))
    order by id`, router.org_id, router.id)
  for (const p of plans) await push(db, router.id, planLine(p))
  await push(db, router.id, 'L|')
  const hours = hoursLine((await one(db, 'select closures from orgs where id = $1', router.org_id))!, router.timezone)
  await push(db, router.id, hours)
  await run(db, 'update routers set hours = $2 where id = $1', router.id, hours)
  for (const b of await many(db, 'select mac, allowed from devices where org_id = $1 order by id', router.org_id)) {
    await push(db, router.id, `${b.allowed ? 'G' : 'B'}|${b.mac}|`)
  }
  await run(db, `update tickets set synced_at = null where router_id = $1 and not everywhere and status in ('new','active')`, router.id)
  await pushTickets(db, 'router_id', router.id)
  if (router.far_wanted) {
    if (router.net2) await push(db, router.id, `N|${router.net2.mode}|${router.net2.port}|`)
    await askInventory(db, router.id)
  }
}
