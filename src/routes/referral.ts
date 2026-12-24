import type { FastifyInstance } from 'fastify'
import { requireOrg } from '../auth.ts'
import { config } from '../config.ts'
import { token } from '../crypto.ts'
import { many, pool, run } from '../db.ts'
import { day } from '../format.ts'
import { html } from '../html.ts'
import { badge, guideLink, page } from '../layout.ts'

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/parrainage', async (req, reply) => {
    const o = req.org
    let code = o.referral_code as string | null
    if (!code) {
      code = `WZ-${token(4).toUpperCase().replace(/[^A-Z0-9]/g, 'X').slice(0, 6)}`
      await run(pool, 'update orgs set referral_code = $2 where id = $1', o.id, code)
    }
    const shareUrl = `${config.publicUrl}/inscription?ref=${code}`
    const waText = `Rejoins-moi sur ${config.appName} pour gérer ton Wi-Fi payant ! Utilise mon code ${code} à l’inscription : ${shareUrl}`
    const refs = await many(pool, 'select * from referrals where referrer_org_id = $1 order by id desc', o.id)
    const registeredCount = refs.length
    const rewardedCount = refs.filter((r) => r.status === 'rewarded').length
    const daysEarned = refs.reduce((s, r) => s + Number(r.referrer_days || 0), 0)

    return page(req, reply, 'Parrainage', html`
      ${guideLink('parrainage', 2)}
      <section class="ref-box">
        <h2>Jusqu’à 25 jours offerts par gérant invité qui recharge.</h2>
        <p>Votre invité reçoit la moitié de vos jours bonus, en plus de son essai.</p>
        <div class="btns">
          <a class="btn wa-btn" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(waText)}">Partager sur WhatsApp</a>
          <button type="button" class="btn quiet" style="color:#fff;border-color:#ffffff59" data-copy-text="${shareUrl}">Copier le lien · ${code}</button>
        </div>
      </section>

      <div class="three">
        <section class="card"><div class="kpi"><div><span class="kpi-label">Inscrits</span><small>Via votre code</small></div><strong>${registeredCount}</strong></div></section>
        <section class="card"><div class="kpi"><div><span class="kpi-label">Ont rechargé</span><small>Filleuls actifs</small></div><strong>${rewardedCount}</strong></div></section>
        <section class="card"><div class="kpi"><div><span class="kpi-label">Jours gagnés</span><small>Ajoutés à votre crédit</small></div><strong>${daysEarned} j</strong></div></section>
      </div>

      <section class="ref-code">
        <small class="muted">VOTRE CODE DE PARRAINAGE</small>
        <strong>${code}</strong>
        <input readonly class="code" value="${shareUrl}" aria-label="Lien de parrainage" style="margin-bottom:10px">
        <div class="btns"><button type="button" class="btn quiet small" data-copy-text="${code}">Copier le code</button></div>
      </section>

      <section class="card">
        <h2>Vos filleuls</h2>
        ${refs.length ? html`<ul class="rows">${refs.map((r, i) => html`<li>
          <div><b>Filleul #${refs.length - i}</b><small>Inscrit le ${day(r.created_at, o.timezone)}</small></div>
          ${r.status === 'rewarded' ? badge('ok', `+${r.referrer_days} j gagnés`) : badge('wait', 'En attente de recharge')}
        </li>`)}</ul>` : html`<p class="muted">Aucun filleul pour l’instant. Partagez votre lien : chaque gérant inscrit avec votre code paraît ici, sans son nom ni son numéro.</p>`}
      </section>

      <section class="card">
        <h2>Historique des jours</h2>
        ${rewardedCount ? html`<ul class="rows">${refs.filter((r) => r.status === 'rewarded').map((r) => html`<li>
          <span>Récompense de parrainage</span>
          <span><b>+${r.referrer_days} jours</b> <small>${day(r.rewarded_at, o.timezone)}</small></span>
        </li>`)}</ul>` : html`<p class="muted">Aucun jour gagné pour l’instant.</p>`}
      </section>

      <section class="card">
        <h2>Ce que rapporte une invitation</h2>
        <table>
          <thead><tr><th>Première recharge de votre invité</th><th>Jours pour vous</th><th>Pour votre invité</th></tr></thead>
          <tbody>
            <tr><td>3 000 à 9 999 F</td><td>2 jours</td><td>1 jour</td></tr>
            <tr><td>10 000 à 19 999 F</td><td>5 jours</td><td>2 jours</td></tr>
            <tr><td>20 000 à 49 999 F</td><td>10 jours</td><td>5 jours</td></tr>
            <tr><td>50 000 F et plus</td><td>25 jours</td><td>12 jours</td></tr>
          </tbody>
        </table>
      </section>

      <section class="card">
        <h2>Conditions du programme</h2>
        <ol class="guide">
          <li>Votre filleul s’inscrit avec votre lien ou votre code. Il ne peut pas l’ajouter après son inscription.</li>
          <li>Seule compte sa première recharge confirmée d’au moins 3 000 F.</li>
          <li>Les jours d’avantage s’ajoutent automatiquement à votre crédit en cours.</li>
        </ol>
      </section>`)
  })
}
