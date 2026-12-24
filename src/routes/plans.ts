import type { FastifyInstance, FastifyRequest } from 'fastify'
import { log } from '../audit.ts'
import { requireOrg } from '../auth.ts'
import { many, one, pool, run, tx, type Row } from '../db.ts'
import { UserError } from '../errors.ts'
import { duration, money, plural, speed } from '../format.ts'
import { html, raw } from '../html.ts'
import { amount, body, found, id, integer, query, text } from '../input.ts'
import { badge, empty, field, flash, guideLink, options, page } from '../layout.ts'
import { planLine, pushAll } from '../ops.ts'

const UNITS: [number, string][] = [[60, 'minutes'], [3600, 'heures'], [86400, 'jours']]
const PRESETS: [string, string][] = [
  ['custom', 'Autre (manuel)'],
  ['standard', 'Standard (5 M / 2 M)'],
  ['fast', 'Rapide (10 M / 5 M)'],
  ['unlimited', 'Sans limite (100 M / 100 M)'],
]
const speedLabel = (p: Row) => {
  if (p.speed_preset === 'standard') return 'Standard'
  if (p.speed_preset === 'fast') return 'Rapide'
  if (p.speed_preset === 'unlimited') return 'Sans limite'
  return `Autre : ${speed(p.up_kbps)}/${speed(p.down_kbps)}`
}

const form = (org: Row, p?: Row) => {
  const unit = p ? (p.duration_s % 86400 === 0 ? 86400 : p.duration_s % 3600 === 0 ? 3600 : 60) : 3600
  return html`<form method="post" class="form card">
    ${field('Nom', html`<input name="name" value="${p?.name ?? ''}" required maxlength="40" placeholder="Journée">`)}
    ${field(`Prix (${org.currency})`, html`<input name="price" inputmode="decimal" value="${p ? p.price / 10 ** org.decimals : ''}" required>`, p ? 'Le nouveau prix vaut pour les prochains tickets. Ceux déjà créés gardent le leur.' : 'Mettez 0 pour un forfait gratuit.')}
    <fieldset class="pair"><legend>Durée</legend><input name="duration" aria-label="Nombre" inputmode="numeric" value="${p ? p.duration_s / unit : '24'}" required><select name="unit" aria-label="Unité">${options(UNITS, unit)}</select>
      <small>Elle démarre à la première connexion et court même si le client se déconnecte.</small></fieldset>
    ${field('Vitesse prédéfinie', html`<select name="speed_preset" data-speed-preset>${options(PRESETS, p?.speed_preset ?? 'custom')}</select>`, 'Pré-remplit les champs ci-dessous.')}
    <fieldset class="pair"><legend>Vitesse par ticket (Mbit/s)</legend>
      <label>Réception<input name="down" inputmode="decimal" value="${p ? p.down_kbps / 1000 : '5'}" required></label>
      <label>Envoi<input name="up" inputmode="decimal" value="${p ? p.up_kbps / 1000 : '2'}" required></label></fieldset>
    ${field('Appareils en même temps', html`<input name="devices" type="number" min="1" max="20" value="${p?.devices ?? 1}" required>`)}
    ${field('Volume maximum (Mo)', html`<input name="quota" inputmode="numeric" value="${p?.quota_mb ?? ''}">`, 'Laissez vide pour un volume illimité.')}
    <label class="check"><input type="checkbox" name="lock_mac" value="1" ${p?.lock_mac ? raw('checked') : ''}><span>Un seul téléphone (verrouiller l’adresse MAC à la première connexion)</span></label>
    <label class="check"><input type="checkbox" name="online" value="1" ${!p || p.online ? raw('checked') : ''}><span>Proposer aussi en vente en ligne</span></label>
    <button class="btn">Enregistrer</button></form>`
}

function read(req: FastifyRequest) {
  const b = body(req)
  const unit = Number(b.unit)
  if (!UNITS.some(([s]) => s === unit)) throw new UserError('Choisissez une unité de durée.')
  const seconds = integer(b, 'duration', 'Durée', 1, 100000) * unit
  if (seconds < 300 || seconds > 366 * 86400) throw new UserError('La durée va de 5 minutes à 366 jours.')
  const kbps = (name: string, label: string) => {
    const v = Math.round(Number(String(b[name] ?? '').replace(',', '.')) * 1000)
    if (!(v >= 64 && v <= 1_000_000)) throw new UserError(`« ${label} » doit être entre 0,064 et 1 000 Mbit/s.`)
    return v
  }
  const preset = PRESETS.some(([k]) => k === b.speed_preset) ? String(b.speed_preset) : 'custom'
  return [
    text(b, 'name', 'Nom', 40), amount(b, 'price', 'Prix', req.org.decimals), seconds, kbps('up', 'Envoi'), kbps('down', 'Réception'),
    integer(b, 'devices', 'Appareils en même temps', 1, 20), String(b.quota ?? '').trim() ? integer(b, 'quota', 'Volume maximum', 1, 10_000_000) : null, b.online === '1',
    b.lock_mac === '1', preset,
  ] as const
}

