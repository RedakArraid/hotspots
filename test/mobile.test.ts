import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { Browser, finish, one, pool, run, signup, url } from './env.ts'
import { RouterSim } from '../scripts/router-sim.ts'

after(finish)

/** Appel comme le fait l'application : un en-tête, aucun cookie, aucune origine. */
async function call(token: string, path: string, form?: Record<string, string>, key?: string) {
  const res = await fetch(url + path, {
    method: form ? 'POST' : 'GET', redirect: 'manual', body: form && new URLSearchParams(form),
    headers: { ...(token && { authorization: `Bearer ${token}` }), ...(key && { 'idempotency-key': key }) },
  })
  assert.match(res.headers.get('content-type')!, /json/, path)
  assert.equal(res.headers.get('set-cookie'), null, path)
  return { status: res.status, body: await res.json() as any }
}

const awa = await signup('awa@exemple.ci')
await awa.go('/app/forfaits/nouveau', { name: 'Journée', price: '500', duration: '24', unit: '3600', down: '5', up: '2', devices: '1', online: '1' })
const added = await awa.go('/app/routeurs/nouveau', { name: 'Carrefour', place: '', timezone: 'Africa/Abidjan' })
const router = new RouterSim(url)
await router.install(/class="cmd"><code>(.*?)<\/code>/s.exec(added.text)![1]!.replaceAll('&#34;', '"').replaceAll('&#38;', '&'))
await router.sync()
const planId = String((await one(pool, 'select id from plans'))!.id)
const routerId = String((await one(pool, 'select id from routers'))!.id)
let boss = ''
let seller = ''
let vendorId = ''

test('connexion du gérant : jeton, nouvel appareil signalé, double refus', async () => {
  assert.equal((await call('', '/api/v1')).body.service, 'wifizone')
  assert.equal((await call('', '/api/v1/connexion', { email: 'awa@exemple.ci', password: 'faux' })).status, 401)
  const r = await call('', '/api/v1/connexion', { email: 'awa@exemple.ci', password: 'motdepasse-solide', device: 'telephone-1' })
  boss = r.body.token
  assert.equal((await call(boss, '/api/v1/moi')).body.org.name, 'Zone Test')
  assert.equal((await one(pool, `select count(*) n from notices where text like '%nouvel appareil%'`))!.n, 1)
  assert.equal((await call('', '/api/v1/moi')).status, 401)
  assert.equal((await call('inconnu', '/api/v1/moi')).status, 401)
})

test('aucune empreinte ni clé ne sort de la plateforme', async () => {
  for (const path of ['moi', 'accueil', 'ventes', 'routeurs', `routeurs/${routerId}`, 'tickets', 'lots', 'lots/choix', 'vendeurs', 'alertes']) {
    const r = await call(boss, `/api/v1/${path}`)
    assert.equal(r.status, 200, path)
    assert.doesNotMatch(JSON.stringify(r.body), /_hash|_enc|webhook|slug|pay_/, path)
  }
})

test('une action renvoyée après une réponse perdue n’est faite qu’une fois', async () => {
  const v = await call(boss, '/app/vendeurs/nouveau', { name: 'Koffi', phone: '0701020304', commission: '10' }, 'k1')
  vendorId = /\d+$/.exec(v.body.url)![0]
  const lot = { plan: planId, router: routerId, vendor: vendorId, qty: '3', length: '7' }
  const a = await call(boss, '/app/tickets/nouveau', lot, 'k2')
  assert.deepEqual((await call(boss, '/app/tickets/nouveau', lot, 'k2')).body, a.body)
  assert.equal((await one(pool, 'select count(*) n from tickets'))!.n, 3)
  await call(boss, `/app/vendeurs/${vendorId}/encaisser`, { amount: '100' }, 'k3')
  await call(boss, `/app/vendeurs/${vendorId}/encaisser`, { amount: '100' }, 'k3')
  assert.equal((await call(boss, `/api/v1/vendeurs/${vendorId}`)).body.debt, -100)
  // Un refus n'est pas retenu : la même demande peut réussir plus tard.
  assert.equal((await call(boss, `/app/vendeurs/${vendorId}/encaisser`, { amount: '' }, 'k4')).status, 400)
  assert.equal((await call(boss, `/app/vendeurs/${vendorId}/encaisser`, { amount: '50' }, 'k4')).status, 200)
  // Deux envois en même temps.
  const both = await Promise.all([1, 2].map(() => call(boss, '/app/tickets/nouveau', { ...lot, vendor: '', qty: '1' }, 'k5')))
  assert.ok(both.some((r) => r.status === 200))
  assert.equal((await one(pool, 'select count(*) n from batches'))!.n, 2)
  await router.sync()
})

