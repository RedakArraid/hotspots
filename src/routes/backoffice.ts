import type { FastifyInstance } from 'fastify'
import { log } from '../audit.ts'
import { requireTeam } from '../auth.ts'
import { platform } from '../billing.ts'
import { config } from '../config.ts'
import { countries } from '../countries.ts'
import { sha256, token } from '../crypto.ts'
import { many, one, pool, run, tx, type Row } from '../db.ts'
import { UserError } from '../errors.ts'
import { day, money, plural, roughly, when } from '../format.ts'
import { html } from '../html.ts'
import { body, found, id, query, text } from '../input.ts'
import { badge, empty, field, flash, options, page, pager } from '../layout.ts'
import { mailReady, sendMail } from '../mail.ts'
import { whatsapp } from '../share.ts'
import { bars } from './reports.ts'

/** État d'un abonnement. `soon` : finit dans les 14 jours. */
const STATE = `case when o.suspended then 'suspended' when o.paid_until is null then 'free' when o.paid_until < current_date then 'ended' when o.billed then 'paid' else 'trial' end`
const SOON = `(not o.suspended and o.paid_until between current_date and current_date + 14)`
const LABEL: Record<string, string> = { paid: 'Abonnés', trial: 'En essai', soon: 'Finissent dans 14 jours', ended: 'Terminés', free: 'Sans limite', suspended: 'Suspendus' }

export const orgState = (o: Row) => o.state === 'suspended' ? badge('bad', 'Suspendu') : o.state === 'ended' ? badge('wait', `Terminé le ${day(o.paid_until, 'UTC')}`)
  : o.state === 'free' ? badge('ok', 'Sans limite') : o.state === 'trial' ? badge('off', `Essai jusqu’au ${day(o.paid_until, 'UTC')}`) : badge(Date.parse(o.paid_until) - Date.now() < 14 * 86400000 ? 'wait' : 'ok', `Jusqu’au ${day(o.paid_until, 'UTC')}`)

const unit = (currency: string) => ({ currency, decimals: Object.values(countries).find((c) => c.currency === currency)?.decimals ?? 0 })
const monthName = (m: string, long = false) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('fr-FR', long ? { month: 'long', year: 'numeric', timeZone: 'UTC' } : { month: 'short', timeZone: 'UTC' })