const get = async (req: FastifyRequest) => found(await one(pool, 'select * from plans where id = $1 and org_id = $2 and archived_at is null', id((req.params as any).id), req.org.id))

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/forfaits', async (req, reply) => {
    const search = (query(req).q ?? '').trim().toLowerCase().slice(0, 40)
    const list = await many(pool, `select * from plans where org_id = $1 and archived_at is null and ($2 = '' or lower(name) like '%' || $2 || '%') order by price, id`, req.org.id, search.replace(/[%_\\]/g, '\\$&'))
    const add = html`<a class="btn" href="/app/forfaits/nouveau">+ Créer un forfait</a>`
    return page(req, reply, 'Forfaits', html`
      ${guideLink('forfaits', 2)}
      ${list.length || search ? html`
        <form method="get" class="filters">
          <input name="q" type="search" value="${search}" placeholder="Nom du forfait" aria-label="Rechercher un forfait">
          <button class="btn quiet">Rechercher</button>
          ${search ? html`<a href="/app/forfaits">Effacer</a>` : ''}
        </form>
        <section class="card scroll"><table>
          <thead><tr><th>Forfait</th><th>Prix</th><th>Durée</th><th>Vitesse</th><th>Appareils</th><th>Téléphones</th><th></th></tr></thead>
          <tbody>${list.map((p) => html`<tr>
            <td><a href="/app/forfaits/${p.id}"><b>${p.name}</b></a>${p.online ? html` ${badge('off', 'En ligne')}` : ''}</td>
            <td><b>${p.price === 0 ? badge('ok', 'Gratuit') : money(p.price, req.org as any)}</b></td>
            <td>${duration(p.duration_s)}</td>
            <td>${speedLabel(p)}</td>
            <td>${plural(p.devices, 'appareil')}</td>
            <td>${p.lock_mac ? badge('wait', 'Un seul téléphone') : 'N’importe quel téléphone'}</td>
            <td class="acts">
              <a class="btn quiet small" href="/app/tickets?forfait=${p.id}">Codes</a>
              <a class="btn quiet small" href="/app/forfaits/${p.id}">Modifier</a>
              <form method="post" action="/app/forfaits/${p.id}/archiver" data-confirm="Désactiver le forfait ${p.name} ? Les tickets déjà créés restent valables."><button class="btn quiet small">Désactiver</button></form>
            </td>
          </tr>`)}</tbody>
        </table></section>`
      : empty('Aucun forfait', 'Un forfait fixe le prix, la durée et la vitesse des tickets que vous vendez.', add)}`, list.length || search ? add : undefined)
  })

  app.get('/app/forfaits/nouveau', async (req, reply) => page(req, reply, 'Créer un forfait', form(req.org)))
  app.post('/app/forfaits/nouveau', async (req, reply) => {
    const v = read(req)
    await tx(async (db) => {
      const p = (await one(db, `insert into plans (org_id, name, price, duration_s, up_kbps, down_kbps, devices, quota_mb, online, lock_mac, speed_preset)
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning *`, req.org.id, ...v))!
      await pushAll(db, req.org.id, planLine(p))
      await log(db, req.org.id, req.user.email, `Forfait « ${p.name} » créé à ${money(p.price, req.org as any)}.`, { subject: p.name })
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
      const p = (await one(db, `update plans set name = $2, price = $3, duration_s = $4, up_kbps = $5, down_kbps = $6, devices = $7, quota_mb = $8, online = $9, lock_mac = $10, speed_preset = $11
        where id = $1 returning *`, old.id, ...v))!
      if (planLine(p) !== planLine(old)) await pushAll(db, req.org.id, planLine(p))
      await log(db, req.org.id, req.user.email, `Forfait « ${old.name} » modifié${p.price !== old.price ? ` : ${money(old.price, req.org as any)} devient ${money(p.price, req.org as any)}` : ''}.`, { subject: old.name })
    })
    flash(reply, 'Forfait modifié. La vitesse et le nombre d’appareils changent aussi pour les tickets déjà créés.')
    return reply.redirect('/app/forfaits')
  })
  app.post('/app/forfaits/:id/archiver', async (req, reply) => {
    const p = await get(req)
    await run(pool, 'update plans set archived_at = now() where id = $1', p.id)
    await log(pool, req.org.id, req.user.email, `Forfait « ${p.name} » retiré.`, { subject: p.name })
    flash(reply, `Forfait « ${p.name} » retiré.`)
    return reply.redirect('/app/forfaits')
  })
}
