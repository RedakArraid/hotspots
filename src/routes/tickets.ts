import type { FastifyInstance, FastifyRequest } from 'fastify'
import QRCode from 'qrcode'
import { log } from '../audit.ts'
import { mustBeActive, requireOrg } from '../auth.ts'
import { many, one, pool, run, tx, type Row } from '../db.ts'
import { UserError } from '../errors.ts'
import { duration, money, plural, when } from '../format.ts'
import { html, raw } from '../html.ts'
import { body, found, id, ids, integer, query } from '../input.ts'
import { badge, empty, field, flash, guideLink, options, page, pager, shell } from '../layout.ts'
import { createBatch, cut, MAX_BATCH, removeUnused } from '../tickets.ts'

const STATUS: Record<string, [string, 'ok' | 'bad' | 'wait' | 'off']> = {
  new: ['Pas utilisé', 'off'], active: ['En cours', 'ok'], expired: ['Terminé', 'wait'], deleted: ['Supprimé', 'bad'],
}
const PER_PAGE = 100

const getBatch = async (req: FastifyRequest) => found(await one(pool, `select b.*, p.name plan, p.price plan_price, r.name router, r.timezone, r.login_host, v.name vendor,
    (select count(*)::int from tickets t where t.batch_id = b.id and t.status = 'new') left_n,
    (select count(*)::int from tickets t where t.batch_id = b.id and t.status in ('active','expired')) used_n
  from batches b join plans p on p.id = b.plan_id join routers r on r.id = b.router_id left join vendors v on v.id = b.vendor_id
  where b.id = $1 and b.org_id = $2`, id((req.params as any).id), req.org.id))

