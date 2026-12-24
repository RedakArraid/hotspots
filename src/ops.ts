import { many, run, type Db, type Row } from './db.ts'

const ros = (kbps: number) => (kbps % 1000 === 0 ? `${kbps / 1000}M` : `${kbps}k`)
export const profileName = (planId: number) => `wz${planId}`

export async function push(db: Db, routerId: number, line: string): Promise<void> {
  await run(db, 'insert into router_ops (router_id, line) values ($1, $2)', routerId, line)
}

export const planLine = (p: Row) =>
  `P|${profileName(p.id)}|${ros(p.up_kbps)}/${ros(p.down_kbps)}|${p.devices}|${p.lock_mac ? '1|' : ''}`

export const accountLine = (a: Row) => {
  const quotaBytes = a.quota_mb ? Math.round(a.quota_mb * 1048576) : 0
  const expires = a.expires_at ? Math.floor(new Date(a.expires_at).getTime() / 1000) : ''
  return `A|${a.username}|${a.password}|${profileName(a.plan_id)}|${quotaBytes}|${expires}|`
}

export const removeAccountLine = (username: string) => `X|${username}|`

/** Envoie un ordre à tous les routeurs rattachés du compte. */
export async function pushAll(db: Db, orgId: number, line: string): Promise<void> {
  await run(db, `insert into router_ops (router_id, line)
    select id, $2 from routers where org_id = $1 and deleted_at is null and token_hash is not null order by id`, orgId, line)
}

/** Ajoute au routeur les tickets qui répondent au filtre. */
export async function pushTickets(db: Db, where: 'batch_id' | 'router_id' | 'id', value: number): Promise<void> {
  await run(db, `insert into router_ops (router_id, ticket_id, line)
    select router_id, id,
      'T|' || code || '|wz' || plan_id || '|' || duration_s || '|' || coalesce(quota_mb, 0)::bigint * 1048576 || '|' ||
      case when status = 'active'
        then extract(epoch from expires_at)::bigint || '|' || extract(epoch from activated_at)::bigint
        else '|' end || '|'
    from tickets where ${where} = $1 and (status = 'new' or (status = 'active' and expires_at > now()))
    order by id`, value)
}

/** Reconstruit tout l'état d'un routeur neuf, remplacé ou réinitialisé. */
export async function resync(db: Db, router: Row): Promise<void> {
  await run(db, 'delete from router_ops where router_id = $1 and acked_at is null', router.id)
  const plans = await many(db, `select * from plans p where org_id = $1
    and (archived_at is null or exists (select 1 from tickets t where t.plan_id = p.id and t.router_id = $2 and t.status in ('new','active')))
    order by id`, router.org_id, router.id)
  for (const p of plans) await push(db, router.id, planLine(p))
  await push(db, router.id, 'L|')
  for (const b of await many(db, 'select mac from blocked_devices where org_id = $1 order by id', router.org_id)) {
    await push(db, router.id, `B|${b.mac}|`)
  }
  const accounts = await many(db, `select * from client_accounts
    where org_id = $1 and (router_id is null or router_id = $2) and status = 'active'
      and (expires_at is null or expires_at > now()) order by id`, router.org_id, router.id)
  for (const a of accounts) await push(db, router.id, accountLine(a))
  await run(db, `update tickets set synced_at = null where router_id = $1 and status in ('new','active')`, router.id)
  await pushTickets(db, 'router_id', router.id)
}
