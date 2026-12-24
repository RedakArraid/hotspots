import type { FastifyInstance } from 'fastify'
import { requireOrg } from '../auth.ts'
import { billAmount, newEnd, payableOnline, PERIODS, platform, priceFor, refreshBill, startBill, today } from '../billing.ts'
import { config } from '../config.ts'
import { many, one, pool } from '../db.ts'
import { UserError } from '../errors.ts'
import { day, money, plural } from '../format.ts'
import { html } from '../html.ts'
import { body, found, integer, query } from '../input.ts'
import { badge, guideLink, page } from '../layout.ts'

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const STATUS: Record<string, ReturnType<typeof badge>> = {
  pending: badge('wait', 'En attente'), paid: badge('ok', 'Payé'), failed: badge('off', 'Refusé'), abandoned: badge('off', 'Abandonné'), review: badge('bad', 'À vérifier'),
}

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/abonnement', async (req, reply) => {
    const o = req.org
    const u = o as any
    const [p, price, used, bills] = await Promise.all([
      platform(), priceFor(o.currency),
      one(pool, 'select count(*) n from routers where org_id = $1 and deleted_at is null', o.id),
      many(pool, `select * from bills where org_id = $1 and (status <> 'pending' or created_at > now() - interval '1 day') order by created_at desc limit 24`, o.id),
    ])
    const least = Math.max(1, used!.n)
    const asked = Number(query(req).routeurs)
    const n = Number.isInteger(asked) && asked >= least && asked <= 1000 ? asked : Math.max(least, o.billed ? o.max_routers : 1)
    const online = price && payableOnline(p, o.country)
    return page(req, reply, 'Abonnement', html`${guideLink('abonnement')}
      <section class="today"><div class="hero"><span>${o.unpaid ? 'Terminé le' : o.paid_until ? 'Valable jusqu’au' : 'Votre abonnement'}</span><strong>${o.paid_until ? day(o.paid_until, 'UTC') : 'Sans limite'}</strong>
        <p>${o.unpaid ? 'Vos tickets déjà créés fonctionnent. La création de tickets et la vente en ligne sont arrêtées.' : o.billed || !o.paid_until ? '' : 'Période d’essai gratuite.'}</p></div>
        <dl><div><dt>Routeurs utilisés</dt><dd>${used!.n} sur ${o.max_routers}</dd></div>${price ? html`<div><dt>Prix par routeur</dt><dd>${money(price.per_router, u)} par mois</dd></div>` : ''}<div><dt>Commission sur vos ventes</dt><dd>0 %</dd></div></dl></section>
      ${!o.paid_until ? '' : online ? html`<section class="card"><h2>${o.billed && !o.unpaid ? 'Prolonger' : 'Payer mon abonnement'}</h2>
        <form method="get" class="btns"><label class="check"><span>Nombre de routeurs</span><input type="number" name="routeurs" min="${least}" max="1000" value="${n}"></label><button class="btn quiet">Calculer</button></form>
        <ul class="rows">${PERIODS.map((m) => html`<li><div><b>${m} mois : ${money(billAmount(price, n, m), u)}</b><small>Pour ${plural(n, 'routeur')}, jusqu’au ${day(newEnd(o, n, m, today()), 'UTC')}${m === 12 && price.free_months ? ` · ${price.free_months} mois offerts` : ''}</small></div>
          <form method="post"><input type="hidden" name="routers" value="${n}"><input type="hidden" name="months" value="${m}"><button class="btn">Payer</button></form></li>`)}</ul>
        <p class="muted">Les jours qui vous restent sont gardés.${o.billed && n !== o.max_routers ? ' Comme le nombre de routeurs change, ils sont convertis à valeur égale.' : ''} Rien n’est renouvelé ni prélevé automatiquement.</p></section>`
      : html`<section class="card"><h2>Renouveler</h2><p>Le paiement en ligne n’est pas encore ouvert pour votre pays. <a href="/app/aide">Écrivez à l’équipe</a>${config.supportContact ? ` ou appelez : ${config.supportContact}` : ''}.</p></section>`}
      ${p.referral_days ? html`<p><a href="/app/parrainage">Parrainez un autre gérant</a> et gagnez ${plural(p.referral_days, 'jour')} d’abonnement.</p>` : ''}
      ${bills.length ? html`<section class="card"><h2>Paiements</h2><ul class="rows">${bills.map((b) => html`<li><div><a href="/app/abonnement/${b.id}"><b>${money(b.amount, u)}</b></a><small>${day(b.created_at, o.timezone)} · ${plural(b.routers, 'routeur')}, ${b.months} mois</small></div>${STATUS[b.status]}</li>`)}</ul></section>` : ''}`)
  })

  app.post('/app/abonnement', { config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } }, async (req, reply) => {
    const b = body(req)
    const used = (await one(pool, 'select count(*) n from routers where org_id = $1 and deleted_at is null', req.org.id))!.n
    const routers = integer(b, 'routers', 'Nombre de routeurs', 1, 1000)
    if (routers < used) throw new UserError(`Vous utilisez déjà ${plural(used, 'routeur')}. Retirez-en avant de réduire votre abonnement.`)
    const months = integer(b, 'months', 'Durée', 1, 12)
    if (!PERIODS.includes(months)) throw new UserError('Choisissez une durée dans la liste.')
    if (!req.org.paid_until) throw new UserError('Votre compte n’a pas de date de fin.')
    return reply.redirect(await startBill(req.org, routers, months), 303)
  })

  const load = async (raw: string, orgId: number) => {
    if (!UUID.test(raw)) throw new UserError('Page introuvable.', 404)
    found(await one(pool, 'select 1 from bills where id = $1 and org_id = $2', raw, orgId))
    return (await refreshBill(raw, 4).catch(() => one(pool, 'select * from bills where id = $1', raw)))!
  }
  app.get('/app/abonnement/:id', async (req, reply) => {
    const b = await load((req.params as any).id, req.org.id)
    return page(req, reply, 'Paiement de l’abonnement', html`<section class="card"><dl class="facts"><div><dt>État</dt><dd>${STATUS[b.status]}</dd></div><div><dt>Montant</dt><dd>${money(b.amount, req.org as any)}</dd></div>
        <div><dt>Abonnement</dt><dd>${plural(b.routers, 'routeur')}, ${b.months} mois</dd></div>${b.status === 'paid' && b.paid_until ? html`<div><dt>Valable jusqu’au</dt><dd>${day(b.paid_until, 'UTC')}</dd></div>` : ''}<div><dt>Référence</dt><dd class="code">${b.id.slice(0, 8)}</dd></div></dl></section>
      ${b.status === 'pending' ? html`<div data-poll="/app/abonnement/${b.id}/etat" data-state="pending"><p class="waiting" role="status">En attente de la confirmation de votre opérateur…</p></div>`
      : b.status === 'review' ? html`<p>Ce paiement demande une vérification. L’équipe est prévenue. Vous pouvez aussi <a href="/app/aide">lui écrire</a> avec la référence.</p>`
      : b.status !== 'paid' ? html`<p>Le paiement n’a pas abouti. Vous pouvez recommencer.</p>` : ''}
      <a class="btn quiet" href="/app/abonnement">Revenir à l’abonnement</a>`)
  })
  app.get('/app/abonnement/:id/etat', async (req) => ({ state: (await load((req.params as any).id, req.org.id)).status }))
}
