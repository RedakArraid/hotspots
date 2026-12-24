import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { app, Browser, finish, mails, many, others, one, pawa, pool, run, signup, telegram, tx, url } from './env.ts'
import { RouterSim } from '../scripts/router-sim.ts'

const { detectOffline } = await import('../src/agent.ts')
const { recheckPayments } = await import('../src/payments.ts')
const { flushOutbox } = await import('../src/telegram.ts')
const { totpAt } = await import('../src/crypto.ts')
after(finish)

const MAC = '6C:3B:6B:00:00:01'
const awa = await signup('awa@exemple.ci')
const router = new RouterSim(url)
let routerId = 0
let planId = 0
let vendorId = 0
const code = async (where: string) => (await one(pool, `select code from tickets where ${where} order by id limit 1`))!.code as string
const debt = async () => {
  const { VENDOR_TOTALS } = await import('../src/tickets.ts')
  return (await one(pool, `${VENDOR_TOTALS} where v.id = $1`, vendorId))!.debt
}
const commandIn = (html: string) => /class="cmd"><code>(.*?)<\/code>/s.exec(html)![1]!.replaceAll('&#34;', '"').replaceAll('&#38;', '&')

test('forfait, routeur et liaison', async () => {
  let r = await awa.go('/app/forfaits/nouveau', { name: 'Journée', price: '500', duration: '24', unit: '3600', down: '5', up: '2', devices: '1', online: '1' })
  assert.match(r.text, /Journée/)
  planId = (await one(pool, 'select id from plans'))!.id
  r = await awa.go('/app/routeurs/nouveau', { name: 'Carrefour', place: 'Yopougon', timezone: 'Africa/Abidjan' })
  const command = commandIn(r.text)
  routerId = (await one(pool, 'select id from routers'))!.id
  await router.install(command)
  await assert.rejects(new RouterSim(url).install(command), /deja servi/, 'la ligne ne sert qu’une fois')
  await router.sync()
  assert.equal(router.profiles.get(`wz${planId}`), '2M/5M 1')
  assert.equal(router.pages, 1)
  assert.match((await awa.go(`/app/routeurs/${routerId}`)).text, /En ligne/)
})

test('un lot de 1 000 tickets arrive en entier sur le routeur, même si une réponse se perd', async () => {
  vendorId = Number(/vendeurs\/(\d+)/.exec((await awa.go('/app/vendeurs/nouveau', { name: 'Koffi', phone: '07 01 02 03 04', commission: '10' })).url)![1])
  assert.equal((await one(pool, 'select phone from vendors'))!.phone, '2250701020304')
  const r = await awa.go('/app/tickets/nouveau', { plan: String(planId), router: String(routerId), vendor: String(vendorId), qty: '1000', length: '7' })
  assert.match(r.text, /encore en route/)
  router.dropNext = true
  await router.sync()
  assert.equal((await one(pool, 'select count(*) n from tickets where synced_at is not null'))!.n, 0, 'rien n’est confirmé sans accusé')
  await router.sync()
  assert.equal(router.users.size, 1000)
  assert.equal((await one(pool, 'select count(*) n from tickets where synced_at is null'))!.n, 0)
})

test('la vente et la dette naissent à la première connexion', async () => {
  const c = await code(`status = 'new'`)
  assert.equal(await debt(), 0)
  assert.ok(router.login(c, MAC))
  await router.sync()
  assert.equal(await debt(), 450, '500 F moins 10 %')
  await router.sync()
  assert.equal((await one(pool, 'select count(*) n from sales'))!.n, 1, 'une seule vente par ticket')
  const page = await awa.go(`/app/routeurs/${routerId}`)
  assert.ok(page.text.includes(c) && page.text.includes(MAC))
  const paid = await awa.go(`/app/vendeurs/${vendorId}/encaisser`, { amount: '200', note: 'Espèces' })
  assert.match(paid.text, /Reste à payer<\/dt><dd>250/)
  assert.equal(await debt(), 250)
  const pay = (await one(pool, 'select id from vendor_payments'))!.id
  await awa.go(`/app/vendeurs/${vendorId}/versements/${pay}/annuler`, {})
  assert.equal(await debt(), 450)
})

test('un ticket expire sur le routeur sans la plateforme, puis elle l’apprend', async () => {
  const c = await code(`status = 'active'`)
  router.shift = 86400 + 5
  router.tick()
  assert.equal(router.login(c, MAC), false, 'coupé sans aucun échange')
  router.shift = 0
  await router.sync()
  assert.equal((await one(pool, 'select status from tickets where code = $1', c))!.status, 'expired')
  assert.ok(!router.users.has(c), 'retiré du routeur une fois signalé')
})

test('suppression par lots : jamais un ticket utilisé', async () => {
  const used = await code(`status = 'new'`)
  router.login(used, MAC)
  const rows = await many(pool, `select id, code from tickets where status = 'new' order by id limit 3`)
  const r = await awa.go('/app/tickets/supprimer', { ids: rows.map((t) => String(t.id)) })
  assert.match(r.text, /3 tickets supprimés/)
  await router.sync()
  assert.ok(!router.users.has(rows[1]!.code))
  const t = (await one(pool, 'select status, (select count(*) from sales s where s.ticket_id = t.id) sold from tickets t where code = $1', used))!
  assert.deepEqual([t.status, t.sold], ['active', 1], 'déjà vendu sur place : la vente est gardée')
})

test('déconnecter, bloquer, couper, redémarrer', async () => {
  const c = await code(`status = 'active'`)
  await awa.go(`/app/routeurs/${routerId}/deconnecter`, { code: c })
  await router.sync()
  assert.equal(router.active.size, 0)
  await awa.go('/app/routeurs/appareils', { mac: '6c-3b-6b-00-00-01', note: '' })
  await router.sync()
  assert.equal(router.login(c, MAC), false)
  const blocked = (await one(pool, 'select id from devices'))!.id
  await awa.go(`/app/routeurs/appareils/${blocked}/debloquer`, {})
  await router.sync()
  assert.ok(router.login(c, MAC))
  const t = (await one(pool, 'select id from tickets where code = $1', c))!
  await awa.go(`/app/tickets/${t.id}/couper`, {})
  await router.sync()
  await router.sync()
  assert.ok(!router.users.has(c))
  await awa.go(`/app/routeurs/${routerId}/redemarrer`, {})
  await router.sync()
  await router.sync()
  assert.equal(router.reboots, 1, 'pas de redémarrage en boucle')
})

