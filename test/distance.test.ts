import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { Browser, finish, many, one, pool, run, signup, telegram, url } from './env.ts'
import { RouterSim } from '../scripts/router-sim.ts'

const { flushOutbox } = await import('../src/telegram.ts')
const { notify } = await import('../src/audit.ts')
const { hashPassword } = await import('../src/crypto.ts')
after(finish)

const awa = await signup('awa@exemple.ci')
const org = (await one(pool, 'select id from orgs'))!.id as number
const router = new RouterSim(url)
const command = (html: string) => /class="cmd"><code>(.*?)<\/code>/s.exec(html)![1]!.replaceAll('&#34;', '"').replaceAll('&#38;', '&')
const row = async () => (await one(pool, 'select * from routers'))!
let base = ''

test('réglages à distance : rien n’est possible sans l’accord donné sur le routeur', async () => {
  const made = await awa.go('/app/routeurs/nouveau', { name: 'Carrefour', place: '', timezone: 'Africa/Abidjan' })
  await router.install(command(made.text))
  await router.sync()
  base = `/app/routeurs/${(await row()).id}/distance`
  assert.match((await awa.go(base)).text, /Pas encore autorisés/)
  const no = await awa.go(`${base}/wifi`, { old: 'Maison', ssid: 'Autre', password: '' })
  assert.match(no.text, /n’accepte pas les réglages à distance/)
  // Même un ordre glissé dans la file est refusé par le routeur, et le gérant est prévenu.
  await run(pool, `insert into router_ops (router_id, line) select id, 'N|s|ether3|' from routers`)
  await router.sync()
  assert.equal(router.net2, '')
  assert.match((await awa.go('/app/alertes')).text, /n’a pas gardé la deuxième connexion/)

  await router.install(command((await awa.go(`${base.replace('distance', 'relier')}/distance`, { on: '1' })).text))
  await router.sync()
  assert.equal((await row()).far, true)
  const seen = (await awa.go(base)).text
  for (const word of ['Maison', 'WIFI ZONE', 'ether3', 'admin', '2 émetteurs changés']) assert.ok(seen.includes(word), word)
  assert.ok(!/<option value="ether[12]"/.test(seen), 'ni le port d’internet, ni celui des clients')
})

test('Wi-Fi : nom et mot de passe changent sur les deux bandes, sans rester lisibles', async () => {
  await awa.go(`${base}/wifi`, { old: 'Maison', ssid: 'Chez Awa é|1', password: 'nouveau-secret' })
  const waiting = (await one(pool, `select line from router_ops where line like '!%'`))!.line
  assert.ok(!waiting.includes('nouveau') && !waiting.includes(Buffer.from('nouveau-secret').toString('hex').toUpperCase()))
  assert.match((await awa.go(`${base}/internet`, { mode: 's', port: 'ether3' })).text, /déjà en route/)
  await router.sync()
  assert.deepEqual([...router.wifi.values()].map((w) => w.ssid), ['Chez Awa é|1', 'Chez Awa é|1', 'WIFI ZONE'])
  assert.equal(router.wifi.get('wifi2')!.password, 'nouveau-secret')
  assert.equal((await one(pool, `select count(*) n from router_ops where length(line) > 3 and line like '!%'`))!.n, 0)
  assert.match((await awa.go(`${base}/wifi`, { old: 'WIFI ZONE', ssid: 'WIFI ZONE', password: 'motdepasse' })).text, /réseau est ouvert/)
  assert.match((await awa.go(`${base}/wifi`, { old: 'Chez Awa é|1', ssid: 'x', password: 'court' })).text, /8 à 63/)
})

test('un réglage annulé après un redémarrage n’est pas renvoyé au routeur', async () => {
  await awa.go(`${base}/wifi`, { old: 'Chez Awa é|1', ssid: 'Coupe tout', password: '' })
  const op = (await one(pool, `update router_ops set sent_batch = 'perdu' where line like '!W%' and acked_at is null returning id`))!
  // Le redémarrage a effacé le lot : le routeur ne donne que le numéro de l'ordre annulé.
  router.batch = ''
  router.failed = `${op.id},`
  await router.sync()
  await router.sync()
  assert.equal(router.wifi.get('wifi1')!.ssid, 'Chez Awa é|1')
  assert.equal((await one(pool, 'select failed from router_ops where id = $1', op.id))!.failed, true)
  assert.match((await awa.go('/app/alertes')).text, /n’a pas gardé le changement de Wi-Fi/)
})

test('deuxième connexion : mise en place, bascule annoncée, retrait', async () => {
  await awa.go(`${base}/internet`, { mode: 's', port: 'ether3' })
  await router.sync()
  await router.sync()
  assert.equal(router.net2, 'ether3')
  assert.match((await awa.go(base)).text, /Prête/)
  router.net = '0,1,1'
  await router.sync()
  await router.sync()
  const told = await many(pool, `select text from notices where text like '%principale est coupée%'`)
  assert.equal(told.length, 1)
  assert.match((await awa.go(base)).text, /Utilisée en ce moment/)
  // Relié à nouveau, le routeur retrouve sa deuxième connexion.
  router.net2 = ''
  await router.install(command((await awa.go(base.replace('distance', 'relier'))).text))
  await router.sync()
  assert.equal(router.net2, 'ether3')
  await awa.go(`${base}/internet`, { mode: '' })
  await router.sync()
  assert.equal(router.net2, '')
  assert.equal((await row()).net2, null)
})

