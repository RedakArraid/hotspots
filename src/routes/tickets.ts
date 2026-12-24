import type { FastifyInstance, FastifyRequest } from 'fastify'
import QRCode from 'qrcode'
import { may } from '../access.ts'
import { log } from '../audit.ts'
import { mustBeActive, requireOrg } from '../auth.ts'
import { many, one, pool, run, tx, type Row } from '../db.ts'
import { UserError } from '../errors.ts'
import { duration, FOREVER, money, plural, volume, when } from '../format.ts'
import { html, raw, type Raw } from '../html.ts'
import { body, found, id, ids, integer, query, text } from '../input.ts'
import { badge, empty, field, flash, guideLink, options, page, pager, shell } from '../layout.ts'
import { pushFor } from '../ops.ts'
import { ticketMessage, whatsapp } from '../share.ts'
import { createBatch, cut, MAX_BATCH, removeUnused, suspend } from '../tickets.ts'

export const STATUS: Record<string, [string, 'ok' | 'bad' | 'wait' | 'off']> = {
  new: ['Pas utilisé', 'off'], active: ['En cours', 'ok'], expired: ['Terminé', 'wait'], deleted: ['Supprimé', 'bad'],
}
export const PER_PAGE = 100
const ALL = 'Tous les routeurs'

/** Un ticket valable partout n'a de routeur qu'à sa première connexion. */
export const routerOf = (t: Row) => (t.everywhere && (t.status ?? 'new') === 'new' ? ALL : t.router)
export const statusBadge = (t: Row) => t.suspended && ['new', 'active'].includes(t.status) ? badge('bad', 'Suspendu') : badge(STATUS[t.status]![1], STATUS[t.status]![0])

const PRINT: Record<string, string> = { grille: 'Grille, 4 par ligne', compact: 'Compact, 6 par ligne', grand: 'Grand, 2 par ligne', liste: 'Liste à cocher', rouleau: 'Rouleau 58 mm (imprimante de caisse)' }

export const getBatch = async (req: FastifyRequest) => found(await one(pool, `select b.*, p.name plan, p.price plan_price, r.name router, r.timezone, r.login_host, v.name vendor,
    (select count(*) from tickets t where t.batch_id = b.id and t.status = 'new') left_n,
    (select count(*) from tickets t where t.batch_id = b.id and t.status in ('active','expired')) used_n,
    (select count(*) from tickets t where t.batch_id = b.id and t.suspended and t.status in ('new','active')) suspended_n
  from batches b join plans p on p.id = b.plan_id join routers r on r.id = b.router_id left join vendors v on v.id = b.vendor_id
  where b.id = $1 and b.org_id = $2 and ($3::bigint[] is null or b.router_id = any($3))`, id((req.params as any).id), req.org.id, req.scope))

const table = (list: Row[], org: Row, act: boolean) => html`<form method="post" action="/app/tickets/supprimer" data-select data-confirm="Supprimer les tickets cochés ? Leurs codes ne fonctionneront plus. C’est définitif.">
  <div class="scroll"><table><thead><tr><th>${act ? html`<input type="checkbox" data-all aria-label="Tout cocher">` : ''}</th><th>Code</th><th>État</th><th>Forfait</th><th>Lot</th><th>Vendeur</th><th>Routeur</th><th>Première connexion</th><th>Fin</th><th class="n">Prix</th></tr></thead><tbody>
  ${list.map((t) => html`<tr><td>${act && t.status === 'new' && !t.payment_id && !t.gift_of ? html`<input type="checkbox" name="ids" value="${t.id}" aria-label="Cocher ${t.code}">` : ''}</td>
    <td class="code"><a href="/app/tickets/${t.id}"><b>${t.code}</b></a> <button type="button" class="copy-mini" data-copy-text="${t.code}">Copier</button></td><td>${statusBadge(t)}${t.status === 'new' && !t.synced_at ? html` <small>en route vers le routeur</small>` : ''}</td>
    <td>${t.plan}</td><td>${t.batch_id ? html`<a href="/app/tickets/lots/${t.batch_id}">n° ${t.batch_id}</a>` : ''}</td><td>${t.gift_of ? 'Offert' : t.payment_id ? 'En ligne' : t.vendor}</td><td>${routerOf(t)}</td><td>${when(t.activated_at, t.timezone)}</td><td>${t.duration_s >= FOREVER ? 'Sans limite' : when(t.expires_at, t.timezone)}
      ${act && t.status === 'active' ? html`<button class="linkish bad" formaction="/app/tickets/${t.id}/couper" data-ask="Couper le ticket ${t.code} ? Le client perd le temps restant.">Couper</button>` : ''}</td><td class="n">${money(t.price, org as any)}</td></tr>`)}
  </tbody></table></div>
  <div class="selection" ${act ? '' : raw('hidden')}><button class="btn danger" disabled>Supprimer les tickets cochés</button></div></form>`

