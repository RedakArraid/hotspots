import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { Browser, finish, one, pool, run, signup, url } from './env.ts'
import { RouterSim } from '../scripts/router-sim.ts'

after(finish)

const commandIn = (html: string) => /class="cmd"><code>(.*?)<\/code>/s.exec(html)![1]!.replaceAll('&#34;', '"').replaceAll('&#38;', '&')
const parrain = await signup('parrain@exemple.ci')
let routerId = 0
let planId = 0
let vendorId = 0
const router = new RouterSim(url)

test('Lot 1 : tableau de bord enrichi, forfaits lock_mac, tickets diagnostic, clients connectés et PWA', async () => {
  // PWA manifest & service worker
  const mf = await fetch(`${url}/public/manifest.json`)
  assert.equal(mf.status, 200)
  assert.match(await mf.text(), /Wifizone/)
  assert.equal((await fetch(`${url}/public/sw.js`)).status, 200)

  // Tableau de bord 5 étapes + masquage
  let dash = await parrain.go('/app')
  assert.match(dash.text, /Premiers pas/)
  assert.match(dash.text, /0 sur 5/)
  assert.match(dash.text, /Vos ventes en direct/)
  await parrain.go('/app/premiers-pas/masquer', {})
  dash = await parrain.go('/app')
  assert.ok(!dash.text.includes('Premiers pas'))

  // Forfait gratuit + lock_mac
  await parrain.go('/app/forfaits/nouveau', {
    name: 'VIP', price: '1000', duration: '24', unit: '3600',
    speed_preset: 'fast', down: '10', up: '5', devices: '1', lock_mac: '1', online: '1',
  })
  planId = (await one(pool, 'select id from plans where name = $1', 'VIP'))!.id
  const plansPage = await parrain.go('/app/forfaits')
  assert.match(plansPage.text, /Un seul téléphone/)
  assert.match(plansPage.text, /Rapide/)

  // Routeur + liaison + verrouillage MAC simulé
  const rPage = await parrain.go('/app/routeurs/nouveau', { name: 'Site A', place: 'Abidjan', timezone: 'Africa/Abidjan' })
  routerId = (await one(pool, 'select id from routers where name = $1', 'Site A'))!.id
  await router.install(commandIn(rPage.text))
  await router.sync()
  assert.equal(router.profiles.get(`wz${planId}`), '5M/10M 1 lock')

  // Lot de tickets + diagnostic
  await parrain.go('/app/tickets/nouveau', { plan: String(planId), router: String(routerId), qty: '5', length: '7' })
  await router.sync()
  const code = (await one(pool, `select code from tickets where plan_id = $1 limit 1`, planId))!.code as string
  assert.equal(router.login(code, 'AA:BB:CC:DD:EE:01'), true)
  assert.equal(router.login(code, 'AA:BB:CC:DD:EE:02'), false, 'verrouillé sur le premier téléphone')
  await router.sync()

  const tPage = await parrain.go(`/app/tickets?check=${code}`)
  assert.match(tPage.text, /Stock par forfait/)
  assert.match(tPage.text, /En stock/)
  assert.match(tPage.text, /Connectés/)
  assert.match(tPage.text, new RegExp(code))

  // Page globale Clients connectés
  const cc = await parrain.go('/app/clients-connectes')
  assert.match(cc.text, new RegExp(code))
  assert.match(cc.text, /AA:BB:CC:DD:EE:01/)
})