const table = (list: Row[], org: Row) => html`<form method="post" action="/app/tickets/supprimer" data-select data-confirm="Supprimer les tickets cochés ? Leurs codes ne fonctionneront plus. C’est définitif.">
  <div class="scroll"><table><thead><tr><th><input type="checkbox" data-all aria-label="Tout cocher"></th><th>Code</th><th>État</th><th>Forfait</th><th>Lot</th><th>Vendeur</th><th>Routeur</th><th>Première connexion</th><th>Fin</th><th class="n">Prix</th></tr></thead><tbody>
  ${list.map((t) => html`<tr><td>${t.status === 'new' && !t.payment_id ? html`<input type="checkbox" name="ids" value="${t.id}" aria-label="Cocher ${t.code}">` : ''}</td>
    <td class="code"><b>${t.code}</b> <button type="button" class="copy-mini" data-copy-text="${t.code}">Copier</button></td>
    <td>${badge(STATUS[t.status]![1], STATUS[t.status]![0])}${t.status === 'new' && !t.synced_at ? html` <small>en route vers le routeur</small>` : ''}</td>
    <td>${t.plan}</td>
    <td>${t.batch_id ? html`<a href="/app/tickets/lots/${t.batch_id}">#${t.batch_id}</a>` : '—'}</td>
    <td>${t.payment_id ? 'En ligne' : t.vendor ?? '—'}</td>
    <td>${t.router}</td>
    <td>${when(t.activated_at, t.timezone)}</td>
    <td>${when(t.expires_at, t.timezone)}
      ${t.status === 'active' ? html` <button class="linkish bad" formaction="/app/tickets/${t.id}/couper" data-ask="Couper le ticket ${t.code} ? Le client perd le temps restant.">Couper</button>` : ''}</td>
    <td class="n">${t.price === 0 ? 'Gratuit' : money(t.price, org as any)}</td></tr>`)}
  </tbody></table></div>
  <div class="selection"><button class="btn danger" disabled>Supprimer les tickets cochés</button></div></form>`

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/tickets', async (req, reply) => {
    const q = query(req)
    const search = (q.q ?? '').trim().toLowerCase().slice(0, 40)
    const check = (q.check ?? '').trim().slice(0, 64)
    const pageNo = Math.max(1, Number(q.page) || 1)
    const vue = q.vue === 'lots' ? 'lots' : 'tickets'
    const filters = {
      status: Object.hasOwn(STATUS, q.etat ?? '') ? q.etat! : '',
      router: Number(q.routeur) || 0,
      vendor: Number(q.vendeur) || 0,
      batch: Number(q.lot) || 0,
      plan: Number(q.forfait) || 0,
    }
    const filtered = !!(search || filters.status || filters.router || filters.vendor || filters.batch || filters.plan)

    const [stockByPlan, counts, batches, list, routers, vendors, plans, diagTicket, diagAccount, diagBlocked] = await Promise.all([
      many(pool, `select p.id, p.name, p.price,
          count(t.id) filter (where t.status = 'new')::int as new_n,
          count(t.id) filter (where t.status = 'active')::int as active_n
        from plans p left join tickets t on t.plan_id = p.id and t.org_id = p.org_id
        where p.org_id = $1 and p.archived_at is null
        group by p.id order by p.price, p.id`, req.org.id),
      one(pool, `select
          count(*) filter (where status = 'new')::int as new_n,
          count(*) filter (where status = 'active')::int as active_n,
          count(*) filter (where status = 'expired')::int as expired_n,
          count(*) filter (where status <> 'deleted')::int as all_n
        from tickets where org_id = $1`, req.org.id),
      vue === 'lots' || (!filtered && vue !== 'tickets')
        ? many(pool, `select b.*, p.name plan, r.name router, r.timezone, v.name vendor,
            (select count(*)::int from tickets t where t.batch_id = b.id and t.status = 'new') left_n
          from batches b join plans p on p.id = b.plan_id join routers r on r.id = b.router_id left join vendors v on v.id = b.vendor_id
          where b.org_id = $1 order by b.id desc limit 21 offset $2`, req.org.id, (pageNo - 1) * 20)
        : [],
      vue === 'tickets'
        ? many(pool, `select t.*, p.name plan, r.name router, r.timezone, v.name vendor from tickets t
            join plans p on p.id = t.plan_id join routers r on r.id = t.router_id left join vendors v on v.id = t.vendor_id
          where t.org_id = $1 and ($2 = '' or t.code like '%' || $2 || '%') and (t.status = $3 or ($3 = '' and (t.status <> 'deleted' or $2 <> '')))
            and ($4 = 0 or t.router_id = $4) and ($5 = 0 or t.vendor_id = $5) and ($6 = 0 or t.batch_id = $6) and ($7 = 0 or t.plan_id = $7)
          order by t.id desc limit ${PER_PAGE + 1} offset $8`,
        req.org.id, search.replace(/[%_\\]/g, '\\$&'), filters.status, filters.router, filters.vendor, filters.batch, filters.plan, (pageNo - 1) * PER_PAGE)
        : [],
      many(pool, 'select id, name, active_list from routers where org_id = $1 and deleted_at is null order by name', req.org.id),
      many(pool, 'select id, name from vendors where org_id = $1 and archived_at is null order by name', req.org.id),
      many(pool, 'select id, name from plans where org_id = $1 and archived_at is null order by price, name', req.org.id),
      check ? one(pool, `select t.*, p.name plan, r.name router, r.timezone, v.name vendor from tickets t join plans p on p.id = t.plan_id join routers r on r.id = t.router_id left join vendors v on v.id = t.vendor_id where t.org_id = $1 and (lower(t.code) = lower($2) or upper(coalesce(t.mac,'')) = upper($2)) order by t.id desc limit 1`, req.org.id, check) : undefined,
      check ? one(pool, `select a.*, p.name plan, r.name router from client_accounts a join plans p on p.id = a.plan_id left join routers r on r.id = a.router_id where a.org_id = $1 and (lower(a.username) = lower($2) or upper(coalesce(a.mac,'')) = upper($2)) limit 1`, req.org.id, check) : undefined,
      check ? one(pool, `select * from blocked_devices where org_id = $1 and upper(mac) = upper($2) limit 1`, req.org.id, check.replaceAll('-', ':')) : undefined,
    ])

    const activeMatch: Row[] = check ? routers.flatMap((r) => ((Array.isArray(r.active_list) ? r.active_list : []) as Row[]).filter((a) => String(a.code ?? '').toLowerCase() === check.toLowerCase() || String(a.mac ?? '').toUpperCase() === check.replaceAll('-', ':').toUpperCase()).map((a) => ({ ...a, router: r.name }))) : []

    const params = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][])
    const pillHref = (etat: string) => {
      const p = new URLSearchParams(params)
      p.delete('page')
      p.delete('vue')
      if (etat) p.set('etat', etat); else p.delete('etat')
      return `/app/tickets${p.toString() ? `?${p}` : ''}`
    }

    const headerActions = html`<div class="btns">
      <a class="btn" href="/app/tickets/nouveau">+ Créer des tickets</a>
      <a class="btn quiet" href="${vue === 'lots' ? '/app/tickets' : '/app/tickets?vue=lots'}">${vue === 'lots' ? 'Voir tous les codes' : 'Lots de tickets'}</a>
    </div>`

    const c = counts!
    const none = c.all_n === 0 && !check

    return page(req, reply, 'Tickets', html`
      ${guideLink('tickets', 4)}
      ${none ? empty('Aucun ticket', 'Créez un lot, imprimez-le ou confiez-le à un vendeur.', html`<a class="btn" href="/app/tickets/nouveau">Créer des tickets</a>`) : html`
      <section class="card">
        <form method="get" class="filters" style="margin-bottom:0">
          <input name="check" type="search" value="${check}" placeholder="Vérifier un code, un compte client ou une adresse MAC" aria-label="Diagnostic" style="flex:1;min-width:240px">
          <button class="btn quiet">Vérifier</button>
          ${check ? html`<a href="/app/tickets">Effacer</a>` : ''}
        </form>
        ${check ? html`<div style="margin-top:14px">
          ${diagBlocked ? html`<p class="note bad">Appareil bloqué : <b class="code">${diagBlocked.mac}</b>${diagBlocked.note ? ` · ${diagBlocked.note}` : ''}</p>` : ''}
          ${diagTicket ? html`<p class="note ${diagTicket.status === 'active' ? 'ok' : diagTicket.status === 'new' ? 'off' : 'wait'}">
            Ticket <b class="code">${diagTicket.code}</b> : ${STATUS[diagTicket.status]![0]} · ${diagTicket.plan} · ${diagTicket.router}
            ${diagTicket.mac ? html` · MAC <span class="code">${diagTicket.mac}</span>` : ''}
            ${diagTicket.expires_at ? ` · fin ${when(diagTicket.expires_at, diagTicket.timezone)}` : ''}
            ${diagTicket.synced_at ? '' : ' · encore en route vers le routeur'}
          </p>` : ''}
          ${diagAccount ? html`<p class="note ok">Compte client <b class="code">${diagAccount.username}</b> : ${diagAccount.status} · ${diagAccount.plan} · ${diagAccount.router ?? 'Tous les routeurs'} <a href="/app/comptes-clients/${diagAccount.id}">Ouvrir</a></p>` : ''}
          ${activeMatch.length ? html`<p class="note ok">Connecté actuellement sur ${activeMatch.map((a) => `${a.router} (${a.ip} / ${a.mac})`).join(', ')}.</p>` : ''}
          ${!diagTicket && !diagAccount && !diagBlocked && !activeMatch.length ? html`<p class="note wait">Aucun ticket, compte client ou appareil bloqué trouvé pour « ${check} ».</p>` : ''}
        </div>` : ''}
      </section>

      ${stockByPlan.length ? html`<section>
        <h2>Stock par forfait</h2>
        <div class="stock-grid">${stockByPlan.map((s) => html`<a class="stock-card${s.new_n <= 5 ? ' low' : ''}" href="/app/tickets?forfait=${s.id}&etat=new">
          <b>${s.name} · ${s.price === 0 ? 'Gratuit' : money(s.price, req.org as any)}</b>
          <small>${s.active_n} connecté${s.active_n > 1 ? 's' : ''}</small>
          <span><b>${s.new_n.toLocaleString('fr-FR')}</b> en stock${s.new_n <= 5 ? ' · bas' : ''}</span>
        </a>`)}</div>
      </section>` : ''}

      <div class="pills" role="navigation" aria-label="Filtrer par état">
        <a class="pill" href="${pillHref('new')}" aria-current="${vue === 'tickets' && filters.status === 'new' ? 'true' : 'false'}">En stock <span class="cnt">${c.new_n.toLocaleString('fr-FR')}</span></a>
        <a class="pill" href="${pillHref('active')}" aria-current="${vue === 'tickets' && filters.status === 'active' ? 'true' : 'false'}">Connectés <span class="cnt">${c.active_n.toLocaleString('fr-FR')}</span></a>
        <a class="pill" href="${pillHref('expired')}" aria-current="${vue === 'tickets' && filters.status === 'expired' ? 'true' : 'false'}">Expirés <span class="cnt">${c.expired_n.toLocaleString('fr-FR')}</span></a>
        <a class="pill" href="${pillHref('')}" aria-current="${vue === 'tickets' && filters.status === '' ? 'true' : 'false'}">Tous <span class="cnt">${c.all_n.toLocaleString('fr-FR')}</span></a>
      </div>

      ${vue === 'lots'
        ? html`<section class="card"><h2>Lots créés</h2>${batches.length ? html`<ul class="rows">${batches.slice(0, 20).map((b) => html`<li><div><a href="/app/tickets/lots/${b.id}"><b>Lot #${b.id} · ${plural(b.qty, 'ticket')} ${b.plan}</b></a>
            <small>${[b.router, b.vendor ?? 'Sans vendeur', when(b.created_at, b.timezone)].join(' · ')}</small></div><span>${b.left_n ? plural(b.left_n, 'restant') : 'Épuisé'}</span></li>`)}</ul>` : html`<p class="muted">Aucun lot créé.</p>`}</section>${pager(params, pageNo, batches.length > 20)}`
        : html`<form class="filters" method="get">
            <input name="q" type="search" value="${search}" placeholder="Chercher un code" aria-label="Chercher un code" class="code">
            <input name="lot" type="number" min="1" value="${filters.batch || ''}" placeholder="N° de lot" aria-label="Numéro de lot" style="width:110px">
            <select name="forfait" aria-label="Forfait">${options([['', 'Tous les forfaits'], ...plans.map((p) => [p.id, p.name] as [number, string])], filters.plan || '')}</select>
            <select name="etat" aria-label="État">${options([['', 'Tous les états'], ...Object.entries(STATUS).map(([k, v]) => [k, v[0]] as [string, string])], filters.status)}</select>
            <select name="routeur" aria-label="Routeur">${options([['', 'Tous les routeurs'], ...routers.map((r) => [r.id, r.name] as [number, string])], filters.router || '')}</select>
            <select name="vendeur" aria-label="Vendeur">${options([['', 'Tous les vendeurs'], ...vendors.map((v) => [v.id, v.name] as [number, string])], filters.vendor || '')}</select>
            <button class="btn quiet">Rechercher</button>${filtered ? html`<a href="/app/tickets">Effacer</a>` : ''}
          </form>
          ${list.length ? html`<section class="card">${table(list.slice(0, PER_PAGE), req.org)}</section>${pager(params, pageNo, list.length > PER_PAGE)}` : html`<p class="muted">Aucun ticket ne correspond.</p>`}`}`}`, none ? undefined : headerActions)
  })

  app.get('/app/tickets/nouveau', async (req, reply) => {
    const q = query(req)
    const [plans, routers, vendors] = await Promise.all([
      many(pool, 'select * from plans where org_id = $1 and archived_at is null order by price', req.org.id),
      many(pool, 'select id, name from routers where org_id = $1 and deleted_at is null order by name', req.org.id),
      many(pool, 'select id, name from vendors where org_id = $1 and archived_at is null order by name', req.org.id),
    ])
    if (!plans.length) return page(req, reply, 'Créer des tickets', empty('Créez d’abord un forfait', 'Il fixe le prix, la durée et la vitesse des tickets.', html`<a class="btn" href="/app/forfaits/nouveau">Créer un forfait</a>`))
    if (!routers.length) return page(req, reply, 'Créer des tickets', empty('Ajoutez d’abord un routeur', 'Un ticket fonctionne sur le routeur pour lequel il est créé.', html`<a class="btn" href="/app/routeurs/nouveau">Ajouter un routeur</a>`))
    return page(req, reply, 'Créer des tickets', html`<form method="post" class="form card">
      ${field('Forfait', html`<select name="plan">${options(plans.map((p) => [p.id, `${p.name}, ${p.price === 0 ? 'Gratuit' : money(p.price, req.org as any)}, ${duration(p.duration_s)}`]), q.plan)}</select>`)}
      ${field('Routeur', html`<select name="router">${options(routers.map((r) => [r.id, r.name]), q.routeur)}</select>`, 'Les codes ne fonctionnent que sur ce routeur.')}
      ${field('Nombre de tickets', html`<input name="qty" type="number" min="1" max="${MAX_BATCH}" value="50" required>`, `Jusqu’à ${MAX_BATCH.toLocaleString('fr-FR')} à la fois.`)}
      <div class="qty-presets" role="group" aria-label="Quantités rapides">${[10, 25, 50, 100, 250, 500].map((n) =>
        html`<button type="button" class="pill" data-set-input="qty" data-set-value="${n}">${n}</button>`)}</div>
      ${field('Confier à', html`<select name="vendor">${options([['', 'Personne, je les vends moi-même'], ...vendors.map((v) => [v.id, v.name] as [number, string])], q.vendeur)}</select>`, 'Le vendeur doit l’argent d’un ticket à partir de sa première connexion.')}
      ${field('Longueur du code', html`<select name="length">${options([[6, '6 caractères'], [7, '7 caractères'], [8, '8 caractères'], [10, '10 caractères']], 7)}</select>`)}
      <button class="btn">Créer les tickets</button></form>`)
  })

  app.post('/app/tickets/nouveau', async (req, reply) => {
    mustBeActive(req.org)
    const b = body(req)
    const batch = await tx(async (db) => {
      const plan = found(await one(db, 'select * from plans where id = $1 and org_id = $2 and archived_at is null', id(b.plan), req.org.id))
      const router = found(await one(db, 'select * from routers where id = $1 and org_id = $2 and deleted_at is null', id(b.router), req.org.id))
      const vendor = b.vendor ? found(await one(db, 'select * from vendors where id = $1 and org_id = $2 and archived_at is null', id(b.vendor), req.org.id)) : null
      const made = await createBatch(db, plan, router, vendor?.id ?? null, integer(b, 'qty', 'Nombre de tickets', 1, MAX_BATCH), integer(b, 'length', 'Longueur du code', 6, 10))
      await log(db, req.org.id, req.user.email, `${plural(made.qty, 'ticket')} « ${plan.name} » créé${made.qty > 1 ? 's' : ''} pour ${router.name}${vendor ? `, confié${made.qty > 1 ? 's' : ''} à ${vendor.name}` : ''}.`, { subject: `Lot #${made.id}` })
      return made
    })
    return reply.redirect(`/app/tickets/lots/${batch.id}`)
  })

  app.get('/app/tickets/lots/:id', async (req, reply) => {
    const b = await getBatch(req)
    const [waiting, vendors] = await Promise.all([
      one(pool, `select count(*)::int n from tickets where batch_id = $1 and status = 'new' and synced_at is null`, b.id),
      many(pool, 'select id, name from vendors where org_id = $1 and archived_at is null order by name', req.org.id),
    ])
    return page(req, reply, `${plural(b.qty, 'ticket')} ${b.plan}`, html`
      ${waiting!.n ? html`<p class="note wait">${plural(waiting!.n, 'ticket est', 'tickets sont')} encore en route vers ${b.router}. Attendez avant de les vendre.</p>` : ''}
      <section class="card"><dl class="facts"><div><dt>Lot</dt><dd>#${b.id}</dd></div><div><dt>Routeur</dt><dd>${b.router}</dd></div><div><dt>Vendeur</dt><dd>${b.vendor ?? 'Aucun'}</dd></div><div><dt>Créé</dt><dd>${when(b.created_at, b.timezone)}</dd></div>
        <div><dt>Pas utilisés</dt><dd>${b.left_n}</dd></div><div><dt>Utilisés</dt><dd>${b.used_n}</dd></div></dl></section>
      ${b.left_n ? html`<section class="card"><h2>Imprimer</h2><form class="btns" action="/app/tickets/lots/${b.id}/imprimer">
          <label class="check"><input type="checkbox" name="qr" value="1" ${b.login_host ? raw('checked') : raw('disabled')}><span>Ajouter un QR code de connexion</span></label>
          <button class="btn">Ouvrir la page à imprimer</button></form></section>
        <section class="card"><h2>Confier les tickets restants</h2><form method="post" class="btns" action="/app/tickets/lots/${b.id}/confier">
          <select name="vendor" aria-label="Vendeur">${options([['', 'Personne'], ...vendors.map((v) => [v.id, v.name] as [number, string])], b.vendor_id ?? '')}</select><button class="btn quiet">Confier</button></form></section>` : ''}
      <div class="btns"><a class="btn quiet" href="/app/tickets?lot=${b.id}">Voir les codes</a>
      ${b.left_n ? html`<form method="post" action="/app/tickets/lots/${b.id}/supprimer" data-confirm="Supprimer les ${b.left_n} tickets non utilisés de ce lot ? Leurs codes ne fonctionneront plus. C’est définitif."><button class="btn danger">Supprimer les ${b.left_n} non utilisés</button></form>` : ''}</div>`)
  })

  app.get('/app/tickets/lots/:id/imprimer', async (req, reply) => {
    const b = await getBatch(req)
    const list = await many(pool, `select code, price, duration_s from tickets where batch_id = $1 and status = 'new' order by id`, b.id)
    const qr = query(req).qr && b.login_host
    const cards = await Promise.all(list.map(async (t) => html`<div class="stub"><small>${req.org.name}</small><strong>${t.code}</strong><span>${duration(t.duration_s)} · ${t.price === 0 ? 'Gratuit' : money(t.price, req.org as any)}</span>
      ${qr ? raw(await QRCode.toString(`http://${b.login_host}/login?wz=${t.code}`, { type: 'svg', margin: 0, errorCorrectionLevel: 'L' })) : ''}</div>`))
    return reply.type('text/html').header('cache-control', 'no-store').send(shell(`Lot ${b.id}`, html`<div class="toolbar"><a href="/app/tickets/lots/${b.id}">Retour au lot</a><button class="btn" data-print>Imprimer</button>
      <span>${plural(list.length, 'ticket')}. ${qr ? 'Le QR code marche une fois le téléphone connecté au Wi-Fi.' : ''}</span></div><div class="sheet ${qr ? 'qr' : ''}">${cards}</div>`, 'print'))
  })

  app.post('/app/tickets/lots/:id/confier', async (req, reply) => {
    const b = await getBatch(req)
    const chosen = body(req).vendor
    const v = chosen ? found(await one(pool, 'select * from vendors where id = $1 and org_id = $2 and archived_at is null', id(chosen), req.org.id)) : null
    await tx(async (db) => {
      await run(db, 'update batches set vendor_id = $2 where id = $1', b.id, v?.id ?? null)
      const n = await run(db, `update tickets set vendor_id = $2 where batch_id = $1 and status = 'new'`, b.id, v?.id ?? null)
      await log(db, req.org.id, req.user.email, v ? `${plural(n, 'ticket confié', 'tickets confiés')} à ${v.name}.` : `${plural(n, 'ticket repris', 'tickets repris')}${b.vendor ? ` à ${b.vendor}` : ''}.`, { subject: `Lot #${b.id}` })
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
    const list = ids(body(req).ids)
    if (!list.length) throw new UserError('Cochez au moins un ticket.')
    flash(reply, `${plural(await remove(req, list), 'ticket supprimé', 'tickets supprimés')}.`)
    return reply.redirect('/app/tickets')
  })
  app.post('/app/tickets/:id/couper', async (req, reply) => {
    const t = await tx(async (db) => {
      const cutOne = await cut(db, req.org.id, id((req.params as any).id))
      await log(db, req.org.id, req.user.email, `Ticket ${cutOne.code} coupé avant sa fin.`, { subject: cutOne.code })
      return cutOne
    })
    flash(reply, `Le ticket ${t.code} sera coupé dans la minute.`)
    return reply.redirect(`/app/tickets?q=${t.code}`)
  })
}
