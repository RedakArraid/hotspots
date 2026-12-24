import type { FastifyInstance } from 'fastify'
import { log, notify } from '../audit.ts'
import { requireOrg } from '../auth.ts'
import { many, one, pool, run, tx, type Db } from '../db.ts'
import { UserError } from '../errors.ts'
import { day, money } from '../format.ts'
import { html } from '../html.ts'
import { body } from '../input.ts'
import { badge, field, flash, guideLink, options, page } from '../layout.ts'

export const CREDIT_PACKS = [
  { id: 'pack_3000', amount: 3000, days: 10, label: 'Démarrage', featured: false },
  { id: 'pack_10000', amount: 10000, days: 35, label: 'Mensuel', featured: true },
  { id: 'pack_20000', amount: 20000, days: 75, label: 'Trimestre', featured: false },
  { id: 'pack_50000', amount: 50000, days: 200, label: 'Annuel', featured: false },
] as const

export function referralRewardFor(amount: number): { referrerDays: number; referredDays: number } {
  if (amount >= 50000) return { referrerDays: 25, referredDays: 12 }
  if (amount >= 20000) return { referrerDays: 10, referredDays: 5 }
  if (amount >= 10000) return { referrerDays: 5, referredDays: 2 }
  if (amount >= 3000) return { referrerDays: 2, referredDays: 1 }
  return { referrerDays: 0, referredDays: 0 }
}