test('Lot 2 : mon crédit, parrainage et vente en ligne mode plateforme', async () => {
  const refPage = await parrain.go('/app/parrainage')
  const refCode = /<strong>(WZ-[A-Z0-9]+)<\/strong>/.exec(refPage.text)?.[1]
  assert.ok(refCode, 'code de parrainage affiché')

  // Inscription filleul via ?ref=
  const filleul = new Browser()
  await filleul.go(`/inscription?ref=${refCode}`, {
    org: 'Cyber Filleul', country: 'CI', name: 'Filleul',
    email: 'filleul@exemple.ci', password: 'motdepasse-long-123', ref: refCode,
  })
  // Recharge du filleul (10 000 F -> 35 j + 2 j bonus filleul, 5 j bonus parrain)
  const parrainOrgBefore = await one(pool, 'select paid_until from orgs where referral_code = $1', refCode)
  await filleul.go('/app/credit/recharger', { pack: 'pack_10000', tier: 'business', provider: 'wave' })
  const refRow = await one(pool, 'select status, referrer_days, referred_days from referrals')
  assert.equal(refRow?.status, 'rewarded')
  assert.equal(refRow?.referrer_days, 5)
  assert.equal(refRow?.referred_days, 2)
  const parrainOrgAfter = await one(pool, 'select paid_until from orgs where referral_code = $1', refCode)
  assert.notEqual(parrainOrgAfter?.paid_until, parrainOrgBefore?.paid_until)

  // Mode plateforme + demande de versement + conversion en crédit
  await parrain.go('/app/en-ligne', { online_mode: 'platform', provider: 'demo', enabled: '1' })
  const orgId = (await one(pool, 'select id from orgs where referral_code = $1', refCode))!.id
  await run(pool, `insert into payments (org_id, router_id, plan_id, provider, live, amount, currency, status, paid_at)
    values ($1, $2, $3, 'demo', false, 10000, 'XOF', 'paid', now())`, orgId, routerId, planId)
  const ol = await parrain.go('/app/en-ligne')
  assert.match(ol.text, /9[\s\u202f\u00a0]000/)
  await parrain.go('/app/en-ligne/retirer', { method: 'wave', phone: '+2250700000000', amount: '2000' })
  assert.equal((await one(pool, 'select count(*)::int n from payout_requests where org_id = $1', orgId))!.n, 1)
  await parrain.go('/app/en-ligne/payer-credit', { amount: '3000' })
  assert.equal((await one(pool, `select count(*)::int n from payout_requests where org_id = $1 and status = 'applied_to_credit'`, orgId))!.n, 1)
})

test('Lot 3 : vendeur (suspension + portail), associés (rôle lecture seule), notifications, exports et journal', async () => {
  await parrain.go('/app/vendeurs/nouveau', { name: 'Moussa', phone: '0701020305', commission: '10' })
  vendorId = (await one(pool, 'select id from vendors where name = $1', 'Moussa'))!.id
  const invV = await parrain.go(`/app/vendeurs/${vendorId}/acces`, { email: 'moussa@exemple.ci' })
  const vTok = /\/invitation\/([\w-]+)/.exec(invV.text)![1]!
  const vendeur = new Browser()
  await vendeur.go(`/invitation/${vTok}`, { phone: '2250701020305', password: 'vendeur-password-123' })
  const vp = await vendeur.go('/vendeur')
  assert.match(vp.text, /Bonjour Moussa/)
  assert.equal((await vendeur.go('/vendeur/tickets')).status, 200)
  assert.equal((await vendeur.go('/vendeur/ventes')).status, 200)
  assert.equal((await vendeur.go('/vendeur/versements')).status, 200)

  // Suspension bloque le portail vendeur
  await parrain.go(`/app/vendeurs/${vendorId}/suspendre`, {})
  assert.equal((await vendeur.go('/vendeur')).status, 403)
  await parrain.go(`/app/vendeurs/${vendorId}/suspendre`, {})

  // Associé lecture seule bloqué en POST
  const invA = await parrain.go('/app/associes/inviter', { name: 'Lecteur', email: 'lecteur@exemple.ci', role: 'viewer' })
  const aTok = /\/invitation\/([\w-]+)/.exec(invA.text)![1]!
  const viewer = new Browser()
  await viewer.go(`/invitation/${aTok}`, { phone: '', password: 'viewer-password-123' })
  assert.equal((await viewer.go('/app')).status, 200)
  const blockedPost = await viewer.go('/app/forfaits/nouveau', { name: 'Interdit', price: '100', duration: '1', unit: '3600', down: '2', up: '1', devices: '1' })
  assert.equal(blockedPost.status, 403)

  // Notifications, exports, journal filtrable
  assert.equal((await parrain.go('/app/notifications')).status, 200)
  await parrain.go('/app/notifications/tout-lire', {})
  assert.equal((await parrain.go('/app/exports')).status, 200)
  for (const [csv, header] of [['tickets.csv', '"Code";"État"'], ['vendeurs.csv', '"Nom";"Téléphone"'], ['versements.csv', '"N°";"Date"'], ['journal.csv', '"Date";"Acteur"']] as const) {
    const res = await parrain.go(`/app/exports/${csv}`)
    assert.equal(res.status, 200, csv)
    assert.ok(res.text.includes(header), `${csv} contains header ${header}`)
  }
  const j = await parrain.go('/app/journal?q=Moussa')
  assert.match(j.text, /Moussa/)
})