test('un routeur remis à zéro retrouve ses tickets et le temps restant', async () => {
  const c = await code(`status = 'new'`)
  router.login(c, MAC)
  await router.sync()
  const end = (await one(pool, 'select extract(epoch from expires_at)::bigint e from tickets where code = $1', c))!.e
  const before = router.users.size
  const fresh = new RouterSim(url)
  await fresh.install(commandIn((await awa.go(`/app/routeurs/${routerId}/relier`)).text))
  await assert.rejects(router.sync(), /401/, 'l’ancien accès est coupé')
  await fresh.sync()
  assert.equal(fresh.users.size, before)
  assert.equal(Number(fresh.users.get(c)!.comment.slice(5, 15)), end)
  Object.assign(router, { token: fresh.token, users: fresh.users, profiles: fresh.profiles, active: fresh.active, batch: fresh.batch })
})

test('alertes Telegram : liaison, coupure et retour', async () => {
  const org = (await one(pool, 'select id from orgs'))!
  await run(pool, `update orgs set telegram_chat_id = '42' where id = $1`, org.id)
  await run(pool, `update routers set last_seen = now() - interval '10 minutes'`)
  await tx((db) => detectOffline(db, 180))
  await flushOutbox()
  assert.match(telegram.sent.at(-1)!.text, /Carrefour ne répond plus depuis 10 min/)
  router.uptime = 90
  await router.sync()
  await flushOutbox()
  assert.match(telegram.sent.at(-1)!.text, /est revenu en ligne après 10 min.*coupure de courant probable/)
})

