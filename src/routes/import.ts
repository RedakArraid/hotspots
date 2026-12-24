import type { FastifyInstance, FastifyRequest } from 'fastify'
import { log } from '../audit.ts'
import { mustBeActive, requireOrg } from '../auth.ts'
import { many, one, pool, run, tx, type Row } from '../db.ts'
import { UserError } from '../errors.ts'
import { plural, when } from '../format.ts'
import { html, raw } from '../html.ts'
import { amount, body, found, id, integer, text } from '../input.ts'
import { field, flash, options, page } from '../layout.ts'
import { expiryIn, kindOf, mikhmonMeta, rosRate } from '../mikhmon.ts'
import { planLine, push, pushAll, pushFor, replaceTicket } from '../ops.ts'
import { UNITS, unitOf } from './plans.ts'

const get = async (req: FastifyRequest) => found(await one(pool,
  'select * from routers where id = $1 and org_id = $2 and deleted_at is null and ($3::bigint[] is null or id = any($3))', id((req.params as any).id), req.org.id, req.scope))

/** Import des tickets d'un routeur déjà géré par MikhMon ou à la main. */
export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/routeurs/:id/importer', async (req, reply) => {
    const r = await get(req)
    if (r.state === 'pending') throw new UserError('Reliez d’abord ce routeur.')
    const start = html`<form method="post" action="/app/routeurs/${r.id}/importer/lire"><button class="btn ${r.import_state ? 'quiet' : ''}">${r.import_state ? 'Lire de nouveau' : 'Lire les tickets du routeur'}</button></form>`
    if (r.import_state !== 'ready') {
      return page(req, reply, `Importer dans ${r.name}`, r.import_state === 'reading'
        ? html`<div data-poll="/app/routeurs/${r.id}/importer/etat" data-state="reading"><p class="waiting" role="status">Lecture du routeur en cours, une minute environ…</p></div>${start}`
        : html`<section class="card"><p>Vous utilisez déjà MikhMon ? Récupérez vos profils et vos codes : ceux que vous avez imprimés ou confiés continuent de fonctionner.</p>
          <ol class="guide"><li>La plateforme lit les tickets présents sur le routeur. Rien n’est modifié.</li><li>Vous vérifiez le prix et la durée de chaque profil.</li><li>Vous validez. Les tickets passent alors sous la gestion de la plateforme.</li></ol>${start}</section>`)
    }
    const [profiles, users] = await Promise.all([many(pool, 'select * from import_profiles where router_id = $1 order by name', r.id), many(pool, 'select * from import_users where router_id = $1', r.id)])
    const rows = profiles.map((p) => {
      const mine = users.filter((u) => u.profile === p.name)
      const count = (k: string) => mine.filter((u) => kindOf(u) === k).length
      return { p, meta: mikhmonMeta(p.meta), fresh: count('new'), active: count('active'), skip: count('skip'), limit: mine.find((u) => u.limit_s)?.limit_s ?? 0 }
    }).filter((x) => x.fresh + x.active + x.skip)
    return page(req, reply, `Importer dans ${r.name}`, rows.length ? html`<p>Lecture du ${when(r.import_at, r.timezone)} : ${plural(users.length, 'ticket')}. Vérifiez chaque profil avant de valider.</p>
      <form method="post">${rows.map(({ p, meta, fresh, active, skip, limit }, i) => {
        const seconds = meta?.seconds || limit
        const unit = seconds ? unitOf(seconds) : 86400
        return html`<section class="card form"><h2>${p.name}</h2><input type="hidden" name="profile${i}" value="${p.name}">
          <p>${plural(fresh, 'ticket pas encore utilisé', 'tickets pas encore utilisés')}, ${plural(active, 'en cours', 'en cours')}${skip ? html`, ${plural(skip, 'laissé', 'laissés')} de côté (déjà terminés, désactivés ou au code illisible)` : ''}.</p>
          <label class="check"><input type="checkbox" name="take${i}" value="1" ${meta && fresh + active ? raw('checked') : ''}><span>Importer ce profil</span></label>
          ${field('Nom du forfait', html`<input name="name${i}" value="${p.name}" maxlength="40">`)}${field(`Prix (${req.org.currency})`, html`<input name="price${i}" inputmode="decimal" value="${meta ? meta.price : ''}">`)}
          <fieldset class="pair"><legend>Durée</legend><input name="duration${i}" aria-label="Nombre" inputmode="numeric" value="${seconds ? seconds / unit : ''}"><select name="unit${i}" aria-label="Unité">${options(UNITS, unit)}</select></fieldset></section>`
      })}<input type="hidden" name="count" value="${rows.length}">
        <div class="btns"><button class="btn">Importer les profils cochés</button></div></form>
      <p class="muted">Les tickets en cours gardent leur date de fin. Ils ne sont pas comptés dans vos ventes : MikhMon les a déjà comptés. Après l’import, ne créez plus de tickets avec MikhMon sur ce routeur.</p>${start}`
      : html`<p>Aucun ticket à importer sur ce routeur.</p>${start}`)
  })

  app.get('/app/routeurs/:id/importer/etat', async (req) => ({ state: (await get(req)).import_state }))

  app.post('/app/routeurs/:id/importer/lire', async (req, reply) => {
    const r = await get(req)
    if (r.state !== 'online') throw new UserError('Le routeur est hors ligne. Attendez son retour.')
    if (r.agent < 2) throw new UserError('Ce routeur a une ancienne version des scripts. Ouvrez sa page puis « Relier à nouveau ».')
    await tx(async (db) => {
      await run(db, 'delete from import_users where router_id = $1', r.id)
      await run(db, 'delete from import_profiles where router_id = $1', r.id)
      await run(db, `delete from router_ops where router_id = $1 and line like 'M|%' and acked_at is null`, r.id)
      await run(db, `update routers set import_state = 'reading', fast_until = now() + interval '5 minutes' where id = $1`, r.id)
      await push(db, r.id, 'M|0|')
    })
    return reply.redirect(`/app/routeurs/${r.id}/importer`)
  })

  app.post('/app/routeurs/:id/importer', async (req, reply) => {
    mustBeActive(req.org)
    const r = await get(req)
    const b = body(req)
    const total = { made: 0, active: 0, clash: 0 }
    await tx(async (db) => {
      for (let i = 0; i < integer(b, 'count', 'Profils', 0, 500); i++) {
        if (b[`take${i}`] !== '1') continue
        const p = found(await one(db, 'select * from import_profiles where router_id = $1 and name = $2', r.id, String(b[`profile${i}`])))
        const name = text(b, `name${i}`, 'Nom du forfait', 40)
        const price = amount(b, `price${i}`, `Prix de ${name}`, req.org.decimals)
        const unit = Number(b[`unit${i}`])
        const seconds = integer(b, `duration${i}`, `Durée de ${name}`, 1, 100000) * (UNITS.some(([u]) => u === unit) ? unit : 0)
        if (seconds < 300 || seconds > 366 * 86400) throw new UserError(`« Durée de ${name} » va de 5 minutes à 366 jours.`)
        const [up, down] = rosRate(p.rate) ?? [2000, 5000]
        const lock = mikhmonMeta(p.meta)?.lock ?? false
        const devices = lock ? 1 : Math.min(20, p.devices)
        const same = await one(db, 'select * from plans where org_id = $1 and name = $2 and price = $3 and duration_s = $4 and up_kbps = $5 and down_kbps = $6 and devices = $7 and archived_at is null', req.org.id, name, price, seconds, up, down, devices)
        const plan = same ?? (await one(db, 'insert into plans (org_id, name, price, duration_s, up_kbps, down_kbps, devices, lock_device) values ($1, $2, $3, $4, $5, $6, $7, $8) returning *', req.org.id, name, price, seconds, up, down, devices, lock))!
        if (!same) await pushAll(db, req.org.id, planLine(plan))
        const users = (await many(db, 'select * from import_users where router_id = $1 and profile = $2 order by name', r.id, p.name)).map((u) => ({ u, kind: kindOf(u) })).filter((x) => x.kind !== 'skip')
        if (!users.length) continue
        const batch = (await one(db, 'insert into batches (org_id, router_id, plan_id, qty, name, printed_at) values ($1, $2, $3, $4, $5, now()) returning id', req.org.id, r.id, plan.id, users.length, `Import ${p.name}`.slice(0, 60)))!
        const rows = users.map(({ u, kind }) => ({ code: u.name, pw: u.password === u.name ? null : u.password, ends: kind === 'active' ? expiryIn(u.comment) : null, quota: u.limit_bytes ? Math.max(1, Math.round(u.limit_bytes / 1048576)) : null }))
        const made = await many(db, `insert into tickets (org_id, router_id, plan_id, batch_id, code, password, price, duration_s, quota_mb, status, expires_at, activated_at, synced_at)
          select $1, $2, $3, $4, x.code, x.pw, $5, $6::bigint, x.quota, case when x.ends is null then 'new' else 'active' end,
            x.ends::timestamp at time zone $7, least(now(), (x.ends::timestamp at time zone $7) - make_interval(secs => $6::bigint)), now()
          from jsonb_to_recordset($8::jsonb) x(code text, pw text, ends text, quota integer)
          on conflict (org_id, code) do nothing returning id, status`, req.org.id, r.id, plan.id, batch.id, price, seconds, r.timezone, JSON.stringify(rows))
        await run(db, 'update batches set qty = $2 where id = $1', batch.id, made.length)
        if (!made.length) await run(db, 'delete from batches where id = $1', batch.id)
        for (const t of made) await replaceTicket(db, t.id)
        total.made += made.length
        total.active += made.filter((t) => t.status === 'active').length
        total.clash += users.length - made.length
      }
      if (!total.made && !total.clash) throw new UserError('Cochez au moins un profil qui contient des tickets.')
      // Un ticket terminé entre la lecture et l'import ne doit pas rester utilisable.
      const over = await many(db, `update tickets set status = 'expired' where router_id = $1 and status = 'active' and expires_at <= now() returning id`, r.id)
      await pushFor(db, over.map((t) => t.id), 'K')
      await run(db, 'delete from import_users where router_id = $1', r.id)
      await run(db, 'delete from import_profiles where router_id = $1', r.id)
      await run(db, 'update routers set import_state = null where id = $1', r.id)
      await log(db, req.org.id, req.user.email, `${plural(total.made, 'ticket importé', 'tickets importés')} depuis « ${r.name} ».`)
    })
    flash(reply, `${plural(total.made, 'ticket importé', 'tickets importés')}, dont ${total.active} en cours.${total.clash ? ` ${plural(total.clash, 'code existait', 'codes existaient')} déjà et ${total.clash > 1 ? 'ont été ignorés' : 'a été ignoré'}.` : ''}`)
    return reply.redirect('/app/tickets')
  })
}