test('Lot 4 : comptes clients (sync routeur), services Multi-WAN, réglages avancés, assistance et guides', async () => {
  await parrain.go('/app/comptes-clients/nouveau', {
    username: 'bijou', password: 'secret', plan: String(planId), router: String(routerId),
  })
  await router.sync()
  assert.ok(router.users.has('bijou'), 'compte client synchronisé sur le routeur')
  const acctId = (await one(pool, 'select id from client_accounts where username = $1', 'bijou'))!.id
  await parrain.go(`/app/comptes-clients/${acctId}/recharger`, { plan: String(planId) })
  await parrain.go(`/app/comptes-clients/${acctId}/suspendre`, {})
  await router.sync()
  assert.ok(!router.users.has('bijou'), 'compte suspendu retiré du routeur')

  // Service Multi-WAN
  const mw = await parrain.go('/app/services/multi-wan?wan=3')
  assert.match(mw.text, /3 WAN/)
  await parrain.go('/app/services/commander', { kind: 'multi_wan_3', router_name: 'RB5009', notes: 'Fibre + 2x 4G' })
  assert.equal((await one(pool, `select count(*)::int n from service_orders where kind = 'multi_wan_3'`))!.n, 1)
  const aideSvc = await parrain.go('/app/aide?type=service')
  assert.match(aideSvc.text, /MULTI-WAN/)

  // Réglages avancés & guides
  await parrain.go('/app/reglages/apparence', { theme: 'dark' })
  assert.match((await parrain.go('/app/reglages')).text, /data-theme="dark"/)
  await parrain.go('/app/reglages/notifications', { offline: '1', sale: '1' })
  await parrain.go('/app/reglages/coupures', { label: 'Nuit', range: '02:00-06:00' })
  await parrain.go('/app/reglages/fidelite', { enabled: '1', every: '5', plan_id: String(planId) })
  assert.match((await parrain.go('/app/guides')).text, /MULTI-WAN/)
})

test('UX simplifiée : recherche universelle et onglets contextuels', async () => {
  const code = (await one(pool, `select code from tickets where plan_id = $1 limit 1`, planId))!.code as string
  assert.match((await parrain.go(`/app/recherche?q=${encodeURIComponent(code)}`)).text, new RegExp(code))
  assert.match((await parrain.go('/app/recherche?q=bijou')).text, /bijou/)
  assert.match((await parrain.go('/app/recherche?q=Moussa')).text, /Moussa/)
  assert.match((await parrain.go('/app/recherche?q=Site%20A')).text, /Site A/)

  for (const [path, label] of [
    ['/app/tickets', 'Comptes clients'],
    ['/app/ventes', 'Vente en ligne'],
    ['/app/routeurs', 'Services'],
    ['/app/vendeurs', 'Associés'],
    ['/app/credit', 'Parrainage'],
    ['/app/aide', 'Guides'],
  ] as const) {
    const res = await parrain.go(path)
    assert.equal(res.status, 200, path)
    assert.match(res.text, /class="section-tabs"/, `${path} has contextual tabs`)
    assert.ok(res.text.includes(label), `${path} shows tab ${label}`)
  }

  assert.match((await parrain.go('/app/tickets/nouveau')).text, /data-set-input="qty"/)
})