test('achat en ligne : le code n’est donné qu’après confirmation du prestataire', async () => {
  let r = await awa.go('/app/en-ligne', { provider: 'pawapay', live: '0', token: 'fausse', enabled: '1' })
  assert.match(r.text, /refuse cette clé/)
  await awa.go('/app/en-ligne', { provider: 'pawapay', live: '0', token: 'cle-valable', enabled: '1' })
  const org = (await one(pool, 'select * from orgs'))!
  const acc = (await one(pool, 'select * from pay_accounts'))!
  assert.ok(acc.enabled && !acc.pay_token_enc.includes('cle-valable'))
  const slug = (await one(pool, 'select slug from routers where id = $1', routerId))!.slug
  const client = new Browser()
  r = await client.go(`/p/${slug}?mac=${MAC}`)
  assert.match(r.text, /500 F/)
  r = await client.go(`/p/${slug}/acheter`, { plan: String(planId), mac: MAC })
  assert.match(r.url, /^https:\/\/sandbox\.paywith/)
  const sent = pawa.pages.at(-1)
  assert.deepEqual([sent.amountDetails, sent.country], [{ amount: '500', currency: 'XOF' }, 'CIV'])
  const id = sent.depositId

  // Une fausse notification ne donne rien.
  const callback = (body: object) => fetch(`${url}/notifications/${org.webhook_key}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  await callback({ depositId: id, status: 'COMPLETED', amount: '500' })
  assert.equal((await one(pool, 'select count(*) n from tickets where payment_id is not null'))!.n, 0)

  const deposit = { depositId: id, status: 'COMPLETED', amount: '500.00', currency: 'XOF', payer: { accountDetails: { phoneNumber: '2250701021234' } }, providerTransactionId: 'T1' }
  pawa.deposits.set(id, { ...deposit, amount: '5' })
  await callback({ depositId: id })
  assert.equal((await one(pool, 'select status from payments where id = $1', id))!.status, 'review', 'montant différent')

  pawa.deposits.set(id, deposit)
  await Promise.all([callback({ depositId: id }), callback({ depositId: id }), callback({ depositId: id })])
  assert.equal((await one(pool, 'select count(*) n from tickets where payment_id = $1', id))!.n, 1, 'un seul ticket')
  r = await client.go(`/achat/${id}`)
  assert.match(r.text, /Activation du code/)
  await router.sync()
  r = await client.go(`/achat/${id}`)
  const c = await code(`payment_id = '${id}'`)
  assert.ok(r.text.includes(`http://wifizone.lan/login?wz=${c}`))
  assert.ok(router.login(c, MAC))
  await router.sync()
  assert.equal((await one(pool, `select count(*) n from sales where channel = 'online'`))!.n, 1)

  assert.match((await client.go(`/p/${slug}/retrouver`, { mac: MAC, last4: '1234' })).text, new RegExp(c))
  assert.equal((await client.go(`/p/${slug}/retrouver`, { mac: MAC, last4: '9999' })).status, 404)
})

test('plusieurs prestataires : le client choisit, chaque paiement est vérifié chez le bon', async () => {
  assert.match((await awa.go('/app/en-ligne', { provider: 'paystack', live: '0', token: 'sk_live_x', enabled: '1' })).text, /refuse cette clé/)
  await awa.go('/app/en-ligne', { provider: 'paystack', live: '0', token: 'sk_test_ok', enabled: '1', label: 'Wave' })
  await awa.go('/app/en-ligne', { provider: 'fedapay', live: '0', token: 'cle-valable', enabled: '1', label: 'Celtiis' })
  assert.match((await awa.go('/app/en-ligne', { provider: 'fedapay', live: '1', token: 'cle-valable', enabled: '1' })).text, /autre mode/)
  const slug = (await one(pool, 'select slug from routers where id = $1', routerId))!.slug
  const key = (await one(pool, 'select webhook_key k from orgs order by id'))!.k
  const post = (body: object) => fetch(`${url}/notifications/${key}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const c = new Browser()
  assert.match((await c.go(`/p/${slug}/acheter`, { plan: String(planId), mac: MAC })).text, /Comment voulez-vous payer.*Wave.*Celtiis/s)
  for (const pay of ['paystack', 'fedapay']) {
    assert.match((await c.go(`/p/${slug}/acheter`, { plan: String(planId), mac: MAC, pay })).url, /^https:\/\/checkout\.exemple/)
    const p = (await one(pool, 'select * from payments where provider = $1', pay))!
    const t = others.get(p.id)
    assert.equal(t.amount, pay === 'paystack' ? 50000 : 500)
    const notice = pay === 'paystack' ? { event: 'charge.success', data: { reference: p.id } } : { name: 'transaction.approved', entity: { merchant_reference: p.id } }
    await post(notice)
    assert.equal((await one(pool, 'select status from payments where id = $1', p.id))!.status, 'pending', 'une notification seule ne donne rien')
    t.status = pay === 'paystack' ? 'success' : 'approved'
    await post(notice)
    assert.equal((await one(pool, 'select status from payments where id = $1', p.id))!.status, 'paid')
    await awa.go('/app/en-ligne', { provider: pay, live: '0', enabled: '' })
  }
})

test('paiement dont la notification se perd, prestataire en panne, page abandonnée', async () => {
  const slug = (await one(pool, 'select slug from routers where id = $1', routerId))!.slug
  // Une centaine de clients derrière la même adresse internet, chacun avec son appareil.
  const crowd = await Promise.all(Array.from({ length: 60 }, (_, i) => new Browser().go(`/p/${slug}/acheter`, { plan: '0', mac: `02:00:00:00:99:${i.toString(16).padStart(2, '0')}` })))
  assert.ok(crowd.every((x) => x.status !== 429))
  const buy = async () => { await new Browser().go(`/p/${slug}/acheter`, { plan: String(planId), mac: '' }); return pawa.pages.at(-1).depositId as string }
  const [lost, left] = [await buy(), await buy()]
  pawa.deposits.set(lost, { depositId: lost, status: 'COMPLETED', amount: '500', currency: 'XOF' })
  await run(pool, `update payments set created_at = now() - interval '25 minutes' where id = any($1::uuid[])`, [lost, left])
  pawa.down = true
  await recheckPayments()
  assert.equal((await one(pool, 'select status from payments where id = $1', left))!.status, 'pending', 'une panne ne conclut rien')
  assert.equal((await new Browser().go(`/achat/${left}`)).status, 200)
  assert.match((await new Browser().go(`/p/${slug}/acheter`, { plan: String(planId), mac: '' })).text, /Aucun montant n’a été débité/)
  pawa.down = false
  await run(pool, `update payments set checked_at = now() - interval '2 hours'`)
  await recheckPayments()
  assert.equal((await one(pool, 'select status from payments where id = $1', lost))!.status, 'paid')
  assert.equal((await one(pool, 'select status from payments where id = $1', left))!.status, 'abandoned')
})

test('code valable partout : une seule fin, sur tous les routeurs', async () => {
  const r = await awa.go('/app/routeurs/nouveau', { name: 'Marché', place: '', timezone: 'Africa/Abidjan' })
  const second = new RouterSim(url)
  await second.install(commandIn(r.text))
  await second.sync()
  await awa.go('/app/tickets/nouveau', { plan: String(planId), router: 'tous', vendor: '', qty: '3', length: '8', digits: '1', prefix: 'VIP', name: 'Partout' })
  const [a, b] = await many(pool, `select id, code from tickets where everywhere order by id`)
  assert.match(a!.code, /^vip[2-9]{8}$/)
  await router.sync()
  assert.equal((await one(pool, 'select synced_at from tickets where id = $1', a!.id))!.synced_at, null, 'attend le second routeur')
  await second.sync()
  assert.ok((await one(pool, 'select synced_at from tickets where id = $1', a!.id))!.synced_at)
  assert.ok(second.login(a!.code, MAC))
  await second.sync()
  await router.sync()
  const t = (await one(pool, 'select *, extract(epoch from expires_at)::bigint e from tickets where id = $1', a!.id))!
  assert.equal(t.router_id, (await one(pool, `select id from routers where name = 'Marché'`))!.id, 'la vente va au routeur utilisé')
  assert.equal(Number(router.users.get(a!.code)!.comment.slice(5, 15)), t.e)
  // Commencé sur les deux pendant une coupure : la première fin annoncée s'impose.
  second.shift = 7200
  second.login(b!.code, MAC); second.shift = 0; router.login(b!.code, MAC)
  await router.sync(); await second.sync(); await second.sync()
  assert.equal(second.users.get(b!.code)!.comment.slice(5, 15), router.users.get(b!.code)!.comment.slice(5, 15))
  await awa.go(`/app/tickets/${a!.id}/couper`, {})
  for (const x of [router, second, router, second]) await x.sync()
  assert.ok(!router.users.has(a!.code) && !second.users.has(a!.code))
  await awa.go(`/app/routeurs/${t.router_id}/retirer`, {})
  assert.equal((await one(pool, `select count(*) n from tickets where everywhere and status = 'new' and router_id = $1`, routerId))!.n, 1)
})

test('ticket réservé à un téléphone, suspendu, retrouvé par adresse MAC', async () => {
  const other = '6C:3B:6B:00:00:02'
  await awa.go('/app/forfaits/nouveau', { name: 'Un seul', price: '300', duration: '1', unit: '3600', down: '5', up: '2', devices: '3', lock: '1' })
  const plan = (await one(pool, `select id, devices from plans where name = 'Un seul'`))!
  assert.equal(plan.devices, 1)
  const made = await awa.go('/app/tickets/nouveau', { plan: String(plan.id), router: String(routerId), vendor: '', qty: '1', length: '7' })
  await router.sync()
  const t = (await one(pool, 'select id, code from tickets where plan_id = $1', plan.id))!
  await awa.go(`${made.url}/suspendre`, { on: '1' })
  await router.sync()
  assert.equal(router.login(t.code, MAC), false)
  await awa.go(`/app/tickets/${t.id}/suspendre`, { on: '0' })
  await router.sync()
  assert.ok(router.login(t.code, MAC))
  assert.equal(router.login(t.code, other), false)
  await router.sync()
  assert.match((await awa.go('/app/tickets?q=6c-3b-6b')).text, new RegExp(t.code))
  await awa.go(`/app/tickets/${t.id}/liberer`, {})
  await router.sync()
  assert.ok(router.login(t.code, other))
  assert.match((await awa.go(`/app/tickets/${t.id}`)).text, /wa\.me/)
})

test('vendeur : accès, vente depuis son téléphone, limites et suspension', async () => {
  const link = (html: string) => /\/vendeur\/acces\/[\w-]+/.exec(html)![0]
  const path = link((await awa.go(`/app/vendeurs/${vendorId}/acces`, {})).text)
  const koffi = new Browser()
  assert.equal((await koffi.go(path, { password: 'court' })).status, 400)
  assert.equal((await koffi.go(path, { password: 'secret-koffi' })).url, '/vendeur')
  assert.equal((await new Browser().go(path)).status, 404, 'le lien ne sert qu’une fois')
  assert.equal((await koffi.go('/app/tickets')).url, '/connexion', 'aucun accès au compte du gérant')
  const other = new Browser()
  assert.equal((await other.go('/vendeur/connexion', { country: 'CI', phone: '0701020304', password: 'faux-motdepasse' })).status, 401)
  assert.equal((await other.go('/vendeur/connexion', { country: 'CI', phone: '0701020304', password: 'secret-koffi' })).url, '/vendeur')

  let r = await koffi.go('/vendeur/vendre', { plan: String(planId), router: String(routerId), price: '500' })
  const id = Number(/tickets\/(\d+)/.exec(r.url)![1])
  assert.match(r.text, /Envoyer par WhatsApp/)
  const before = await debt()
  assert.ok(router.login((await one(pool, 'select code from tickets where id = $1', id))!.code, MAC))
  await router.sync()
  assert.equal(await debt(), before + 450)
  assert.match((await koffi.go('/vendeur/ventes')).text, /Aujourd’hui/)

  const create = () => koffi.go('/vendeur/creer', { plan: String(planId), router: String(routerId) })
  assert.equal((await create()).status, 403)
  await awa.go(`/app/vendeurs/${vendorId}/droits`, { can: '1', daily: '1', credit: '' })
  r = await create()
  assert.match(r.text, /Activation sur le Wi-Fi/)
  await router.sync()
  assert.match((await koffi.go(r.url)).text, /Ticket à remettre/)
  assert.match((await create()).text, /limite de 1 ticket/)
  await awa.go(`/app/vendeurs/${vendorId}/droits`, { can: '1', daily: '', credit: '1000' })
  assert.match((await create()).text, /plafond de 1.000 F/)

  const foreign = (await one(pool, 'select id from tickets where vendor_id is null'))!.id
  assert.equal((await koffi.go(`/vendeur/tickets/${foreign}`)).status, 404)
  await awa.go(`/app/vendeurs/${vendorId}/suspendre`, { on: '1' })
  assert.equal((await koffi.go('/vendeur')).url, '/vendeur/connexion')
  await awa.go(`/app/vendeurs/${vendorId}/suspendre`, { on: '0' })
})

test('import MikhMon : profils, codes, mots de passe et tickets en cours', async () => {
  const { expiryIn, rosSeconds, mikhmonMeta } = await import('../src/mikhmon.ts')
  assert.deepEqual([rosSeconds('1d'), rosSeconds('4w2d'), rosSeconds('1d02:30:00')], [86400, 2592000, 95400])
  assert.deepEqual(mikhmonMeta(',rem,1000,7d,1500,,Enable,'), { price: 1500, seconds: 604800, lock: true })
  assert.equal(expiryIn('mar/20/2027 16:05:11'), '2027-03-20 16:05:11')
  router.foreignProfiles.set('1JOUR', { rate: '1M/3M', shared: 1, meta: ',rem,200,1d,0,,Disable,' })
  const end = new Date(Date.now() + 3600000).toISOString().slice(0, 19).replace('T', ' ')
  for (let i = 0; i < 230; i++) router.foreign.set(`Vc${1000 + i}`, { password: i ? `Vc${1000 + i}` : 'secret', profile: '1JOUR', comment: 'vc-123-12.24.26-lot' })
  router.foreign.set('encours', { password: 'encours', profile: '1JOUR', uptime: 600, comment: end })
  router.foreign.set('fini', { password: 'fini', profile: '1JOUR', uptime: 600, comment: '' })
  await awa.go(`/app/routeurs/${routerId}/importer/lire`, {})
  await router.sync(); await router.sync()
  const r = await awa.go(`/app/routeurs/${routerId}/importer`)
  assert.match(r.text, /230 tickets pas encore utilisés, 1 en cours, 1 laissé/)
  const salesBefore = (await one(pool, 'select count(*) n from sales'))!.n
  const done = await awa.go(`/app/routeurs/${routerId}/importer`, { count: '1', profile0: '1JOUR', take0: '1', name0: '1 jour', price0: '200', duration0: '1', unit0: '86400' })
  assert.match(done.text, /231 tickets importés, dont 1 en cours/)
  await router.sync()
  assert.deepEqual([router.users.get('Vc1000')!.password, router.users.get('Vc1000')!.comment], ['secret', 'wz,N,86400'])
  assert.match(router.users.get('encours')!.comment, /^wz,R,/)
  assert.ok(router.login('Vc1001', MAC))
  await router.sync()
  assert.equal((await one(pool, 'select count(*) n from sales'))!.n, salesBefore + 1, 'seul le nouveau est une vente')
})

test('installation guidée du hotspot et appareil toujours autorisé', async () => {
  const made = await awa.go('/app/routeurs/nouveau', { name: 'Neuf', place: '', timezone: 'Africa/Abidjan' })
  const id = /routeurs\/(\d+)/.exec(made.url)![1]
  const r = await awa.go(`/app/routeurs/${id}/hotspot`, { ports: ['ether3', 'ether99'], ssid: 'WIFI ZONE' })
  const script = await (await fetch(/url="([^"]+)"/.exec(commandIn(r.text))![1]!)).text()
  assert.ok(script.includes(':local ports {"ether3"}') && script.includes(':local ssid "WIFI ZONE"') && script.includes('wz-agent'))
  assert.equal((await awa.go(`/app/routeurs/${id}/hotspot`, { ssid: 'x"; /system/reset' })).status, 400)
  await awa.go('/app/routeurs/appareils', { mac: '02:00:00:00:00:09', note: 'Caisse', allowed: '1' })
  await router.sync()
  assert.ok(router.allowed.has('02:00:00:00:00:09'))
})

test('temps rendu après une coupure, une seule fois, et alerte de décrochages', async () => {
  const c = await code(`status = 'new' and router_id = ${routerId} and not everywhere and not suspended`)
  router.login(c, MAC)
  await router.sync()
  const endOf = async () => (await one(pool, 'select extract(epoch from expires_at)::bigint e, status from tickets where code = $1', c))!
  // Terminé pendant une coupure d'une heure, commencée 20 minutes avant sa fin.
  await run(pool, `update tickets set activated_at = now() - interval '3 hours', expires_at = now() - interval '40 minutes', status = 'expired' where code = $1`, c)
  router.users.delete(c)
  const { giveBack } = await import('../src/credit.ts')
  const row = (await one(pool, 'select * from routers where id = $1', routerId))!
  const e = (await one(pool, `insert into router_events (router_id, kind, gap_s) values ($1, 'online', 3600) returning id`, routerId))!.id
  const page = await awa.go(`/app/routeurs/${routerId}/rendre`, { event: String(e) })
  assert.match(page.text, /prolongé/)
  const t = await endOf()
  assert.equal(t.status, 'active')
  assert.ok(Math.abs(t.e - Date.now() / 1000 - 1200) < 5, '20 minutes perdues, 20 minutes rendues')
  assert.equal(await tx((db) => giveBack(db, row, e, 'x')), null, 'une seule fois')
  await router.sync()
  assert.ok(router.login(c, MAC), 'le ticket est recréé sur le routeur')

  await run(pool, 'delete from router_events; ')
  for (let i = 0; i < 4; i++) { router.uptime = 30; await run(pool, `update routers set last_seen = now() - interval '30 seconds', uptime_s = 90000 where id = $1`, routerId); await router.sync() }
  await flushOutbox()
  assert.equal(telegram.sent.filter((m: any) => /décroché ou redémarré/.test(m.text)).length, 1)
})

test('client régulier : identifiant permanent, recharges et relance', async () => {
  const r = await awa.go('/app/clients/nouveau', { name: 'Mariam', phone: '0700000001', plan: String(planId), router: String(routerId), code: 'mariam', password: 'Secret1' })
  assert.match(r.text, /Pas encore connecté/)
  assert.match((await awa.go('/app/clients/nouveau', { name: 'X', plan: String(planId), router: String(routerId), code: 'mariam' })).text, /déjà pris/)
  await router.sync()
  assert.equal(router.users.get('mariam')!.password, 'Secret1')
  assert.ok(router.login('mariam', MAC))
  await router.sync()
  const row = async () => (await one(pool, `select id, status, extract(epoch from expires_at)::bigint e, (select count(*) from sales s where s.ticket_id = t.id) sold from tickets t where code = 'mariam'`))!
  const before = await row()
  await awa.go(`${r.url}/recharger`, { plan: String(planId) })
  assert.deepEqual([(await row()).e - before.e, (await row()).sold], [86400, 2], 'la durée s’ajoute')
  await router.sync()
  assert.equal(Number(router.users.get('mariam')!.comment.slice(5, 15)), (await row()).e)
  router.shift = 3 * 86400
  router.tick(); router.shift = 0
  await run(pool, `update tickets set expires_at = now() - interval '2 days' where code = 'mariam'`)
  await router.sync()
  assert.equal((await row()).status, 'expired')
  assert.match((await awa.go('/app/clients')).text, /À relancer.*Mariam.*wa\.me/s)
  await awa.go(`${r.url}/recharger`, { plan: String(planId) })
  await router.sync()
  assert.ok(router.login('mariam', MAC), 'le même identifiant repart')
  await router.sync()
  assert.match((await awa.go('/app/connectes?tri=donnees&q=mariam')).text, /1 clients? en ligne|en ligne.*mariam/s)
  assert.match((await awa.go('/app/connectes')).text, /Plus gros consommateurs.*\d+ Mo/s)
})

test('forfait sans limite de temps, retiré puis remis en vente', async () => {
  await awa.go('/app/forfaits/nouveau', { name: 'Volume', price: '1000', duration: '', unit: '315360000', down: '5', up: '2', devices: '1', quota: '2000' })
  const p = (await one(pool, `select id, duration_s from plans where name = 'Volume'`))!
  assert.equal(p.duration_s, 315360000)
  await awa.go('/app/tickets/nouveau', { plan: String(p.id), router: String(routerId), vendor: '', qty: '1', length: '7' })
  await router.sync()
  const t = (await one(pool, 'select id, code from tickets where plan_id = $1', p.id))!
  router.login(t.code, MAC); await router.sync()
  assert.match((await awa.go(`/app/tickets/${t.id}`)).text, /<dt>Fin<\/dt><dd>Sans limite/)
  await awa.go(`/app/forfaits/${p.id}/archiver`, {})
  assert.match((await awa.go('/app/forfaits')).text, /Forfaits retirés \(1\)/)
  await awa.go(`/app/forfaits/${p.id}/reactiver`, {})
  assert.equal((await one(pool, 'select archived_at a from plans where id = $1', p.id))!.a, null)
})

test('associés : invitation, rôles et routeurs visibles', async () => {
  const second = (await one(pool, `select id from routers where name = 'Neuf'`))!.id
  const join = async (email: string, form: Record<string, string | string[]>) => {
    const r = await awa.go('/app/associes', { email, ...form })
    const b = new Browser()
    await b.go(/\/invitation\/[\w-]+/.exec(r.text)![0], { name: 'Test', password: 'motdepasse-solide' })
    return b
  }
  const limited = await join('gestion@exemple.ci', { role: 'manager', routers: String(second) })
  for (const path of [`/app/routeurs/${routerId}`, `/app/tickets/${(await one(pool, 'select id from tickets where router_id = $1', routerId))!.id}`]) assert.equal((await limited.go(path)).status, 404, path)
  for (const path of ['/app/vendeurs', '/app/journal', '/app/associes', '/app/abonnement', '/app/en-ligne', '/app/reglages']) assert.equal((await limited.go(path)).status, 403, path)
  assert.match((await limited.go('/app/ventes?du=2020-01-01')).text, /Aucune vente/)
  assert.equal((await limited.go('/app/tickets/nouveau', { plan: String(planId), router: 'tous', vendor: '', qty: '1', length: '7' })).status, 400)
  const kept = (await one(pool, `select id from tickets where status = 'new' and router_id = $1`, routerId))!.id
  await limited.go('/app/tickets/supprimer', { ids: [String(kept)] })
  assert.equal((await one(pool, 'select status from tickets where id = $1', kept))!.status, 'new')
  const reader = await join('lecture@exemple.ci', { role: 'reader' })
  assert.equal((await reader.go('/app/ventes')).status, 200)
  assert.equal((await reader.go(`/app/routeurs/${routerId}/relier`)).status, 403)
  assert.equal((await reader.go(`/app/routeurs/${routerId}/redemarrer`, {})).status, 403)
  const tech = await join('tech@exemple.ci', { role: 'tech' })
  assert.equal((await tech.go('/app')).url, '/app/routeurs')
  assert.equal((await tech.go('/app/ventes')).status, 403)
  const techId = (await one(pool, `select id from users where email = 'tech@exemple.ci'`))!.id
  await awa.go(`/app/associes/${techId}/retirer`, {})
  assert.equal((await tech.go('/app/routeurs')).url, '/connexion')
})

test('pages publiques et démonstration en lecture seule', async () => {
  const b = new Browser()
  assert.match((await b.go('/')).text, /0 % de commission/)
  await run(pool, `insert into prices (currency, per_router, free_months) values ('XOF', 4000, 2) on conflict (currency) do update set per_router = 4000, free_months = 2`)
  assert.match((await b.go('/tarifs?pays=BJ&routeurs=3')).text, /12.000 F.*120.000 F/s)
  const { demoTick } = await import('../src/demo.ts')
  assert.match((await b.go('/demo')).text, /Démonstration/)
  await demoTick()
  for (const path of ['/app/tickets', '/app/vendeurs', '/app/ventes', '/app/routeurs', '/app/forfaits']) assert.equal((await b.go(path)).status, 200, path)
  assert.equal((await b.go('/app/forfaits/nouveau', { name: 'x' })).status, 403)
  await new Browser().go('/demo')
  assert.equal((await one(pool, 'select count(*) n from orgs where demo'))!.n, 1)
})

test('page de connexion : éditeur, aperçu, versions', async () => {
  const look = { title: 'Chez Awa', notice: 'Promo $(mac)', bg: '#101010', button: '#ffffff', plans: '1', logo: '' }
  assert.equal((await awa.go('/app/page-connexion', { ...look, bg: 'red;}' })).status, 400)
  assert.equal((await awa.go('/app/page-connexion', { ...look, logo: 'data:image/svg+xml;base64,AAAA' })).status, 400)
  assert.match((await awa.go('/app/page-connexion/apercu', look)).text, /Chez Awa.*Journée/s)
  const pages = router.pages
  await awa.go('/app/page-connexion', look)
  await router.sync()
  assert.equal(router.pages, pages + 1)
  const get = async () => (await fetch(`${url}/agent/login.html`, { headers: { 'x-router-token': router.token } })).text()
  assert.ok((await get()).includes('background:#101010') && (await get()).includes('Promo &#36;(mac)'))
  await awa.go('/app/page-connexion', { ...look, title: 'Deux' })
  const old = (await one(pool, 'select min(id) id from page_versions'))!.id
  await awa.go(`/app/page-connexion/versions/${old}`, {})
  assert.match(await get(), /<title>Chez Awa/)
})

test('alertes, diagnostic, actions groupées, nouvel appareil, journal filtré', async () => {
  await new Browser().go('/connexion', { email: 'awa@exemple.ci', password: 'motdepasse-solide', code: '' })
  assert.match((await awa.go('/app')).text, /class="count"/)
  assert.match((await awa.go('/app/alertes')).text, /nouvel appareil/)
  assert.doesNotMatch((await awa.go('/app')).text, /class="count"/)
  assert.match((await awa.go(`/app/routeurs/${routerId}/diagnostic`)).text, /Le routeur répond/)
  const before = router.reboots
  await awa.go('/app/routeurs/groupe', { ids: [String(routerId)], op: 'R' })
  await router.sync()
  assert.equal(router.reboots, before + 1)
  router.uptime = 5000
  assert.match((await awa.go('/app/journal?q=redémarrage')).text, /Redémarrage demandé/)
  assert.doesNotMatch((await awa.go('/app/journal?q=redémarrage')).text, /Compte créé/)
  assert.equal((await awa.go('/app/guides')).status, 200)
})

test('cloisonnement entre comptes', async () => {
  const other = await signup('benin@exemple.bj', 'BJ', 'Zone Bénin')
  const batch = (await one(pool, 'select min(id) id from batches'))!.id
  const ticket = (await one(pool, `select id from tickets where status = 'new'`))!.id
  for (const path of [`/app/routeurs/${routerId}`, `/app/forfaits/${planId}`, `/app/vendeurs/${vendorId}`, `/app/tickets/lots/${batch}`, `/app/tickets/lots/${batch}/imprimer`, '/equipe']) {
    assert.equal((await other.go(path)).status, 404, path)
  }
  await other.go('/app/tickets/supprimer', { ids: [String(ticket)] })
  assert.equal((await one(pool, 'select status from tickets where id = $1', ticket))!.status, 'new')
  assert.equal((await other.go('/app/tickets/nouveau', { plan: String(planId), router: String(routerId), vendor: '', qty: '1', length: '7' })).status, 404)
})

test('sécurité : autre origine, texte piégé, double vérification, journal', async () => {
  assert.equal((await awa.go('/app/reglages/telegram/arreter', {}, 'https://pirate.example')).status, 403)
  await awa.go('/app/reglages', { name: '<script>alert(1)</script> $(mac)', phone: '', message: '', timezone: 'Africa/Abidjan' })
  const page = await (await fetch(`${url}/agent/login.html`, { headers: { 'x-router-token': router.token } })).text()
  assert.ok(!page.includes('<script>alert') && !page.includes('</b>$(mac)') && page.includes('&#36;(mac)'))
  assert.ok(page.includes('$(link-login-only)') && page.includes('hexMD5'))
  assert.equal((await fetch(`${url}/agent/login.html`)).status, 401)

  const key = /<code>([A-Z2-7 ]+)<\/code>/.exec((await awa.go('/app/profil')).text)![1]!.replaceAll(' ', '')
  const step = Math.floor(Date.now() / 30000)
  await awa.go('/app/profil/double', { code: totpAt(key, step) })
  const login = (c: string) => new Browser().go('/connexion', { email: 'awa@exemple.ci', password: 'motdepasse-solide', code: c })
  assert.equal((await login('')).status, 401)
  assert.equal((await login(totpAt(key, step))).status, 401, 'un code ne sert qu’une fois')
  assert.equal((await login(totpAt(key, step + 1))).url, '/app')

  await assert.rejects(pool.query('delete from audit'), /journal/)
  assert.match((await awa.go('/app/journal')).text, /Double vérification activée/)
})

test('abonnement terminé : plus de création, mais les tickets vivent', async () => {
  await run(pool, `update orgs set paid_until = current_date - 1 where name like '%script%'`)
  const r = await awa.go('/app/tickets/nouveau', { plan: String(planId), router: String(routerId), vendor: '', qty: '1', length: '7' })
  assert.equal(r.status, 403)
  await router.sync()
  assert.equal((await awa.go('/app/tickets')).status, 200)
  const slug = (await one(pool, 'select slug from routers where id = $1', routerId))!.slug
  assert.doesNotMatch((await new Browser().go(`/p/${slug}?mac=${MAC}`)).text, /Choisissez votre ticket/)
  const n = pawa.pages.length
  assert.match((await new Browser().go(`/p/${slug}/acheter`, { plan: String(planId), mac: MAC })).text, /momentanément indisponible/)
  assert.equal(pawa.pages.length, n, 'aucun paiement ne part')
})

test('toutes les pages s’affichent, et l’export est lisible', async () => {
  const batch = (await one(pool, 'select min(id) id from batches'))!.id
  for (const p of ['/app', '/app/ventes', `/app/ventes?du=2020-01-01&au=2030-01-01`, '/app/vendeurs', '/app/routeurs', '/app/routeurs/appareils', '/app/tickets?etat=new&page=2', '/app/tickets?q=%25', '/app/en-ligne', '/app/aide', '/app/reglages', `/app/tickets/lots/${batch}/imprimer?qr=1`]) {
    assert.equal((await awa.go(p)).status, 200, p)
  }
  for (const [path, type] of [['/app/ventes.xlsx', 'PK'], ['/app/ventes.pdf', '%PDF'], ['/app/export', 'PK']]) assert.ok((await awa.go(path!)).text.startsWith(type!), path)
  assert.match((await awa.go('/app/ventes/analyse')).text, /Bénéfice par routeur.*Affluence.*Fidélité/s)
  await awa.go('/app/ventes/depenses', { [`cost${routerId}`]: '30000' })
  assert.equal((await one(pool, 'select monthly_cost c from routers where id = $1', routerId))!.c, 30000)
  assert.equal(app.server.listening, true)
})

test('dépannage : l’équipe n’ouvre un compte qu’avec accord, et le parrainage donne des jours', async () => {
  const { hashPassword } = await import('../src/crypto.ts')
  await run(pool, `insert into users (email, name, pass_hash, is_super) values ('depanne@exemple.ci', 'Technique', $1, true)`, await hashPassword('motdepasse-equipe'))
  const team = new Browser()
  await team.go('/connexion', { email: 'depanne@exemple.ci', password: 'motdepasse-equipe', code: '' })
  const org = (await one(pool, `select org_id id from users where email = 'awa@exemple.ci'`))!.id
  assert.equal((await team.go(`/equipe/comptes/${org}/ouvrir`, {})).status, 403)
  await awa.go('/app/aide/acces', { on: '1' })
  assert.equal((await team.go(`/equipe/comptes/${org}/ouvrir`, {})).url, '/app')
  assert.equal((await team.go('/app/en-ligne')).status, 403, 'la clé de paiement reste fermée')
  await awa.go('/app/aide/acces', { on: '0' })
  assert.equal((await team.go('/app/tickets')).url, '/equipe')

  await run(pool, 'update platform set referral_days = 15')
  await run(pool, 'update orgs set paid_until = current_date + 5 where id = $1', org)
  const code = /parrain=([\w-]+)/.exec((await awa.go('/app/parrainage')).text)![1]!
  await new Browser().go('/inscription', { org: 'Filleul', country: 'CI', name: 'F', email: 'filleul@exemple.ci', password: 'motdepasse-solide', terms: '1', parrain: code })
  const child = (await one(pool, `select * from orgs where name = 'Filleul'`))!
  assert.equal(child.referred_by, org)
  const { refreshBill } = await import('../src/billing.ts')
  await run(pool, `update platform set pay_provider = 'pawapay', pay_live = false, pay_token_enc = (select pay_token_enc from pay_accounts where provider = 'pawapay')`)
  const bill = (await one(pool, `insert into bills (org_id, routers, months, provider, live, amount, currency) values ($1, 1, 1, 'pawapay', false, 4000, 'XOF') returning id`, child.id))!.id
  pawa.deposits.set(bill, { depositId: bill, status: 'COMPLETED', amount: '4000', currency: 'XOF' })
  assert.equal((await refreshBill(bill))!.status, 'paid')
  assert.equal((await one(pool, 'select paid_until - current_date d from orgs where id = $1', org))!.d, 20)
  await run(pool, 'update orgs set paid_until = case when id = $1 then current_date - 1 end, referred_by = null', org)
  await run(pool, 'update platform set referral_days = 0, pay_provider = null, pay_token_enc = null')
})

test('aide : demande, réponse de l’équipe', async () => {
  const { hashPassword } = await import('../src/crypto.ts')
  await run(pool, `insert into users (email, name, pass_hash, is_super) values ('equipe@exemple.ci', 'Mariam', $1, true)`, await hashPassword('motdepasse-equipe'))
  await run(pool, `update platform set telegram_chat_id = '99'`)
  const asked = await awa.go('/app/aide', { subject: 'Ticket bloqué', body: 'Bonjour' })
  await flushOutbox()
  assert.ok(telegram.sent.some((m) => m.chat_id === '99' && /demande de l’aide : « Ticket bloqué »/.test(m.text)))
  assert.ok(mails.some((m) => m.to === 'equipe@exemple.ci' && /Ticket bloqué/.test(m.text)))
  const boss = new Browser()
  assert.equal((await boss.go('/connexion', { email: 'equipe@exemple.ci', password: 'motdepasse-equipe', code: '' })).url, '/equipe')
  const id = /(\d+)$/.exec(asked.url)![1]
  await boss.go(`/equipe/aide/${id}`, { body: 'Réglé.' })
  assert.match((await awa.go(asked.url)).text, /Suivie par Mariam/)
  assert.equal((await boss.go('/equipe')).status, 200)
})

const team = async () => { const b = new Browser(); await b.go('/connexion', { email: 'equipe@exemple.ci', password: 'motdepasse-equipe', code: '' }); return b }

test('espace équipe : tableau de bord, recherche, collègues', async () => {
  const boss = await team()
  assert.match((await boss.go('/equipe')).text, /Tableau de bord.*Nouveaux gérants/s)
  assert.match((await boss.go('/equipe/comptes?q=awa@exemple')).text, /script&#62;alert/)
  assert.match((await boss.go('/equipe/comptes?q=introuvable')).text, /Aucun compte ne correspond/)
  for (const s of ['paid', 'trial', 'soon', 'ended', 'free', 'suspended', '%27']) assert.equal((await boss.go(`/equipe/comptes?etat=${s}&q=%25`)).status, 200)
  assert.equal((await awa.go('/equipe/collegues')).status, 404)
  assert.equal((await awa.go('/equipe/collegues', { email: 'pirate@exemple.ci' })).status, 404)

  const link = /\/invitation\/[\w-]+/.exec((await boss.go('/equipe/collegues', { email: 'Collegue@exemple.ci' })).text)![0]
  const mate = new Browser()
  assert.match((await mate.go(link)).text, /Rejoindre l’équipe/)
  assert.equal((await mate.go(link, { name: 'Koffi', password: 'motdepasse-collegue' })).url, '/equipe')
  assert.equal((await mate.go(link)).status, 404, 'le lien sert une fois')
  const idOf = async (email: string) => (await one(pool, 'select id from users where email = $1', email))!.id
  const me = await idOf('equipe@exemple.ci'), him = await idOf('collegue@exemple.ci')
  assert.equal((await boss.go(`/equipe/collegues/${me}/retirer`, {})).status, 400)
  assert.equal((await boss.go(`/equipe/collegues/${await idOf('awa@exemple.ci')}/retirer`, {})).status, 404, 'un gérant n’est pas un collègue')
  // Chacun retire l'autre au même instant : il doit rester quelqu'un.
  await run(pool, `update users set is_super = false where email = 'depanne@exemple.ci'`)
  await Promise.all([boss.go(`/equipe/collegues/${him}/retirer`, {}), mate.go(`/equipe/collegues/${me}/retirer`, {})])
  assert.equal((await one(pool, 'select count(*) n from users where is_super'))!.n, 1)
  await run(pool, `insert into users (email, name, pass_hash, is_super) select 'equipe@exemple.ci', 'Mariam', $1, true where not exists (select 1 from users where email = 'equipe@exemple.ci')`, await (await import('../src/crypto.ts')).hashPassword('motdepasse-equipe'))
  await run(pool, `delete from users where email in ('collegue@exemple.ci', 'depanne@exemple.ci')`)
})

test('abonnement : prix, paiement, prolongation et conversion des jours', async () => {
  const { addMonths, newEnd, today } = await import('../src/billing.ts')
  assert.equal(addMonths('2027-01-31', 1), '2027-02-28')
  assert.equal(newEnd({ paid_until: '2027-01-21', billed: true, max_routers: 1 }, 2, 1, '2027-01-01'), '2027-02-11', '20 jours pour 1 routeur en valent 10 pour 2')
  assert.equal(newEnd({ paid_until: '2026-01-21', billed: true, max_routers: 1 }, 1, 1, '2027-01-01'), '2027-02-01', 'terminé : repart d’aujourd’hui')

  assert.match((await awa.go('/app/abonnement')).text, /pas encore ouvert pour votre pays/)
  const boss = await team()
  await boss.go('/equipe/plateforme/prix', { currency: 'XOF', price: '3500', free: '2' })
  await boss.go('/equipe/plateforme/encaissement', { provider: 'pawapay', live: '1', token: 'cle-valable' })
  assert.match((await awa.go('/app/abonnement?routeurs=2')).text, /12 mois : 70.000 F/)
  const r = await awa.go('/app/abonnement', { routers: '2', months: '3' })
  assert.match(r.url, /^https:\/\/sandbox\.paywith/)
  const id = pawa.pages.at(-1).depositId
  assert.equal(pawa.pages.at(-1).amountDetails.amount, '21000')
  const key = (await one(pool, 'select webhook_key from platform'))!.webhook_key
  const callback = () => fetch(`${url}/notifications/${key}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ depositId: id }) })
  await callback()
  assert.match((await awa.go(`/app/abonnement/${id}`)).text, /En attente/)
  pawa.deposits.set(id, { depositId: id, status: 'COMPLETED', amount: '21000', currency: 'XOF' })
  await run(pool, 'update bills set checked_at = null')
  await Promise.all([callback(), callback()])
  const org = (await one(pool, `select * from orgs where name like '%script%'`))!
  assert.deepEqual([org.paid_until, org.max_routers, org.billed], [addMonths(today(), 3), 2, true])
  assert.match((await awa.go('/app/abonnement')).text, /Prolonger/)
  assert.match((await boss.go('/equipe')).text, /21.000 F/)
  const other = await signup('curieux@exemple.ci')
  assert.equal((await other.go(`/app/abonnement/${id}`)).status, 404)
})