/** Tableau de bord, comptes et collègues : ce que voit l'exploitant de la plateforme. */
export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireTeam)

  app.get('/equipe', async (req, reply) => {
    const [revenue, counts, routers, fresh, ending, waiting, review, prices, p] = await Promise.all([
      // Les paiements d'essai ne sont pas des revenus.
      many(pool, `select c.currency, to_char(m, 'YYYY-MM') as month, count(b.id) n, coalesce(sum(b.amount), 0)::bigint amount
        from (select distinct currency from bills where status = 'paid' and live and paid_at > now() - interval '12 months') c
        cross join generate_series(date_trunc('month', now() at time zone 'UTC') - interval '11 months', date_trunc('month', now() at time zone 'UTC'), '1 month') m
        left join bills b on b.currency = c.currency and b.status = 'paid' and b.live and date_trunc('month', b.paid_at at time zone 'UTC') = m
        group by c.currency, m order by c.currency, m`),
      one(pool, `select count(*) total, count(*) filter (where s = 'paid') paid, count(*) filter (where s = 'trial') trial, count(*) filter (where s = 'ended') ended,
        count(*) filter (where created_at > now() - interval '30 days') fresh from (select ${STATE} s, o.created_at from orgs o where not o.demo) x`),
      one(pool, `select count(*) filter (where r.state <> 'pending') total, count(*) filter (where r.state = 'online') online from routers r join orgs o on o.id = r.org_id where r.deleted_at is null and not o.demo`),
      many(pool, `select o.id, o.name, o.country, o.created_at, (select count(*) from routers r where r.org_id = o.id and r.deleted_at is null and r.state <> 'pending') routers from orgs o where not o.demo order by o.created_at desc limit 6`),
      many(pool, `select o.id, o.name, o.phone, o.paid_until, ${STATE} state from orgs o where not o.demo and not o.suspended and o.paid_until between current_date - 30 and current_date + 14 order by o.paid_until < current_date, o.paid_until limit 8`),
      many(pool, `select s.id, s.subject, s.updated_at, o.name org from support_requests s join orgs o on o.id = s.org_id where s.status = 'open' order by s.updated_at limit 6`),
      many(pool, `select b.id, b.org_id, b.amount, b.currency, o.name from bills b join orgs o on o.id = b.org_id where b.status = 'review' order by b.created_at limit 10`),
      one(pool, 'select count(*) n from prices'), platform(),
    ])
    const month = new Date().toISOString().slice(0, 7)
    const now = revenue.filter((r) => r.month === month)
    const byCurrency = [...new Set(revenue.map((r) => r.currency as string))]
    const c = counts!
    return page(req, reply, 'Tableau de bord', html`
      ${!prices!.n || !p.pay_provider ? html`<p class="note wait">${!prices!.n ? 'Aucun prix d’abonnement n’est fixé.' : 'L’encaissement des abonnements n’est pas branché.'} Les gérants ne peuvent pas encore vous payer en ligne. <a href="/equipe/plateforme">Régler</a></p>` : !p.pay_live ? html`<p class="note wait">L’encaissement est en mode essai : aucun argent réel n’est reçu. <a href="/equipe/plateforme">Régler</a></p>` : ''}
      ${review.map((b) => html`<p class="note bad">Paiement à vérifier : ${money(b.amount, unit(b.currency))} de <a href="/equipe/comptes/${b.org_id}">${b.name}</a>, référence ${b.id.slice(0, 8)}. Comparez avec le tableau de bord de votre prestataire.</p>`)}
      <section class="today"><div class="hero"><span>Abonnements encaissés en ${monthName(month, true)}</span>${now.length ? now.map((r) => html`<strong>${money(r.amount, unit(r.currency))}</strong>`) : html`<strong>0</strong>`}
        <p>${plural(now.reduce((a, r) => a + r.n, 0), 'paiement')} en ligne. Les paiements en espèces ne sont pas comptés.</p></div>
        <dl><div><dt>Abonnés</dt><dd><a href="/equipe/comptes?etat=paid">${c.paid}</a></dd></div><div><dt>En essai</dt><dd><a href="/equipe/comptes?etat=trial">${c.trial}</a></dd></div><div><dt>Terminés</dt><dd><a href="/equipe/comptes?etat=ended">${c.ended}</a></dd></div><div><dt>Routeurs en ligne</dt><dd>${routers!.online} sur ${routers!.total}</dd></div></dl></section>
      ${byCurrency.map((cur) => html`<section class="card">${bars(`Abonnements encaissés, ${cur}`, '12 derniers mois', revenue.filter((r) => r.currency === cur).map((r) => ({ label: monthName(r.month), value: r.amount, tip: `${monthName(r.month, true)} : ${money(r.amount, unit(cur))}, ${plural(r.n, 'paiement')}`, cells: [monthName(r.month, true), r.n, money(r.amount, unit(cur))] })), ['Mois', 'Paiements', 'Montant'])}</section>`)}
      <div class="two"><section class="card"><h2>Abonnements à suivre</h2>${ending.length ? html`<ul class="rows">${ending.map((o) => html`<li><div><a href="/equipe/comptes/${o.id}"><b>${o.name}</b></a>${o.phone ? html`<small><a target="_blank" rel="noopener" href="${whatsapp(`Bonjour, votre abonnement ${config.appName} pour « ${o.name} » ${o.state === 'ended' ? 's’est terminé' : 'se termine'} le ${day(o.paid_until, 'UTC')}. Pour le renouveler : ${config.webUrl}/app/abonnement`, o.phone)}">Relancer par WhatsApp</a></small>` : ''}</div>${orgState(o)}</li>`)}</ul><p><a href="/equipe/comptes?etat=soon">Tous ceux qui finissent bientôt</a></p>` : html`<p class="muted">Aucun ne finit dans les 14 jours, ni ne s’est terminé ce mois-ci.</p>`}</section>
        <section class="card"><h2>Demandes en attente</h2>${waiting.length ? html`<ul class="rows">${waiting.map((s) => html`<li><div><a href="/equipe/aide/${s.id}"><b>${s.subject}</b></a><small>${s.org}</small></div><small>Attend depuis ${roughly((Date.now() - s.updated_at) / 1000)}</small></li>`)}</ul>` : html`<p class="muted">Personne n’attend de réponse.</p>`}</section></div>
      <section class="card"><h2>Nouveaux gérants <small class="muted">${c.fresh} en 30 jours, ${c.total} en tout</small></h2>${fresh.length ? html`<ul class="rows">${fresh.map((o) => html`<li><div><a href="/equipe/comptes/${o.id}"><b>${o.name}</b></a><small>${countries[o.country]?.name} · inscription le ${day(o.created_at, 'UTC')}</small></div><span>${o.routers ? plural(o.routers, 'routeur relié', 'routeurs reliés') : 'Aucun routeur relié'}</span></li>`)}</ul>` : html`<p class="muted">Aucun gérant inscrit pour le moment.</p>`}</section>`)
  })

  app.get('/equipe/comptes', async (req, reply) => {
    const q = query(req)
    const search = (q.q ?? '').trim().slice(0, 80)
    const state = Object.hasOwn(LABEL, q.etat ?? '') ? q.etat! : ''
    const pageNo = Math.max(1, Math.min(10000, Math.trunc(Number(q.page)) || 1))
    const like = `%${search.replace(/[%_\\]/g, '\\$&')}%`
    // Un numéro se tape souvent avec des espaces ou un +.
    const digits = /^[\d\s+.-]{4,}$/.test(search) ? `%${search.replace(/\D/g, '')}%` : null
    const list = await many(pool, `select * from (select o.*, ${STATE} state, ${SOON} soon,
        (select count(*) from routers r where r.org_id = o.id and r.deleted_at is null) routers, (select count(*) from routers r where r.org_id = o.id and r.state = 'online' and r.deleted_at is null) online
        from orgs o where not o.demo and ($1 = '' or o.name ilike $2 or o.phone like $3 or exists (select 1 from users u where u.org_id = o.id and (u.email ilike $2 or u.name ilike $2)))) o
      where $4 = '' or o.state = $4 or ($4 = 'soon' and o.soon) order by case when $4 in ('soon', 'ended') then o.paid_until end, o.id desc limit 51 offset $5`, search, like, digits, state, (pageNo - 1) * 50)
    const params = new URLSearchParams(Object.entries({ q: search, etat: state }).filter(([, v]) => v))
    return page(req, reply, 'Comptes', html`<form class="filters" method="get"><input name="q" type="search" value="${search}" placeholder="Activité, nom, e-mail ou téléphone" aria-label="Chercher un compte"><select name="etat" aria-label="Abonnement">${options([['', 'Tous les comptes'], ...Object.entries(LABEL)], state)}</select><button class="btn quiet">Chercher</button></form>
      ${list.length ? html`<section class="card scroll"><table><thead><tr><th>Activité</th><th>Pays</th><th class="n">Routeurs en ligne</th><th>Abonnement</th><th>Inscrit</th></tr></thead><tbody>
      ${list.slice(0, 50).map((o) => html`<tr><td><a href="/equipe/comptes/${o.id}"><b>${o.name}</b></a></td><td>${countries[o.country]?.name}</td><td class="n">${o.online} sur ${o.routers}</td><td>${orgState(o)}</td><td>${day(o.created_at, 'UTC')}</td></tr>`)}</tbody></table></section>${pager(params, pageNo, list.length > 50)}`
        : search || state ? html`<p>Aucun compte ne correspond.</p>` : empty('Aucun compte', 'Les gérants inscrits apparaîtront ici.')}`)
  })

  app.get('/equipe/collegues', async (req, reply) => {
    const [users, invites, log] = await Promise.all([many(pool, 'select id, name, email, totp_enabled from users where is_super order by id'), many(pool, 'select email, expires_at from user_invites where org_id is null and expires_at > now() order by expires_at'), many(pool, 'select * from audit where org_id is null order by id desc limit 20')])
    return page(req, reply, 'Collègues', html`<p>Un collègue voit tous les comptes, répond aux demandes et change vos prix et votre compte marchand. N’invitez que des personnes de confiance.</p>
      <section class="card"><ul class="rows">${users.map((u) => html`<li><div><b>${u.name}</b>${u.id === req.user.id ? ' (vous)' : ''}<small>${u.email} · ${u.totp_enabled ? 'double vérification' : 'sans double vérification'}</small></div>${u.id === req.user.id ? (u.totp_enabled ? '' : html`<a class="btn quiet" href="/equipe/securite">Protéger</a>`) : html`<form method="post" action="/equipe/collegues/${u.id}/retirer" data-confirm="Retirer l’accès de ${u.name} ? Cette personne est déconnectée tout de suite."><button class="btn danger">Retirer</button></form>`}</li>`)}
        ${invites.map((i) => html`<li><div><b>${i.email}</b><small>Invitation valable jusqu’au ${day(i.expires_at, 'UTC')}</small></div><form method="post" action="/equipe/collegues/annuler"><input type="hidden" name="email" value="${i.email}"><button class="linkish">Annuler</button></form></li>`)}</ul></section>
      <form method="post" class="form card"><h2>Inviter un collègue</h2>${field('Son adresse e-mail', html`<input name="email" type="email" required maxlength="200">`)}<button class="btn">Créer l’invitation</button></form>
      ${log.length ? html`<section class="card"><h2>Dernières actions de l’équipe</h2><ul class="rows">${log.map((a) => html`<li><div>${a.what}<small>${a.author}</small></div><small>${when(a.at, 'UTC')}</small></li>`)}</ul></section>` : ''}`)
  })

  app.post('/equipe/collegues', async (req, reply) => {
    const email = text(body(req), 'email', 'Adresse e-mail', 200).toLowerCase()
    if (!/^\S+@\S+\.\S+$/.test(email)) throw new UserError('Cette adresse e-mail n’est pas valable.')
    if (await one(pool, 'select 1 from users where email = $1', email)) throw new UserError('Un compte existe déjà avec cette adresse. Utilisez une autre adresse pour cette personne.')
    const t = token()
    await tx(async (db) => {
      await run(db, 'delete from user_invites where org_id is null and email = $1', email)
      await run(db, `insert into user_invites (token_hash, org_id, email, role, expires_at) values ($1, null, $2, 'owner', now() + interval '3 days')`, sha256(t), email)
      await log(db, null, req.user.email, `Invitation dans l’équipe créée pour ${email}.`)
    })
    const link = `${config.webUrl}/invitation/${t}`
    const message = `${req.user.name} vous invite dans l’équipe ${config.appName}. Ouvrez ce lien pour choisir votre mot de passe : ${link}`
    if (mailReady) sendMail(email, `Invitation dans l’équipe ${config.appName}`, `Bonjour,\n\n${message}\n\nCe lien sert une fois et expire dans 3 jours.`).catch((e) => console.error('Invitation non envoyée :', e.message))
    return page(req, reply, 'Invitation créée', html`<section class="card"><p>${mailReady ? `Un e-mail part à ${email}. Vous pouvez aussi lui envoyer ce lien.` : `Envoyez ce lien à ${email}.`} Il sert une fois, expire dans 3 jours et donne accès à tout l’espace équipe : ne le partagez avec personne d’autre.</p><pre class="cmd"><code>${link}</code></pre><button class="btn quiet" type="button" data-copy=".cmd code">Copier le lien</button></section><p><a href="/equipe/collegues">Revenir aux collègues</a></p>`)
  })
  app.post('/equipe/collegues/annuler', async (req, reply) => {
    const email = String(body(req).email ?? '')
    if (await run(pool, 'delete from user_invites where org_id is null and email = $1', email)) await log(pool, null, req.user.email, `Invitation de ${email} annulée.`)
    flash(reply, 'Invitation annulée.')
    return reply.redirect('/equipe/collegues')
  })
  app.post('/equipe/collegues/:id/retirer', async (req, reply) => {
    const target = id((req.params as any).id)
    if (target === req.user.id) throw new UserError('Vous ne pouvez pas retirer votre propre accès. Demandez à un collègue.')
    const u = await tx(async (db) => {
      // Verrou : deux personnes qui se retirent l'une l'autre ne doivent pas laisser l'équipe vide.
      const team = await many(db, 'select id, email, name, org_id from users where is_super order by id for update')
      if (!team.some((x) => x.id === req.user.id)) throw new UserError('Votre accès à l’équipe vient d’être retiré.', 403)
      const row = found(team.find((x) => x.id === target))
      await run(db, 'delete from sessions where user_id = $1', row.id)
      // Une personne qui gère aussi des zones Wi-Fi garde son compte de gérant.
      await run(db, row.org_id ? 'update users set is_super = false where id = $1' : 'delete from users where id = $1', row.id)
      await log(db, null, req.user.email, `Accès de ${row.email} à l’équipe retiré.`)
      return row
    })
    flash(reply, `${u.name} n’a plus accès à l’espace équipe.`)
    return reply.redirect('/equipe/collegues')
  })
}