test('comptes MikroTik : seulement les nôtres, et seulement pour un associé', async () => {
  const made = await awa.go(`${base}/comptes`, { act: '+', name: 'technicien', group: 'full' })
  const secret = /id="secret">([^<]+)</.exec(made.text)![1]!
  await router.sync()
  assert.deepEqual(router.accounts.get('technicien'), { group: 'read', ours: true, password: secret })
  assert.match((await awa.go(`${base}/comptes`, { act: '-', name: 'admin' })).text, /n’a pas été créé par la plateforme/)
  assert.match((await awa.go(`${base}/comptes`, { act: '+', name: 'admin' })).text, /existe déjà/)
  await run(pool, `insert into users (org_id, email, name, pass_hash, role) values ($1, 'tech@exemple.ci', 'Tech', $2, 'tech')`, org, await hashPassword('motdepasse-solide'))
  const tech = new Browser()
  await tech.go('/connexion', { email: 'tech@exemple.ci', password: 'motdepasse-solide', code: '' })
  assert.ok(!(await tech.go(base)).text.includes('Comptes MikroTik'))
  assert.equal((await tech.go(`${base}/comptes`, { act: '-', name: 'technicien' })).status, 403)
  await awa.go(`${base}/comptes`, { act: '-', name: 'technicien' })
  await router.sync()
  assert.equal(router.accounts.has('technicien'), false)
})

test('WhatsApp : aucune alerte avant le code de confirmation', async () => {
  const sent = () => telegram.whatsapp.map((m) => [m.to, m.template.components[0].parameters[0].text] as [string, string])
  await awa.go('/app/reglages/whatsapp', { phone: '0700000009', agree: '1' })
  await notify(pool, org, 'Avant le code')
  await flushOutbox()
  assert.equal(sent().length, 1)
  const [to, message] = sent()[0]!
  assert.equal(to, '2250700000009')
  assert.match((await awa.go('/app/reglages/whatsapp/confirmer', { code: '000' })).text, /faux ou trop ancien/)
  await awa.go('/app/reglages/whatsapp/confirmer', { code: /: (\d{6})\./.exec(message)![1]! })
  await notify(pool, org, 'Première ligne\nDeuxième    ligne')
  await flushOutbox()
  assert.deepEqual(sent()[1], ['2250700000009', 'Première ligne Deuxième ligne'])
  await run(pool, `update orgs set muted = '{sale}' where id = $1`, org)
  await notify(pool, org, 'Vente', undefined, 'sale')
  await flushOutbox()
  assert.equal(sent().length, 2)
})

test('demandes d’aide : recherche et état, pour le gérant et pour l’équipe', async () => {
  await awa.go('/app/aide', { subject: 'Imprimante', body: 'Le papier se coince' })
  await awa.go('/app/aide', { subject: 'Vitesse', body: 'Trop lent le soir' })
  await run(pool, `update support_requests set status = 'closed' where subject = 'Vitesse'`)
  await run(pool, `insert into users (email, name, pass_hash, is_super) values ('equipe@exemple.ci', 'Mariam', $1, true)`, await hashPassword('motdepasse-equipe'))
  const team = new Browser()
  await team.go('/connexion', { email: 'equipe@exemple.ci', password: 'motdepasse-equipe', code: '' })
  for (const [b, path] of [[awa, '/app/aide'], [team, '/equipe/aide']] as const) {
    const list = async (q: string) => { const t = (await b.go(path + q)).text; return ['Imprimante', 'Vitesse'].filter((s) => t.includes(`<b>${s}</b>`)) }
    assert.deepEqual(await list('?q=papier'), ['Imprimante'])
    assert.deepEqual(await list('?etat=closed'), ['Vitesse'])
    assert.deepEqual(await list('?q=papier&etat=closed'), [])
    assert.deepEqual(await list('?q=%25'), [], 'un % se cherche tel quel')
  }
})

test('premiers réglages : la liste dit ce qui manque, sans rien inventer', async () => {
  const team = new Browser()
  await team.go('/connexion', { email: 'equipe@exemple.ci', password: 'motdepasse-equipe', code: '' })
  assert.match((await team.go('/equipe')).text, /Premiers réglages : il reste/)
  const list = async () => (await team.go('/equipe/demarrage')).text
  assert.match(await list(), /1 sur 6 réglages essentiels/)
  assert.match(await list(), /Il manque : nom ou raison sociale/)
  await team.go('/equipe/plateforme/prix', { currency: 'XOF', price: '1', free: '0' })
  assert.match(await list(), /2 sur 6 réglages essentiels/)
  await team.go('/equipe/demarrage/cote', { key: 'parrainage' })
  assert.match(await list(), /Laissé de côté/)
  assert.match((await team.go('/equipe/demarrage/cote', { key: 'prix' })).text, /essentiel/)
})