test('rappels d’abonnement : un seul message par étape', async () => {
  const { remind } = await import('../src/billing.ts')
  await run(pool, `update orgs set paid_until = null`)
  // Une heure ouvrable, quelle que soit l'heure du test.
  const zone = (await one(pool, `select name from pg_timezone_names where name like 'Etc/GMT%' and extract(hour from now() at time zone name) = 12 limit 1`))!.name
  await run(pool, `update orgs set paid_until = current_date + 3, telegram_chat_id = '42', timezone = $1 where name like '%script%'`, zone)
  assert.deepEqual([await tx(remind), await tx(remind)], [1, 0])
  await run(pool, `update orgs set paid_until = current_date - 1 where name like '%script%'`)
  assert.equal(await tx(remind), 1)
  await flushOutbox()
  assert.match(telegram.sent.at(-1)!.text, /Votre abonnement est terminé/)
  assert.ok(mails.some((m) => m.to === 'awa@exemple.ci' && /dans 3 jours/.test(m.text)))
})

test('mot de passe oublié : lien par e-mail, même réponse pour une adresse inconnue', async () => {
  const b = new Browser()
  const unknown = await b.go('/mot-de-passe-oublie', { email: 'personne@exemple.ci' })
  const known = await b.go('/mot-de-passe-oublie', { email: 'benin@exemple.bj' })
  assert.equal(known.text, unknown.text)
  for (let i = 0; i < 40 && !mails.some((m) => m.to === 'benin@exemple.bj'); i++) await new Promise((r) => setTimeout(r, 50))
  const path = /\/mot-de-passe\/[\w-]+/.exec(mails.findLast((m) => m.to === 'benin@exemple.bj')!.text)![0]
  await b.go(path, { password: 'nouveau-motdepasse' })
  assert.equal((await b.go(path)).status, 404, 'le lien ne sert qu’une fois')
  assert.equal((await b.go('/connexion', { email: 'benin@exemple.bj', password: 'nouveau-motdepasse', code: '' })).url, '/app')
})

test('pages légales : informations manquantes signalées, puis remplies', async () => {
  const b = new Browser()
  assert.match((await b.go('/mentions-legales')).text, /à compléter : adresse du siège/)
  await (await team()).go('/equipe/plateforme/societe', { name: 'Essai SARL', address: '<b>Cocody' })
  const page = (await b.go('/mentions-legales')).text
  assert.ok(page.includes('Essai SARL') && !page.includes('<b>Cocody'))
  for (const p of ['/conditions', '/confidentialite']) assert.equal((await b.go(p)).status, 200)
})
