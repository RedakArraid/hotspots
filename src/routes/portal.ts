import type { FastifyInstance, FastifyRequest } from 'fastify'
import { closedUntil } from '../closures.ts'
import { config } from '../config.ts'
import { one, many, pool, type Row } from '../db.ts'
import { UserError } from '../errors.ts'
import { duration, money, plural, speed } from '../format.ts'
import { html, type Raw } from '../html.ts'
import { body, found, id, query } from '../input.ts'
import { shell } from '../layout.ts'
import { loadOrg, throttle } from '../auth.ts'
import { refreshBill } from '../billing.ts'
import { payChoices, providers, refreshPayment, startPayment } from '../payments.ts'
import { demoResults } from '../pay/demo.ts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const cleanMac = (s: unknown) => (/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/i.test(String(s)) ? String(s).toUpperCase() : null)

const bySlug = async (slug: string) => {
  const r = found(await one(pool, 'select * from routers where slug = $1 and deleted_at is null', slug))
  return { router: r, org: (await loadOrg(r.org_id))! }
}
const client = (title: string, org: Row, content: Raw) => shell(title, html`<main id="main" class="portal"><p class="brand">${org.name}</p>${content}
  ${org.phone ? html`<p class="muted">Besoin d’aide ? <a href="tel:+${org.phone}">+${org.phone}</a></p>` : ''}<p class="legal"><a href="/confidentialite">Confidentialité</a></p></main>`, 'client')