/** « 6c-3b-6b » ou « 6C3B6B001122 » : début d'une adresse MAC, ou rien. */
const macSearch = (s: string) => {
  const hex = s.replace(/[:.-]/g, '').toUpperCase()
  return /^[0-9A-F]{6,12}$/.test(hex) && (s.length >= 12 || /[:.-]/.test(s)) ? hex.replace(/..(?=.)/g, '$&:') : ''
}

type Who = Pick<FastifyRequest, 'org' | 'scope'>
/** Une ligne de plus que la page : elle dit s'il y a une suite. */
export const findBatches = (req: Who, pageNo: number) =>
  many(pool, `select b.*, p.name plan, r.name router, r.timezone, v.name vendor,
          (select count(*) from tickets t where t.batch_id = b.id and t.status = 'new') left_n
        from batches b join plans p on p.id = b.plan_id join routers r on r.id = b.router_id left join vendors v on v.id = b.vendor_id
        where b.org_id = $1 and ($3::bigint[] is null or b.router_id = any($3)) order by b.id desc limit 21 offset $2`, req.org.id, (pageNo - 1) * 20, req.scope)
export const findTickets = (req: Who, search: string, filters: { status: string; router: number; vendor: number; batch: number; plan?: number }, pageNo: number) =>
  many(pool, `select t.*, p.name plan, r.name router, r.timezone, v.name vendor from tickets t
          join plans p on p.id = t.plan_id join routers r on r.id = t.router_id left join vendors v on v.id = t.vendor_id
        where t.org_id = $1 and ($9::bigint[] is null or t.router_id = any($9)) and ($2 = '' or lower(t.code) like '%' || $2 || '%' or ($8 <> '' and t.mac like $8 || '%')) and (t.status = $3 or ($3 = '' and (t.status <> 'deleted' or $2 <> '')))
          and ($4 = 0 or t.router_id = $4) and ($5 = 0 or t.vendor_id = $5) and ($6 = 0 or t.batch_id = $6) and ($10 = 0 or t.plan_id = $10)
        order by t.id desc limit ${PER_PAGE + 1} offset $7`,
      req.org.id, search.replace(/[%_\\]/g, '\\$&'), filters.status, filters.router, filters.vendor, filters.batch, (pageNo - 1) * PER_PAGE, macSearch(search), req.scope, filters.plan ?? 0)

