import type { FastifyInstance, FastifyRequest } from 'fastify'
import { log } from '../audit.ts'
import { requireOrg } from '../auth.ts'
import { many, one, pool, run, tx, type Db, type Row } from '../db.ts'
import { UserError } from '../errors.ts'
import { duration, FOREVER, money, plural, speed } from '../format.ts'
import { html, raw } from '../html.ts'
import { amount, body, found, id, integer, text } from '../input.ts'
import { badge, empty, field, flash, options, guideLink, page } from '../layout.ts'
import { planLine, pushAll } from '../ops.ts'

export const UNITS: [number, string][] = [[60, 'minutes'], [3600, 'heures'], [86400, 'jours']]
const CHOICES: [number, string][] = [...UNITS, [FOREVER, 'sans limite de temps']]

/** Réception et envoi, en Mbit/s. Le choix ne fait que remplir les deux champs. */
const SPEEDS: [string, string][] = [['', 'À la main'], ['2/1', 'Économique : 2 et 1 Mbit/s'], ['5/2', 'Standard : 5 et 2 Mbit/s'], ['10/5', 'Rapide : 10 et 5 Mbit/s'], ['100/100', 'Sans limite réelle : 100 et 100 Mbit/s']]

/** La plus grande unité qui tombe juste. */
export const unitOf = (s: number) => (s >= FOREVER ? FOREVER : s % 86400 === 0 ? 86400 : s % 3600 === 0 ? 3600 : 60)

const form = (org: Row, p?: Row) => {
  const unit = p ? unitOf(p.duration_s) : 3600
  return html`<form method="post" class="form card">
    ${field('Nom', html`<input name="name" value="${p?.name ?? ''}" required maxlength="40" placeholder="Journée">`)}
    ${field(`Prix (${org.currency})`, html`<input name="price" inputmode="decimal" value="${p ? p.price / 10 ** org.decimals : ''}" required>`, p ? '0 pour un forfait gratuit. Le nouveau prix vaut pour les prochains tickets. Ceux déjà créés gardent le leur.' : '0 pour un forfait gratuit.')}
    <fieldset class="pair"><legend>Durée</legend><input name="duration" aria-label="Nombre" inputmode="numeric" value="${p ? p.duration_s / unit : '24'}"><select name="unit" aria-label="Unité">${options(CHOICES, unit)}</select>
      <small>Elle démarre à la première connexion et court même si le client se déconnecte. Sans limite de temps, fixez plutôt un volume maximum.</small></fieldset>
    ${field('Vitesse prédéfinie', html`<select data-speed-preset>${options(SPEEDS, p ? `${p.down_kbps / 1000}/${p.up_kbps / 1000}` : '5/2')}</select>`, 'Remplit les deux champs suivants, que vous pouvez ajuster.')}
    <fieldset class="pair"><legend>Vitesse par ticket (Mbit/s)</legend>
      <label>Réception<input name="down" inputmode="decimal" value="${p ? p.down_kbps / 1000 : '5'}" required></label>
      <label>Envoi<input name="up" inputmode="decimal" value="${p ? p.up_kbps / 1000 : '2'}" required></label></fieldset>
    ${field('Appareils en même temps', html`<input name="devices" type="number" min="1" max="20" value="${p?.devices ?? 1}" required>`)}
    ${field('Volume maximum (Mo)', html`<input name="quota" inputmode="numeric" value="${p?.quota_mb ?? ''}">`, 'Laissez vide pour un volume illimité.')}
    <label class="check"><input type="checkbox" name="lock" value="1" ${p?.lock_device ? raw('checked') : ''}><span>Réserver chaque ticket au premier téléphone qui l’utilise</span></label>
    <label class="check"><input type="checkbox" name="online" value="1" ${!p || p.online ? raw('checked') : ''}><span>Proposer aussi en vente en ligne</span></label>
    <button class="btn">Enregistrer</button></form>`
}

function read(req: FastifyRequest) {
  const b = body(req)
  const unit = Number(b.unit)
  if (!CHOICES.some(([s]) => s === unit)) throw new UserError('Choisissez une unité de durée.')
  const seconds = unit === FOREVER ? FOREVER : integer(b, 'duration', 'Durée', 1, 100000) * unit
  if (seconds < 300 || (seconds > 366 * 86400 && seconds !== FOREVER)) throw new UserError('La durée va de 5 minutes à 366 jours.')
  const kbps = (name: string, label: string) => {
    const v = Math.round(Number(String(b[name] ?? '').replace(',', '.')) * 1000)
    if (!(v >= 64 && v <= 1_000_000)) throw new UserError(`« ${label} » doit être entre 0,064 et 1 000 Mbit/s.`)
    return v
  }
  return [
    text(b, 'name', 'Nom', 40), amount(b, 'price', 'Prix', req.org.decimals), seconds, kbps('up', 'Envoi'), kbps('down', 'Réception'),
    b.lock === '1' ? 1 : integer(b, 'devices', 'Appareils en même temps', 1, 20), String(b.quota ?? '').trim() ? integer(b, 'quota', 'Volume maximum', 1, 10_000_000) : null, b.online === '1', b.lock === '1',
  ] as const
}