/** Page publique vue par l'internaute, ouverte depuis la page de connexion du routeur. */
export default async function (app: FastifyInstance) {
  app.get('/p/:slug', async (req, reply) => {
    const { router, org } = await bySlug((req.params as any).slug)
    const mac = cleanMac(query(req).mac)
    const plans = await many(pool, 'select * from plans where org_id = $1 and archived_at is null order by price, id', org.id)
    const choices = payChoices(org, router)
    const open = choices.length > 0
    const reopens = closedUntil(org, router.timezone)
    const bought = open && mac && org.loyalty_every && await one(pool, 'select 1 from plans where id = $1 and archived_at is null', org.loyalty_plan_id)
      ? (await one(pool, `select count(*) n from payments where org_id = $1 and mac = $2 and live = $3 and status = 'paid' and paid_at >= $4`, org.id, mac, choices[0]!.pay_live, org.loyalty_since))!.n : null
    const card = (p: Row) => html`<strong>${money(p.price, org as any)}</strong><b>${p.name}</b><span>${duration(p.duration_s)} · ${speed(p.down_kbps)}</span><span>${plural(p.devices, 'appareil')}${p.quota_mb ? ` · ${p.quota_mb.toLocaleString('fr-FR')} Mo` : ''}</span>`
    return reply.type('text/html').send(client('Tarifs', org, html`<h1>${open ? 'Choisissez votre ticket' : 'Nos tarifs'}</h1>
      ${org.portal_message ? html`<p class="msg">${org.portal_message}</p>` : ''}
      ${reopens ? html`<p class="note wait">Le Wi-Fi est fermé en ce moment. Il rouvre à ${reopens}.</p>` : ''}
      ${bought !== null ? html`<p class="note ok">Fidélité : encore ${plural(org.loyalty_every - bought % org.loyalty_every, 'achat')} avec cet appareil pour recevoir un ticket offert.</p>` : ''}
      ${open && !choices[0]!.pay_live ? html`<p class="note wait">Mode essai : aucun argent réel n’est débité.</p>` : ''}
      <div class="plans">${plans.map((p) => open && p.online && p.price > 0 ? html`<form method="post" action="/p/${router.slug}/acheter"><input type="hidden" name="plan" value="${p.id}"><input type="hidden" name="mac" value="${mac ?? ''}"><button class="ticket">${card(p)}<em>Payer</em></button></form>` : html`<div class="ticket">${card(p)}</div>`)}</div>
      ${open ? html`<p class="muted">Le paiement se fait par Mobile Money. Votre code s’affiche dès qu’il est confirmé.</p>
        <details><summary>Retrouver un ticket payé</summary><form method="post" action="/p/${router.slug}/retrouver" class="form"><input type="hidden" name="mac" value="${mac ?? ''}">
        <label class="field"><span>4 derniers chiffres du numéro qui a payé</span><input name="last4" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" required></label><button class="btn">Chercher</button><small>Possible pendant 24 heures, depuis le même appareil.</small></form></details>`
        : html`<p>${org.pay.length && !reopens ? 'L’achat en ligne est momentanément indisponible. ' : ''}Achetez un ticket auprès d’un vendeur, puis tapez son code sur la page de connexion.</p>`}
      ${router.login_host ? html`<p><a href="http://${router.login_host}/login">J’ai déjà un code</a></p>` : ''}`))
  })

  // Les clients d'un site partagent la même adresse internet : la limite se compte par appareil.
  const perDevice = { hook: 'preHandler', timeWindow: '10 minutes', keyGenerator: (req: FastifyRequest) => `${req.ip}|${cleanMac(body(req).mac) ?? ''}`, max: (req: FastifyRequest) => (cleanMac(body(req).mac) ? 20 : 300) } as const
  app.post('/p/:slug/acheter', { config: { rateLimit: perDevice } }, async (req, reply) => {
    const { router, org } = await bySlug((req.params as any).slug)
    const b = body(req)
    const recent = (await one(pool, `select count(*) n from payments where router_id = $1 and created_at > now() - interval '10 minutes'`, router.id))!.n
    if (recent >= 1000) throw new UserError('Trop d’achats en cours sur ce site. Réessayez dans quelques minutes.', 429)
    const plan = found(await one(pool, 'select * from plans where id = $1 and org_id = $2 and archived_at is null and online and price > 0', id(b.plan), org.id))
    const choices = payChoices(org, router)
    const pay = choices.length > 1 ? choices.find((a) => a.provider === b.pay) : choices[0]
    if (!pay && choices.length) {
      return reply.type('text/html').send(client('Moyen de paiement', org, html`<h1>Comment voulez-vous payer ?</h1><p>${plan.name}, ${money(plan.price, org as any)}</p>
        <form method="post"><input type="hidden" name="plan" value="${plan.id}"><input type="hidden" name="mac" value="${cleanMac(b.mac) ?? ''}">${choices.map((a) => html`<button class="btn quiet" name="pay" value="${a.provider}">${a.label || providers[a.provider]!.name}</button>`)}</form><p><a href="/p/${router.slug}?mac=${encodeURIComponent(cleanMac(b.mac) ?? '')}">Revenir aux tarifs</a></p>`))
    }
    return reply.redirect(await startPayment(org, router, plan, cleanMac(b.mac), pay), 303)
  })

  app.post('/p/:slug/retrouver', async (req, reply) => {
    const { router, org } = await bySlug((req.params as any).slug)
    const b = body(req)
    const mac = cleanMac(b.mac)
    if (!mac) throw new UserError('Ouvrez cette page depuis le Wi-Fi, avec l’appareil qui a servi à payer.')
    const limit = throttle(`find:${router.id}:${mac}`)
    const p = await one(pool, `select id from payments where router_id = $1 and mac = $2 and payer_last4 = $3 and status = 'paid' and paid_at > now() - interval '24 hours' order by paid_at desc limit 1`, router.id, mac, String(b.last4 ?? ''))
    if (!p) { limit.fail(); throw new UserError(`Aucun ticket payé depuis cet appareil avec ce numéro.${org.phone ? ` Appelez le +${org.phone}.` : ''}`, 404) }
    return reply.redirect(`/achat/${p.id}`, 303)
  })

  const payment = async (raw: string) => {
    if (!UUID.test(raw)) throw new UserError('Page introuvable.', 404)
    // Une panne du prestataire ne doit pas casser la page d'attente.
    const p = found(await refreshPayment(raw, 4).catch(() => one(pool, 'select * from payments where id = $1', raw)))
    const org = (await one(pool, 'select * from orgs where id = $1', p.org_id))!
    const router = (await one(pool, 'select * from routers where id = $1', p.router_id))!
    const ticket = await one(pool, 'select * from tickets where payment_id = $1', p.id)
    return { p, org, router, ticket }
  }

  app.get('/achat/:id', async (req, reply) => {
    const { p, org, router, ticket } = await payment((req.params as any).id)
    const gift = ticket && await one(pool, 'select t.*, l.name plan from tickets t join plans l on l.id = t.plan_id where t.gift_of = $1', p.id)
    const back = html`<p><a href="/p/${router.slug}?mac=${encodeURIComponent(p.mac ?? '')}">Revenir aux tarifs</a></p>`
    const wait = (text: string) => html`<div data-poll="/achat/${p.id}/etat" data-state="${p.status}:${ticket?.synced_at ? 1 : 0}"><p class="waiting" role="status">${text}</p></div>`
    const content = ticket ? html`<h1>Voici votre code</h1><div class="stub big"><strong>${ticket.code}</strong><span>${duration(ticket.duration_s)} · ${money(p.amount, org as any)}</span></div>
        ${ticket.synced_at || ticket.status !== 'new' ? (router.login_host ? html`<a class="btn" href="http://${router.login_host}/login?wz=${ticket.code}">Me connecter</a>` : html`<p>Tapez ce code sur la page de connexion du Wi-Fi.</p>`) : wait('Activation du code sur le Wi-Fi, quelques secondes…')}
        <p class="muted">Notez ce code ou faites une capture d’écran. Le temps démarre à la première connexion.</p>${gift ? html`<h2>Merci de votre fidélité</h2><div class="stub"><small>Ticket offert : ${gift.plan}</small><strong>${gift.code}</strong><span>${duration(gift.duration_s)}, à utiliser quand vous voulez</span></div>` : ''}`
      : p.status === 'pending' ? html`<h1>Paiement en cours</h1>${wait('En attente de la confirmation de votre opérateur…')}<p>Validez la demande sur votre téléphone. Cette page se met à jour seule.</p>`
      : p.status === 'review' ? html`<h1>Paiement à vérifier</h1><p>Votre paiement a été reçu, mais il demande une vérification. Contactez le vendeur du Wi-Fi avec cette référence : <code>${p.id.slice(0, 8)}</code></p>`
      : html`<h1>Paiement non abouti</h1><p>${p.status === 'abandoned' ? 'Aucun paiement n’a été reçu.' : 'Votre opérateur a refusé le paiement.'} Vous pouvez recommencer.</p>${back}`
    return reply.type('text/html').header('cache-control', 'no-store').send(client('Votre achat', org, content))
  })
  app.get('/achat/:id/etat', async (req, reply) => {
    const { p, ticket } = await payment((req.params as any).id)
    return reply.header('cache-control', 'no-store').send({ state: `${p.status}:${ticket?.synced_at ? 1 : 0}` })
  })

  /** Le contenu reçu n'est pas cru : il dit seulement quel paiement vérifier. */
  app.post('/notifications/:key', async (req, reply) => {
    const n = req.body as any
    // pawaPay, puis FedaPay, puis Paystack
    const ref = String(n?.depositId ?? n?.entity?.merchant_reference ?? n?.data?.reference ?? '')
    const known = UUID.test(ref) && await one(pool, 'select p.id from payments p join orgs o on o.id = p.org_id where p.id = $1 and o.webhook_key = $2', ref, (req.params as any).key)
    if (known) await refreshPayment(ref)
    else if (UUID.test(ref) && await one(pool, 'select b.id from bills b, platform p where b.id = $1 and p.webhook_key = $2', ref, (req.params as any).key)) await refreshBill(ref)
    return reply.send({ ok: true })
  })

  if (config.testPayments) {
    app.get('/paiement-fictif/:id', async (req, reply) => {
      const ref = String((req.params as any).id)
      const p = UUID.test(ref) && await one(pool, `select org_id, amount from payments where id = $1 and provider = 'demo' union all select org_id, amount from bills where id = $1 and provider = 'demo'`, ref)
      if (!p) throw new UserError('Page introuvable.', 404)
      const org = (await loadOrg(p.org_id))!
      return reply.type('text/html').send(client('Paiement fictif', org, html`<h1>Paiement fictif</h1><p>${money(p.amount, org as any)}. Rien n’est débité.</p><form method="post" class="btns"><button class="btn" name="result" value="paid">Accepter</button><button class="btn quiet" name="result" value="failed">Refuser</button></form>`))
    })
    app.post('/paiement-fictif/:id', async (req, reply) => {
      const ref = String((req.params as any).id)
      if (!UUID.test(ref)) throw new UserError('Page introuvable.', 404)
      demoResults.set(ref, body(req).result === 'paid' ? 'paid' : 'failed')
      return reply.redirect(await one(pool, 'select 1 from bills where id = $1', ref) ? `/app/abonnement/${ref}` : `/achat/${ref}`, 303)
    })
  }
}