test('vendeur : vente faite sans réseau, envoyée plus tard, et ticket déjà pris', async () => {
  const access = await call(boss, `/app/vendeurs/${vendorId}/acces`, {})
  assert.match(access.body.message, /Koffi/)
  await new Browser().go(new URL(access.body.link).pathname, { password: 'secret-koffi' })
  seller = (await call('', '/api/v1/vendeur/connexion', { country: 'CI', phone: '07 01 02 03 04', password: 'secret-koffi' })).body.token
  const before = (await call(seller, '/api/v1/vendeur')).body
  assert.equal(before.stock.length, 3)
  assert.equal(before.stock[0].n, 3)
  assert.doesNotMatch(JSON.stringify(before), /_hash|_enc|webhook/)
  const t = before.stock[0]
  const at = Date.now() - 1000
  // Le client s'est connecté avant que le téléphone du vendeur retrouve le réseau.
  assert.ok(router.login(t.code, '6C:3B:6B:00:00:01'))
  await router.sync()
  const sold = await call(seller, '/vendeur/vendre', { ticket: String(t.id), at: String(at) }, 'v1')
  assert.equal(sold.body.url, `/vendeur/tickets/${t.id}`)
  assert.equal((await call(seller, '/vendeur/vendre', { ticket: String(t.id), at: String(at) }, 'v1')).status, 200, 'renvoi du même ordre')
  assert.equal((await call(seller, '/vendeur/vendre', { ticket: String(t.id) }, 'v2')).status, 409, 'autre vente du même ticket')
  const after = (await call(seller, '/api/v1/vendeur')).body
  assert.equal(after.history[0].code, t.code)
  assert.equal(after.sales.today, 500)
  assert.equal(after.stock.length, 2)
  // Le client n'en veut pas : le ticket revient en main.
  const u = after.stock[0]
  await call(seller, '/vendeur/vendre', { ticket: String(u.id) }, 'v3')
  await call(seller, `/vendeur/tickets/${u.id}/annuler`, {}, 'v4')
  assert.equal((await call(seller, '/api/v1/vendeur')).body.stock.length, 2)
  assert.equal((await call(seller, '/vendeur/creer', { plan: planId, router: routerId }, 'v5')).status, 403, 'droit non donné')
})

test('cloisonnement : vendeur, autre compte, rôle, autre site', async () => {
  assert.equal((await call(seller, '/api/v1/accueil')).status, 401)
  assert.equal((await call(seller, `/app/vendeurs/${vendorId}/encaisser`, { amount: '1' })).status, 401)
  await signup('eve@exemple.bj', 'BJ', 'Autre')
  const eve = (await call('', '/api/v1/connexion', { email: 'eve@exemple.bj', password: 'motdepasse-solide' })).body.token
  for (const p of [`vendeurs/${vendorId}`, `routeurs/${routerId}`, 'lots/1', 'tickets/1']) assert.equal((await call(eve, `/api/v1/${p}`)).status, 404, p)
  assert.equal((await call(eve, `/vendeur/vendre`, { ticket: '2' })).status, 401)
  await run(pool, `update users set role = 'tech' where email = 'eve@exemple.bj'`)
  assert.equal((await call(eve, '/api/v1/ventes')).status, 403)
  assert.equal((await call(eve, '/api/v1/accueil')).status, 403)
  assert.equal((await call(eve, '/api/v1/moi')).body.can.sales, false)
  // Un cookie valable ne compte pas à côté d'un mauvais jeton, et un autre site reste refusé.
  const cookie = [...awa.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
  assert.equal((await fetch(`${url}/api/v1/moi`, { headers: { cookie, authorization: 'Bearer faux' } })).status, 401)
  assert.equal((await fetch(`${url}/app/routeurs/${routerId}/redemarrer`, { method: 'POST', headers: { cookie, origin: 'https://pirate.exemple' } })).status, 403)
})

test('suspension du vendeur et déconnexion coupent l’application', async () => {
  await call(boss, `/app/vendeurs/${vendorId}/suspendre`, { on: '1' })
  assert.equal((await call(seller, '/api/v1/vendeur')).status, 401)
  await call(boss, '/api/v1/deconnexion', {})
  assert.equal((await call(boss, '/api/v1/moi')).status, 401)
})