/** Les prix peuvent être affichés sur la page de connexion. */
const refreshPages = async (db: Db, org: Row) => { if (org.page.plans) await pushAll(db, org.id, 'L|') }

const get = async (req: FastifyRequest) => found(await one(pool, 'select * from plans where id = $1 and org_id = $2 and archived_at is null', id((req.params as any).id), req.org.id))

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/forfaits', async (req, reply) => {
    const all = await many(pool, 'select * from plans where org_id = $1 order by price, id', req.org.id)
    const list = all.filter((p) => !p.archived_at), gone = all.filter((p) => p.archived_at)
    const add = html`<a class="btn" href="/app/forfaits/nouveau">Créer un forfait</a>`
    return page(req, reply, 'Forfaits', html`${guideLink('forfaits')}${list.length ? html`<div class="plans">${list.map((p) => html`<a class="ticket" href="/app/forfaits/${p.id}">
      <strong>${money(p.price, req.org as any)}</strong><b>${p.name}</b><span>${duration(p.duration_s)} · ${speed(p.down_kbps)}</span>
      <span>${plural(p.devices, 'appareil')}${p.quota_mb ? ` · ${p.quota_mb.toLocaleString('fr-FR')} Mo` : ''}</span>${p.lock_device ? html`<span>Un seul téléphone</span>` : ''}${p.online ? badge('off', 'Aussi en ligne') : ''}</a>`)}</div>`
      : empty('Aucun forfait', 'Un forfait fixe le prix, la durée et la vitesse des tickets que vous vendez.', add)}
      ${gone.length ? html`<details><summary>Forfaits retirés (${gone.length})</summary><ul class="rows card">${gone.map((p) => html`<li><div><b>${p.name}</b><small>${money(p.price, req.org as any)} · ${duration(p.duration_s)}</small></div><form method="post" action="/app/forfaits/${p.id}/reactiver"><button class="btn quiet">Remettre en vente</button></form></li>`)}</ul></details>` : ''}`, list.length ? add : undefined)
  })

  app.get('/app/forfaits/nouveau', async (req, reply) => page(req, reply, 'Créer un forfait', form(req.org)))
  app.post('/app/forfaits/nouveau', async (req, reply) => {
    const v = read(req)
    await tx(async (db) => {
      const p = (await one(db, `insert into plans (org_id, name, price, duration_s, up_kbps, down_kbps, devices, quota_mb, online, lock_device)
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning *`, req.org.id, ...v))!
      await pushAll(db, req.org.id, planLine(p))
      await refreshPages(db, req.org)
      await log(db, req.org.id, req.user.email, `Forfait « ${p.name} » créé à ${money(p.price, req.org as any)}.`)
    })
    flash(reply, `Forfait « ${v[0]} » créé.`)
    return reply.redirect('/app/forfaits')
  })

  app.get('/app/forfaits/:id', async (req, reply) => {
    const p = await get(req)
    return page(req, reply, p.name, html`${form(req.org, p)}
      <form method="post" action="/app/forfaits/${p.id}/archiver" data-confirm="Retirer le forfait ${p.name} ? Les tickets déjà créés restent valables."><button class="btn danger">Retirer ce forfait</button></form>`,
    html`<a class="btn" href="/app/tickets/nouveau?plan=${p.id}">Créer des tickets</a>`)
  })
  app.post('/app/forfaits/:id', async (req, reply) => {
    const old = await get(req)
    const v = read(req)
    await tx(async (db) => {
      const p = (await one(db, `update plans set name = $2, price = $3, duration_s = $4, up_kbps = $5, down_kbps = $6, devices = $7, quota_mb = $8, online = $9, lock_device = $10
        where id = $1 returning *`, old.id, ...v))!
      if (planLine(p) !== planLine(old)) await pushAll(db, req.org.id, planLine(p))
      await refreshPages(db, req.org)
      await log(db, req.org.id, req.user.email, `Forfait « ${old.name} » modifié${p.price !== old.price ? ` : ${money(old.price, req.org as any)} devient ${money(p.price, req.org as any)}` : ''}.`)
    })
    flash(reply, 'Forfait modifié. La vitesse et le nombre d’appareils changent aussi pour les tickets déjà créés.')
    return reply.redirect('/app/forfaits')
  })
  app.post('/app/forfaits/:id/reactiver', async (req, reply) => {
    await tx(async (db) => {
      const p = found(await one(db, 'update plans set archived_at = null where id = $1 and org_id = $2 and archived_at is not null returning *', id((req.params as any).id), req.org.id))
      await pushAll(db, req.org.id, planLine(p))
      await refreshPages(db, req.org)
      await log(db, req.org.id, req.user.email, `Forfait « ${p.name} » remis en vente.`)
    })
    flash(reply, 'Le forfait est de nouveau en vente.')
    return reply.redirect('/app/forfaits')
  })
  app.post('/app/forfaits/:id/archiver', async (req, reply) => {
    const p = await get(req)
    await run(pool, 'update plans set archived_at = now() where id = $1', p.id)
    await refreshPages(pool, req.org)
    await log(pool, req.org.id, req.user.email, `Forfait « ${p.name} » retiré.`)
    flash(reply, `Forfait « ${p.name} » retiré.`)
    return reply.redirect('/app/forfaits')
  })
}