/** Applique une recharge de crédit et déclenche la récompense de parrainage éventuelle. */
export async function applyCreditRecharge(db: Db, orgId: number, tier: string, amount: number, days: number, provider: string, actor: string): Promise<{ bonusDays: number }> {
  let bonusDays = 0
  const ref = await one(db, `select * from referrals where referred_org_id = $1 and status = 'registered' for update`, orgId)
  if (ref && amount >= 3000) {
    const reward = referralRewardFor(amount)
    if (reward.referrerDays > 0) {
      bonusDays = reward.referredDays
      await run(db, `update referrals set status = 'rewarded', referrer_days = $2, referred_days = $3, rewarded_at = now() where id = $1`,
        ref.id, reward.referrerDays, reward.referredDays)
      await run(db, `update orgs set paid_until = greatest(coalesce(paid_until, current_date), current_date) + $2::int where id = $1`,
        ref.referrer_org_id, reward.referrerDays)
      await notify(db, ref.referrer_org_id, `🎁 Parrainage : votre filleul a rechargé ! Vous gagnez ${reward.referrerDays} jours de crédit.`, { kind: 'info', title: 'Jours de parrainage gagnés', link: '/app/parrainage' })
      await log(db, ref.referrer_org_id, 'Parrainage', `Bonus parrainage : +${reward.referrerDays} jours ajoutés suite à la recharge d’un filleul.`)
    }
  }
  const totalDays = days + bonusDays
  await run(db, `insert into credit_recharges (org_id, tier, days, bonus_days, amount, provider, status, paid_at)
    values ($1, $2, $3, $4, $5, $6, 'paid', now())`, orgId, tier, days, bonusDays, amount, provider)
  await run(db, `update orgs set tier = $2, paid_until = greatest(coalesce(paid_until, current_date), current_date) + $3::int where id = $1`,
    orgId, tier, totalDays)
  await log(db, orgId, actor, `Crédit rechargé : +${days} jours${bonusDays ? ` (+${bonusDays} jours bonus parrainage)` : ''}, offre ${tier}.`)
  return { bonusDays }
}

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/credit', async (req, reply) => {
    const o = req.org
    const u = o as any
    const history = await many(pool, 'select * from credit_recharges where org_id = $1 order by id desc limit 30', o.id)
    const daysLeft = o.paid_until ? Math.round((new Date(`${o.paid_until}T00:00:00Z`).getTime() - new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z').getTime()) / 86400000) : null

    return page(req, reply, 'Mon crédit', html`
      ${guideLink('credit', 2)}
      <section class="today">
        <div class="hero">
          <span>Offre actuelle : ${o.tier === 'business' ? 'Business' : 'Starter'}</span>
          <strong>${daysLeft === null ? 'Sans limite' : daysLeft < 0 ? 'Expiré' : `${daysLeft} jour${daysLeft > 1 ? 's' : ''}`}</strong>
          <p>${o.paid_until ? `Crédit valable jusqu’au ${day(o.paid_until, 'UTC')} inclus.` : 'Aucune date limite configurée.'}</p>
        </div>
        <dl>
          <div><dt>Routeurs autorisés</dt><dd>${o.max_routers}</dd></div>
          <div><dt>Parrainage</dt><dd><a href="/app/parrainage">Gagner des jours</a></dd></div>
          <div><dt>Vente en ligne</dt><dd><a href="/app/en-ligne">Payer avec mes ventes</a></dd></div>
        </dl>
      </section>

      <h2>Recharger mon crédit</h2>
      <div class="pack-grid">${CREDIT_PACKS.map((p) => html`<form method="post" action="/app/credit/recharger" class="pack${p.featured ? ' featured' : ''}">
        <input type="hidden" name="pack" value="${p.id}">
        <small>${p.label}${p.featured ? ' · Populaire' : ''}</small>
        <strong>${money(p.amount, u)}</strong>
        <span>${p.days} jours de crédit</span>
        <label class="field" style="gap:4px"><small>Offre</small><select name="tier">${options([['starter', 'Starter'], ['business', 'Business']], o.tier)}</select></label>
        <label class="field" style="gap:4px"><small>Moyen</small><select name="provider">${options([['wave', 'Wave'], ['mtn_momo', 'MTN MoMo'], ['orange_money', 'Orange Money'], ['moov', 'Moov Money']], 'wave')}</select></label>
        <button class="btn${p.featured ? '' : ' quiet'}">Recharger ${p.days} jours</button>
      </form>`)}</div>

      <section class="card">
        <h2>Historique des recharges</h2>
        ${history.length ? html`<div class="scroll"><table>
          <thead><tr><th>Date</th><th>Offre</th><th>Durée</th><th>Moyen</th><th>Statut</th><th class="n">Montant</th></tr></thead>
          <tbody>${history.map((h) => html`<tr>
            <td>${day(h.created_at, o.timezone)}</td>
            <td>${h.tier === 'business' ? 'Business' : 'Starter'}</td>
            <td>${h.days} j${h.bonus_days ? ` (+${h.bonus_days} j bonus)` : ''}</td>
            <td>${h.provider}</td>
            <td>${badge(h.status === 'paid' ? 'ok' : h.status === 'pending' ? 'wait' : 'bad', h.status === 'paid' ? 'Payé' : h.status === 'pending' ? 'En attente' : 'Refusé')}</td>
            <td class="n">${money(h.amount, u)}</td>
          </tr>`)}</tbody>
        </table></div>` : html`<p class="muted">Aucune recharge enregistrée pour le moment.</p>`}
      </section>`)
  })

  app.post('/app/credit/recharger', async (req, reply) => {
    const b = body(req)
    const pack = CREDIT_PACKS.find((p) => p.id === b.pack)
    if (!pack) throw new UserError('Choisissez un pack de recharge valide.')
    const tier = b.tier === 'business' ? 'business' : 'starter'
    const provider = ['wave', 'mtn_momo', 'orange_money', 'moov'].includes(String(b.provider)) ? String(b.provider) : 'mobile_money'
    const { bonusDays } = await tx((db) => applyCreditRecharge(db, req.org.id, tier, pack.amount, pack.days, provider, req.user.email))
    flash(reply, `Crédit prolongé de ${pack.days} jours${bonusDays ? ` + ${bonusDays} jours bonus parrainage` : ''} !`)
    return reply.redirect('/app/credit')
  })
}