export const getTicket = async (req: FastifyRequest) => found(await one(pool, `select t.*, p.name plan, p.lock_device, r.name router, r.timezone, r.login_host, v.name vendor, b.name batch, c.id customer_id, c.name customer
  from tickets t join plans p on p.id = t.plan_id join routers r on r.id = t.router_id left join vendors v on v.id = t.vendor_id left join batches b on b.id = t.batch_id left join customers c on c.ticket_id = t.id and c.archived_at is null
  where t.id = $1 and t.org_id = $2 and ($3::bigint[] is null or t.router_id = any($3))`, id((req.params as any).id), req.org.id, req.scope))

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/tickets', async (req, reply) => {
    const q = query(req)
    const search = (q.q ?? '').trim().toLowerCase().slice(0, 40)
    const pageNo = Math.max(1, Number(q.page) || 1)
    const filters = { status: Object.hasOwn(STATUS, q.etat ?? '') ? q.etat! : '', router: Number(q.routeur) || 0, vendor: Number(q.vendeur) || 0, batch: Number(q.lot) || 0, plan: Number(q.forfait) || 0 }
    const filtered = !!(search || filters.status || filters.router || filters.vendor || filters.batch || filters.plan)
    const lots = q.vue === 'lots' && !filtered
    const [batches, list, routers, vendors, plans, stock, counts] = await Promise.all([
      lots ? findBatches(req, pageNo) : [],
      lots ? [] : findTickets(req, search, filters, pageNo),
      many(pool, 'select id, name from routers where org_id = $1 and deleted_at is null and ($2::bigint[] is null or id = any($2)) order by name', req.org.id, req.scope),
      many(pool, 'select id, name from vendors where org_id = $1 and archived_at is null order by name', req.org.id),
      // Stock à vendre : ni suspendu, ni déjà payé en ligne, ni offert.
      many(pool, `select p.id, p.name, p.price, p.archived_at, count(t.id) filter (where t.status = 'new') n, count(t.id) filter (where t.status = 'new' and t.vendor_id is not null) held, count(t.id) filter (where t.status = 'active') active_n,
          count(t.id) filter (where t.activated_at > now() - interval '7 days') week_n
        from plans p left join tickets t on t.plan_id = p.id and not t.suspended and t.payment_id is null and t.gift_of is null and ($2::bigint[] is null or t.router_id = any($2))
        where p.org_id = $1 group by p.id having p.archived_at is null or count(t.id) filter (where t.status = 'new') > 0 order by p.price, p.id`, req.org.id, req.scope),
      lots ? many(pool, `select p.name plan, case when t.everywhere then 'Tous les routeurs' else r.name end router, count(*) n, count(*) filter (where t.vendor_id is not null) held from tickets t join plans p on p.id = t.plan_id join routers r on r.id = t.router_id
        where t.org_id = $1 and t.status = 'new' and not t.suspended and t.payment_id is null and t.gift_of is null and ($2::bigint[] is null or t.router_id = any($2)) group by p.id, 2 order by p.price, p.id, 2`, req.org.id, req.scope) : [],
      many(pool, 'select status, count(*) n from tickets where org_id = $1 and ($2::bigint[] is null or router_id = any($2)) group by status', req.org.id, req.scope),
    ])
    const params = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][])
    const count = Object.fromEntries(counts.map((c) => [c.status, c.n]))
    const all = (count.new ?? 0) + (count.active ?? 0) + (count.expired ?? 0)
    const create = may(req.user, '/app/tickets/nouveau', true)
    const add = create ? html`<a class="btn" href="/app/tickets/nouveau">Créer des tickets</a>` : undefined
    if (!all && !filtered) return page(req, reply, 'Tickets', html`${guideLink('tickets')}${empty('Aucun ticket', 'Créez un lot, imprimez-le ou confiez-le à un vendeur.', add)}`)
    const to = (status: string) => { const p = new URLSearchParams(params); p.delete('page'); p.delete('vue'); if (status) p.set('etat', status); else p.delete('etat'); return `/app/tickets?${p}` }
    const pill = (status: string, label: string, n = 0) => html`<a class="pill" href="${to(status)}" ${!lots && filters.status === status ? raw('aria-current="true"') : ''}>${label} <span class="cnt">${n.toLocaleString('fr-FR')}</span></a>`
    // Bas : moins de cinq jours de vente au rythme de la semaine.
    const isLow = (p: Row) => p.week_n > 0 && p.n * 7 < p.week_n * 5
    return page(req, reply, 'Tickets', html`${guideLink('tickets')}
      <div class="stock-grid">${plans.map((p) => html`<a class="stock-card ${isLow(p) ? 'low' : ''}" href="/app/tickets?forfait=${p.id}&etat=new"><b>${p.name} · ${money(p.price, req.org as any)}</b><span><b>${p.n.toLocaleString('fr-FR')}</b> en stock${isLow(p) ? ', stock bas' : ''}</span><small>${p.held ? `dont ${p.held.toLocaleString('fr-FR')} chez vos vendeurs` : 'aucun chez vos vendeurs'} · ${p.active_n.toLocaleString('fr-FR')} en cours</small></a>`)}</div>
      <div class="pills" role="navigation" aria-label="État des tickets">${pill('', 'Tous', all)}${pill('new', 'Pas utilisés', count.new)}${pill('active', 'En cours', count.active)}${pill('expired', 'Terminés', count.expired)}
        <a class="pill" href="/app/tickets?vue=lots" ${lots ? raw('aria-current="true"') : ''}>Lots et stock</a></div>
      ${lots ? html`${stock.length ? html`<section class="card"><h2>Stock par routeur</h2><div class="scroll"><table><thead><tr><th>Forfait</th><th>Routeur</th><th class="n">Chez vos vendeurs</th><th class="n">Total</th></tr></thead><tbody>${stock.map((s) => html`<tr><td>${s.plan}</td><td>${s.router}</td><td class="n">${s.held}</td><td class="n"><b>${s.n}</b></td></tr>`)}</tbody></table></div></section>` : ''}<section class="card"><h2>Lots créés</h2>${batches.length ? html`<ul class="rows">${batches.slice(0, 20).map((b) => html`<li><div><a href="/app/tickets/lots/${b.id}"><b>${b.name || `${plural(b.qty, 'ticket')} ${b.plan}`}</b></a>
          <small>${[b.name && `${plural(b.qty, 'ticket')} ${b.plan}`, b.everywhere ? ALL : b.router, b.vendor ?? 'Sans vendeur', when(b.created_at, b.timezone)].filter(Boolean).join(' · ')}</small></div><span>${b.left_n ? plural(b.left_n, 'restant') : 'Épuisé'}</span></li>`)}</ul>` : html`<p class="muted">Aucun lot.</p>`}</section>${pager(params, pageNo, batches.length > 20)}`
      : html`<form class="filters" method="get"><input name="q" type="search" value="${search}" placeholder="Code ou adresse MAC" aria-label="Chercher un code ou une adresse MAC" class="code">
        <select name="forfait" aria-label="Forfait">${options([['', 'Tous les forfaits'], ...plans.map((p) => [p.id, p.name] as [number, string])], filters.plan || '')}</select>
        <select name="etat" aria-label="État">${options([['', 'Tous les états'], ...Object.entries(STATUS).map(([k, v]) => [k, v[0]] as [string, string])], filters.status)}</select>
        ${routers.length > 1 ? html`<select name="routeur" aria-label="Routeur">${options([['', 'Tous les routeurs'], ...routers.map((r) => [r.id, r.name] as [number, string])], filters.router || '')}</select>` : ''}
        ${vendors.length ? html`<select name="vendeur" aria-label="Vendeur">${options([['', 'Tous les vendeurs'], ...vendors.map((v) => [v.id, v.name] as [number, string])], filters.vendor || '')}</select>` : ''}
        ${filters.batch ? html`<input type="hidden" name="lot" value="${filters.batch}">` : ''}
        <button class="btn quiet">Filtrer</button>${filtered ? html`<a href="/app/tickets">Effacer les filtres</a>` : ''}</form>
      ${filters.batch ? html`<p class="muted">Tickets du <a href="/app/tickets/lots/${filters.batch}">lot n° ${filters.batch}</a>.</p>` : ''}
      ${list.length ? html`<section class="card">${table(list.slice(0, PER_PAGE), req.org, create)}</section>${pager(params, pageNo, list.length > PER_PAGE)}` : html`<p>Aucun ticket ne correspond.</p>`}`}`, add)
  })

  app.get('/app/tickets/nouveau', async (req, reply) => {
    const q = query(req)
    const [plans, routers, vendors] = await Promise.all([
      many(pool, 'select * from plans where org_id = $1 and archived_at is null order by price', req.org.id),
      many(pool, 'select id, name from routers where org_id = $1 and deleted_at is null and ($2::bigint[] is null or id = any($2)) order by name', req.org.id, req.scope),
      many(pool, 'select id, name from vendors where org_id = $1 and archived_at is null order by name', req.org.id),
    ])
    if (!plans.length) return page(req, reply, 'Créer des tickets', empty('Créez d’abord un forfait', 'Il fixe le prix, la durée et la vitesse des tickets.', html`<a class="btn" href="/app/forfaits/nouveau">Créer un forfait</a>`))
    if (!routers.length) return page(req, reply, 'Créer des tickets', empty('Ajoutez d’abord un routeur', 'Un ticket fonctionne sur le routeur pour lequel il est créé.', html`<a class="btn" href="/app/routeurs/nouveau">Ajouter un routeur</a>`))
    return page(req, reply, 'Créer des tickets', html`<form method="post" class="form card">
      ${field('Forfait', html`<select name="plan">${options(plans.map((p) => [p.id, `${p.name}, ${money(p.price, req.org as any)}, ${duration(p.duration_s)}`]), q.plan)}</select>`)}
      ${field('Routeur', html`<select name="router">${options([...routers.map((r) => [r.id, r.name] as [number, string]), ...(routers.length > 1 && !req.scope ? [['tous', 'Tous mes routeurs'] as [string, string]] : [])], q.routeur)}</select>`, routers.length > 1 && !req.scope ? 'Avec « Tous mes routeurs », le client garde son ticket d’un site à l’autre.' : 'Les codes ne fonctionnent que sur ce routeur.')}
      ${field('Nombre de tickets', html`<input name="qty" type="number" min="1" max="${MAX_BATCH}" value="50" required>`, `Jusqu’à ${MAX_BATCH.toLocaleString('fr-FR')} à la fois.`)}
      <div class="qty-presets" role="group" aria-label="Quantités rapides">${[10, 25, 50, 100, 250, 500].map((n) => html`<button type="button" class="pill" data-set-input="qty" data-set-value="${n}">${n}</button>`)}</div>
      ${field('Confier à', html`<select name="vendor">${options([['', 'Personne, je les vends moi-même'], ...vendors.map((v) => [v.id, v.name] as [number, string])], q.vendeur)}</select>`, 'Le vendeur doit l’argent d’un ticket à partir de sa première connexion.')}
      <details><summary>Nom du lot et forme des codes</summary><div class="form">
        ${field('Nom du lot', html`<input name="name" maxlength="60" placeholder="Fête de la musique">`, 'Facultatif : pour le retrouver.')}
        ${field('Longueur du code', html`<select name="length">${options([[6, '6 caractères'], [7, '7 caractères'], [8, '8 caractères'], [10, '10 caractères']], 7)}</select>`)}
        ${field('Caractères', html`<select name="digits">${options([['', 'Chiffres et lettres'], ['1', 'Chiffres seulement']])}</select>`, 'Avec des chiffres seulement, choisissez au moins 8 caractères : un code court se devine.')}
        ${field('Préfixe', html`<input name="prefix" maxlength="4" pattern="[A-Za-z0-9]{0,4}" class="code">`, 'Facultatif : 4 caractères au plus, ajoutés devant chaque code.')}</div></details>
      <button class="btn">Créer les tickets</button></form>`)
  })

  app.post('/app/tickets/nouveau', async (req, reply) => {
    mustBeActive(req.org)
    const b = body(req)
    if (req.scope && (b.router === 'tous' || !req.scope.includes(Number(b.router)))) throw new UserError('Choisissez un routeur auquel vous avez accès.')
    const batch = await tx(async (db) => {
      const plan = found(await one(db, 'select * from plans where id = $1 and org_id = $2 and archived_at is null', id(b.plan), req.org.id))
      const router = b.router === 'tous'
        ? found(await one(db, 'select * from routers where org_id = $1 and deleted_at is null order by id limit 1', req.org.id))
        : found(await one(db, 'select * from routers where id = $1 and org_id = $2 and deleted_at is null', id(b.router), req.org.id))
      const digits = b.digits === '1'
      const length = integer(b, 'length', 'Longueur du code', 6, 10)
      if (digits && length < 8) throw new UserError('Avec des chiffres seulement, choisissez au moins 8 caractères.')
      const vendor = b.vendor ? found(await one(db, 'select * from vendors where id = $1 and org_id = $2 and archived_at is null', id(b.vendor), req.org.id)) : null
      const made = await createBatch(db, plan, router, vendor?.id ?? null, integer(b, 'qty', 'Nombre de tickets', 1, MAX_BATCH),
        { length, digits, prefix: text(b, 'prefix', 'Préfixe', 4, false).toLowerCase() }, { name: text(b, 'name', 'Nom du lot', 60, false), everywhere: b.router === 'tous' })
      await log(db, req.org.id, req.user.email, `${plural(made.qty, 'ticket')} « ${plan.name} » créé${made.qty > 1 ? 's' : ''} pour ${made.everywhere ? 'tous les routeurs' : router.name}${vendor ? `, confié${made.qty > 1 ? 's' : ''} à ${vendor.name}` : ''}.`)
      return made
    })
    return reply.redirect(`/app/tickets/lots/${batch.id}`)
  })

  app.get('/app/tickets/lots/:id', async (req, reply) => {
    const b = await getBatch(req)
    const [waiting, vendors] = await Promise.all([
      one(pool, `select count(*) n from tickets where batch_id = $1 and status = 'new' and synced_at is null`, b.id),
      many(pool, 'select id, name from vendors where org_id = $1 and archived_at is null order by name', req.org.id),
    ])
    return page(req, reply, b.name || `${plural(b.qty, 'ticket')} ${b.plan}`, html`
      ${waiting!.n ? html`<p class="note wait">${plural(waiting!.n, 'ticket est', 'tickets sont')} encore en route vers ${b.everywhere ? 'vos routeurs' : b.router}. Attendez avant de les vendre.</p>` : ''}
      <section class="card"><dl class="facts"><div><dt>Forfait</dt><dd>${b.plan}</dd></div><div><dt>Routeur</dt><dd>${b.everywhere ? ALL : b.router}</dd></div><div><dt>Vendeur</dt><dd>${b.vendor ?? 'Aucun'}</dd></div><div><dt>Créé</dt><dd>${when(b.created_at, b.timezone)}</dd></div>
        <div><dt>Pas utilisés</dt><dd>${b.left_n}</dd></div><div><dt>Utilisés</dt><dd>${b.used_n}</dd></div></dl></section>
      ${b.left_n ? html`<section class="card"><h2>Imprimer</h2>${b.printed_at ? html`<p class="note wait">Déjà imprimé le ${when(b.printed_at, b.timezone)}. Une seconde impression crée des doublons.</p>` : ''}<form class="btns" action="/app/tickets/lots/${b.id}/imprimer">
          <select name="modele" aria-label="Présentation">${options(Object.entries(PRINT))}</select>
          <label class="check"><input type="checkbox" name="qr" value="1" ${b.login_host ? raw('checked') : raw('disabled')}><span>QR code de connexion</span></label>
          <label class="check"><input type="checkbox" name="infos" value="1"><span>Lieu et téléphone</span></label>
          <button class="btn">Ouvrir la page à imprimer</button></form></section>
        <section class="card"><h2>Confier les tickets restants</h2><form method="post" class="btns" action="/app/tickets/lots/${b.id}/confier">
          <select name="vendor" aria-label="Vendeur">${options([['', 'Personne'], ...vendors.map((v) => [v.id, v.name] as [number, string])], b.vendor_id ?? '')}</select><button class="btn quiet">Confier</button></form></section>` : ''}
      <div class="btns"><a class="btn quiet" href="/app/tickets?lot=${b.id}">Voir les codes</a>
      ${b.left_n || b.suspended_n ? html`<form method="post" action="/app/tickets/lots/${b.id}/suspendre" ${b.suspended_n ? '' : html`data-confirm="Suspendre ce lot ? Ses codes ne fonctionneront plus tant que vous ne le rétablissez pas."`}><input type="hidden" name="on" value="${b.suspended_n ? 0 : 1}"><button class="btn quiet">${b.suspended_n ? `Rétablir (${b.suspended_n})` : 'Suspendre ce lot'}</button></form>` : ''}
      ${b.left_n ? html`<form method="post" action="/app/tickets/lots/${b.id}/supprimer" data-confirm="Supprimer les ${b.left_n} tickets non utilisés de ce lot ? Leurs codes ne fonctionneront plus. C’est définitif."><button class="btn danger">Supprimer les ${b.left_n} non utilisés</button></form>` : ''}</div>`)
  })

  app.get('/app/tickets/lots/:id/imprimer', async (req, reply) => {
    const b = await getBatch(req)
    const list = await many(pool, `select code, price, duration_s from tickets where batch_id = $1 and status = 'new' order by id`, b.id)
    const q = query(req)
    const model = Object.hasOwn(PRINT, q.modele ?? '') ? q.modele! : 'grille'
    const qr = q.qr && b.login_host && model !== 'liste'
    const infos = q.infos ? [b.everywhere ? '' : b.router, req.org.phone && `+${req.org.phone}`].filter(Boolean).join(' · ') : ''
    const card = async (t: Row): Promise<Raw> => html`<div class="stub"><small>${req.org.name}</small><strong>${t.code}</strong><span>${duration(t.duration_s)} · ${money(t.price, req.org as any)}</span>
      ${qr ? raw(await QRCode.toString(`http://${b.login_host}/login?wz=${encodeURIComponent(t.code)}`, { type: 'svg', margin: 0, errorCorrectionLevel: 'L' })) : ''}${infos ? html`<small>${infos}</small>` : ''}</div>`
    const content = model === 'liste'
      ? html`<div class="sheet-list"><p><b>${req.org.name}</b> · ${b.name || b.plan} · ${b.vendor ?? ''} ${infos}</p><table><thead><tr><th>N°</th><th>Code</th><th>Durée</th><th class="n">Prix</th><th>Vendu le</th><th>Client</th></tr></thead><tbody>${list.map((t, i) => html`<tr><td>${i + 1}</td><td class="code"><b>${t.code}</b></td><td>${duration(t.duration_s)}</td><td class="n">${money(t.price, req.org as any)}</td><td class="fill"></td><td class="fill"></td></tr>`)}</tbody></table></div>`
      : html`<div class="sheet ${model} ${qr ? 'qr' : ''}">${await Promise.all(list.map(card))}</div>`
    await run(pool, 'update batches set printed_at = now() where id = $1', b.id)
    return reply.type('text/html').header('cache-control', 'no-store').send(shell(`Lot ${b.id}`, html`<div class="toolbar"><a href="/app/tickets/lots/${b.id}">Retour au lot</a><button class="btn" data-print>Imprimer</button>
      <span>${plural(list.length, 'ticket')}. ${qr ? 'Le QR code marche une fois le téléphone connecté au Wi-Fi.' : ''}</span></div>${content}`, `print ${model === 'rouleau' ? 'roll' : ''}`))
  })

  app.post('/app/tickets/lots/:id/confier', async (req, reply) => {
    const b = await getBatch(req)
    const chosen = body(req).vendor
    const v = chosen ? found(await one(pool, 'select * from vendors where id = $1 and org_id = $2 and archived_at is null', id(chosen), req.org.id)) : null
    await tx(async (db) => {
      await run(db, 'update batches set vendor_id = $2 where id = $1', b.id, v?.id ?? null)
      const n = await run(db, `update tickets set vendor_id = $2 where batch_id = $1 and status = 'new'`, b.id, v?.id ?? null)
      await log(db, req.org.id, req.user.email, v ? `${plural(n, 'ticket confié', 'tickets confiés')} à ${v.name}.` : `${plural(n, 'ticket repris', 'tickets repris')}${b.vendor ? ` à ${b.vendor}` : ''}.`)
    })
    flash(reply, v ? `Les tickets restants sont confiés à ${v.name}.` : 'Les tickets restants ne sont confiés à personne.')
    return reply.redirect(`/app/tickets/lots/${b.id}`)
  })

  const remove = async (req: FastifyRequest, list: number[]) => tx(async (db) => {
    const n = await removeUnused(db, req.org.id, list)
    if (n) await log(db, req.org.id, req.user.email, `${plural(n, 'ticket non utilisé supprimé', 'tickets non utilisés supprimés')}.`)
    return n
  })
  app.post('/app/tickets/lots/:id/supprimer', async (req, reply) => {
    const b = await getBatch(req)
    const n = await remove(req, (await many(pool, `select id from tickets where batch_id = $1 and status = 'new'`, b.id)).map((t) => t.id))
    flash(reply, `${plural(n, 'ticket supprimé', 'tickets supprimés')}.`)
    return reply.redirect(`/app/tickets/lots/${b.id}`)
  })
  app.post('/app/tickets/supprimer', async (req, reply) => {
    const list = (await many(pool, 'select id from tickets where org_id = $1 and id = any($2::bigint[]) and ($3::bigint[] is null or router_id = any($3))', req.org.id, ids(body(req).ids), req.scope)).map((t) => t.id)
    if (!list.length) throw new UserError('Cochez au moins un ticket.')
    flash(reply, `${plural(await remove(req, list), 'ticket supprimé', 'tickets supprimés')}.`)
    return reply.redirect('/app/tickets')
  })
  app.post('/app/tickets/lots/:id/suspendre', async (req, reply) => {
    const b = await getBatch(req)
    const on = body(req).on === '1'
    const n = await tx(async (db) => {
      const list = await many(db, `select id from tickets where batch_id = $1 and status in ('new','active')`, b.id)
      const done = await suspend(db, req.org.id, list.map((t) => t.id), on)
      await log(db, req.org.id, req.user.email, `${plural(done, 'ticket')} du lot « ${b.name || b.plan} » ${on ? 'suspendu' : 'rétabli'}${done > 1 ? 's' : ''}.`)
      return done
    })
    flash(reply, `${plural(n, 'ticket')} ${on ? 'suspendu' : 'rétabli'}${n > 1 ? 's' : ''}. Vos routeurs l’appliquent dans la minute.`)
    return reply.redirect(`/app/tickets/lots/${b.id}`)
  })

  app.get('/app/tickets/:id', async (req, reply) => {
    const t = await getTicket(req)
    const live = t.status === 'active' ? await one(pool, `select r.name from routers r, jsonb_array_elements(r.active_list) a where r.org_id = $1 and a->>'code' = $2 limit 1`, req.org.id, t.code) : undefined
    const usable = ['new', 'active'].includes(t.status)
    const act = (path: string, label: string, confirm = '', extra: Raw | string = '', cls = 'quiet') => html`<form method="post" action="/app/tickets/${t.id}/${path}" ${confirm ? html`data-confirm="${confirm}"` : ''}>${extra}<button class="btn ${cls}">${label}</button></form>`
    return page(req, reply, `Ticket ${t.code}`, html`
      <section class="card"><dl class="facts"><div><dt>État</dt><dd>${statusBadge(t)}${live ? html` <small>connecté sur ${live.name}</small>` : ''}</dd></div><div><dt>Forfait</dt><dd>${t.plan}, ${duration(t.duration_s)}</dd></div><div><dt>Prix</dt><dd>${money(t.price, req.org as any)}</dd></div>
        <div><dt>Routeur</dt><dd>${routerOf(t)}</dd></div><div><dt>Vendu par</dt><dd>${t.gift_of ? 'Offert (fidélité)' : t.payment_id ? 'En ligne' : t.vendor ?? 'Vente directe'}</dd></div>${t.batch_id ? html`<div><dt>Lot</dt><dd><a href="/app/tickets/lots/${t.batch_id}">${t.batch || `n° ${t.batch_id}`}</a></dd></div>` : ''}
        <div><dt>Créé</dt><dd>${when(t.created_at, t.timezone)}</dd></div>${t.handed_at ? html`<div><dt>Remis au client</dt><dd>${when(t.handed_at, t.timezone)}</dd></div>` : ''}
        <div><dt>Première connexion</dt><dd>${when(t.activated_at, t.timezone) || 'Pas encore'}</dd></div>${t.expires_at ? html`<div><dt>Fin</dt><dd>${t.duration_s >= FOREVER ? 'Sans limite' : when(t.expires_at, t.timezone)}</dd></div>` : ''}${t.mac ? html`<div><dt>Appareil</dt><dd class="code">${t.mac}</dd></div>` : ''}${t.bytes_done + t.bytes_last ? html`<div><dt>Volume</dt><dd>${volume(t.bytes_done + t.bytes_last)}</dd></div>` : ''}${t.customer_id ? html`<div><dt>Client</dt><dd><a href="/app/clients/${t.customer_id}">${t.customer}</a></dd></div>` : ''}</dl></section>
      ${usable && !t.synced_at ? html`<p class="note wait">Ce ticket est encore en route vers le routeur.</p>` : ''}
      ${usable ? html`<section class="card"><h2>Actions</h2><div class="btns">
        <a class="btn" target="_blank" rel="noopener" href="${whatsapp(ticketMessage(req.org, t, t.login_host))}">Envoyer par WhatsApp</a>
        ${t.lock_device && t.status === 'active' ? act('liberer', 'Libérer l’appareil', 'Le ticket servira au prochain téléphone qui l’utilise. Continuer ?') : ''}
        ${act('suspendre', t.suspended ? 'Rétablir' : 'Suspendre', '', html`<input type="hidden" name="on" value="${t.suspended ? 0 : 1}">`)}
        ${t.status === 'active' ? act('couper', 'Couper définitivement', `Couper le ticket ${t.code} ? Le client perd le temps restant.`, '', 'danger') : ''}</div>
        <p class="muted">« Suspendre » bloque le ticket sans le supprimer.${t.status === 'active' ? ' Son temps continue de courir.' : ''}${t.lock_device ? ' Ce ticket est réservé au premier téléphone qui l’utilise.' : ''}</p></section>` : ''}`)
  })
  app.post('/app/tickets/:id/suspendre', async (req, reply) => {
    const t = await getTicket(req)
    const on = body(req).on === '1'
    await tx(async (db) => {
      if (await suspend(db, req.org.id, [t.id], on)) await log(db, req.org.id, req.user.email, `Ticket ${t.code} ${on ? 'suspendu' : 'rétabli'}.`)
    })
    flash(reply, `Ticket ${on ? 'suspendu' : 'rétabli'}. Le routeur l’applique dans la minute.`)
    return reply.redirect(`/app/tickets/${t.id}`)
  })
  app.post('/app/tickets/:id/liberer', async (req, reply) => {
    const t = await getTicket(req)
    await tx(async (db) => {
      await run(db, 'update tickets set mac = null where id = $1', t.id)
      await pushFor(db, [t.id], 'F')
      await log(db, req.org.id, req.user.email, `Appareil du ticket ${t.code} libéré.`)
    })
    flash(reply, 'Appareil libéré. Le client peut se connecter avec un autre téléphone dans la minute.')
    return reply.redirect(`/app/tickets/${t.id}`)
  })
  app.post('/app/tickets/:id/couper', async (req, reply) => {
    const { id: ticketId } = await getTicket(req)
    const t = await tx(async (db) => {
      const cutOne = await cut(db, req.org.id, ticketId)
      await log(db, req.org.id, req.user.email, `Ticket ${cutOne.code} coupé avant sa fin.`)
      return cutOne
    })
    flash(reply, `Le ticket ${t.code} sera coupé dans la minute.`)
    return reply.redirect(`/app/tickets/${t.id}`)
  })
}
