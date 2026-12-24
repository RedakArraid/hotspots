import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { after, test } from 'node:test'
import { Browser, finish, many, one, pawa, pool, run, signup, telegram, tx, url } from './env.ts'
import { RouterSim } from '../scripts/router-sim.ts'

const { closedUntil, hoursLine, syncHours } = await import('../src/closures.ts')
const { stockAlerts } = await import('../src/stock.ts')
const { notify } = await import('../src/audit.ts')
const { flushOutbox } = await import('../src/telegram.ts')
const { hashPassword } = await import('../src/crypto.ts')
after(finish)

const MAC = '6C:3B:6B:00:00:07'
const awa = await signup('awa@exemple.ci')
const org = (await one(pool, 'select id from orgs'))!.id as number
const router = new RouterSim(url)
let routerId = 0
let planId = 0
const commandIn = (html: string) => /class="cmd"><code>(.*?)<\/code>/s.exec(html)![1]!.replaceAll('&#34;', '"').replaceAll('&#38;', '&')
/** Accès d'un collaborateur, sans passer par l'invitation. */
const collaborator = async (email: string, role: string, routers: number[] | null = null) => {
  await run(pool, 'insert into users (org_id, email, name, pass_hash, role, router_ids) values ($1, $2, $3, $4, $5, $6)', org, email, role, await hashPassword('motdepasse-solide'), role, routers)
  const b = new Browser()
  await b.go('/connexion', { email, password: 'motdepasse-solide', code: '' })
  return b
}
const hhmm = (minutes: number) => { const d = new Date(Date.now() + minutes * 60_000); return d.toISOString().slice(11, 16) }

test('premiers pas : la progression suit le compte, et se masque', async () => {
  let r = await awa.go('/app')
  assert.match(r.text, /Premiers pas.*0 sur 5.*Ajouter un routeur/s)
  planId = Number(/forfaits\/(\d+)/.exec((await awa.go('/app/forfaits/nouveau', { name: 'Journée', price: '500', duration: '24', unit: '3600', down: '5', up: '2', devices: '1', online: '1' })).text)![1])
  await router.install(commandIn((await awa.go('/app/routeurs/nouveau', { name: 'Carrefour', place: 'Yopougon', timezone: 'Africa/Abidjan' })).text))
  routerId = (await one(pool, 'select id from routers'))!.id
  await router.sync()
  assert.match((await awa.go('/app')).text, /2 sur 5.*Créer des tickets/s)
  r = await awa.go('/app/premiers-pas/masquer', {})
  assert.doesNotMatch(r.text, /sur 5/)
})

test('le menu montre les onglets de la section, et la vitesse prédéfinie remplit le forfait', async () => {
  assert.match((await awa.go('/app/ventes')).text, /section-tabs/)
  assert.match((await awa.go('/app/forfaits/nouveau')).text, /data-speed-preset.*value="10\/5"/s)
})

test('page Tickets : stock par forfait, états comptés et filtres', async () => {
  await awa.go('/app/tickets/nouveau', { plan: String(planId), router: String(routerId), vendor: '', qty: '10', length: '7' })
  await router.sync()
  const t = (await one(pool, `select code from tickets where status = 'new' order by id limit 1`))!
  router.login(t.code, MAC)
  await router.sync()
  const r = await awa.go('/app/tickets')
  assert.match(r.text, /stock-card[^>]*>.*?<b>9<\/b> en stock/s)
  assert.match(r.text, /Tous <span class="cnt">10<.*Pas utilisés <span class="cnt">9<.*En cours <span class="cnt">1</s)
  assert.ok((await awa.go('/app/tickets?etat=active')).text.includes(t.code))
  assert.ok(!(await awa.go('/app/tickets?etat=new')).text.includes(t.code))
  assert.match((await awa.go('/app/tickets?forfait=999999')).text, /Aucun ticket ne correspond/)
  assert.match((await awa.go('/app/tickets?vue=lots')).text, /Lots créés.*9 restants/s)
})

test('sur téléphone, chaque case d’un grand tableau porte le nom de sa colonne', async () => {
  const { text } = await awa.go('/app/tickets')
  assert.match(text, /<table class="stack">/)
  const names = [...text.match(/<thead>.*?<\/thead>/s)![0].matchAll(/<th\b[^>]*>(.*?)<\/th>/gs)].map((m) => m[1]!.replace(/<[^>]*>/g, '').trim())
  const cells = [...text.match(/<tbody>.*?<\/tr>/s)![0].matchAll(/<td\b(?: data-label="([^"]*)")?/g)].map((m) => m[1] ?? '')
  assert.deepEqual(cells, names)
})

test('vendeurs : recherche et filtre par statut', async () => {
  for (const [name, phone] of [['Koffi', '0701020304'], ['Mariam', '0701020305']]) await awa.go('/app/vendeurs/nouveau', { name: name!, phone: phone!, commission: '10' })
  assert.match((await awa.go('/app/vendeurs?q=mari')).text, /Mariam/)
  assert.doesNotMatch((await awa.go('/app/vendeurs?q=mari')).text, /<b>Koffi/)
  assert.match((await awa.go('/app/vendeurs?statut=dette')).text, /Aucun vendeur ne correspond/)
})

test('la recherche trouve partout, dans la limite des droits', async () => {
  const code = (await one(pool, `select code from tickets where status = 'active'`))!.code
  const all = (await awa.go(`/app/recherche?q=${code}`)).text
  assert.match(all, /Connectés en ce moment.*Tickets/s)
  assert.match((await awa.go(`/app/recherche?q=${MAC.toLowerCase()}`)).text, new RegExp(code))
  assert.match((await awa.go('/app/recherche?q=07 01 02 03 05')).text, /Mariam/)
  const tech = await collaborator('tech@exemple.ci', 'tech')
  assert.match((await tech.go('/app/recherche?q=carrefour')).text, /Routeurs/)
  assert.doesNotMatch((await tech.go('/app/recherche?q=mariam')).text, /\/app\/vendeurs\//)
  // Une personne limitée à un autre routeur ne voit ni ces tickets, ni ce routeur, ni les vendeurs.
  const other = (await one(pool, `insert into routers (org_id, name, slug, timezone) values ($1, 'Plateau', 'plateau', 'Africa/Abidjan') returning id`, org))!.id
  const limited = await collaborator('limite@exemple.ci', 'manager', [other])
  for (const q of [code, 'carrefour', 'mariam']) assert.match((await limited.go(`/app/recherche?q=${q}`)).text, /Aucun résultat/, q)
  await run(pool, 'delete from routers where id = $1', other)
  const stranger = await signup('autre@exemple.ci', 'CI', 'Autre')
  assert.match((await stranger.go(`/app/recherche?q=${code}`)).text, /Aucun résultat/)
})

test('profil : apparence par personne, et connexion avec le téléphone', async () => {
  await awa.go('/app/profil', { name: 'Awa', phone: '07 09 08 07 06', theme: 'dark' })
  assert.match((await awa.go('/app')).text, /data-theme="dark"/)
  for (const phone of ['0709080706', '+225 07 09 08 07 06', '002250709080706']) {
    const b = new Browser()
    assert.equal((await b.go('/connexion', { email: phone, password: 'motdepasse-solide', code: '' })).url, '/app', phone)
  }
  const wrong = new Browser()
  assert.notEqual((await wrong.go('/connexion', { email: '0709080706', password: 'autre-mot-de-passe', code: '' })).url, '/app')
  assert.notEqual((await wrong.go('/connexion', { email: '%%%%%%%%', password: 'motdepasse-solide', code: '' })).url, '/app')
  assert.equal((await awa.go('/app/profil', { name: 'Awa', phone: '', theme: 'rose' })).status, 400)
  const reader = await collaborator('lecture@exemple.ci', 'reader')
  assert.match((await reader.go('/app/profil', { name: 'Lecture', phone: '0709080706', theme: 'auto' })).text, /sert déjà/)
})

test('fermetures : heures locales, passage de minuit et plages qui se suivent', () => {
  const night = { closures: [{ label: '', from: '23:00', to: '06:00' }] }
  assert.equal(closedUntil(night, 'Africa/Abidjan', new Date('2027-01-01T23:30:00Z')), '06:00')
  assert.equal(closedUntil(night, 'Africa/Abidjan', new Date('2027-01-01T05:59:00Z')), '06:00')
  assert.equal(closedUntil(night, 'Africa/Abidjan', new Date('2027-01-01T06:00:00Z')), null)
  assert.equal(closedUntil(night, 'Africa/Porto-Novo', new Date('2027-01-01T22:30:00Z')), '06:00', 'le Bénin a une heure d’avance')
  assert.equal(hoursLine(night, 'Africa/Abidjan'), 'H|2380-2440,1000-1360,|')
  assert.equal(hoursLine(night, 'Africa/Porto-Novo'), 'H|2320-2440,1000-1300,|')
  assert.equal(hoursLine({ closures: [] }, 'Africa/Abidjan'), 'H||')
  const two = { closures: [{ label: '', from: '12:00', to: '13:00' }, { label: '', from: '13:00', to: '14:00' }] }
  assert.equal(closedUntil(two, 'Africa/Abidjan', new Date('2027-01-01T12:10:00Z')), '14:00')
})

test('fermeture en cours : le routeur coupe, refuse, et la vente en ligne s’arrête', async () => {
  await awa.go('/app/en-ligne', { provider: 'pawapay', live: '0', token: 'cle-valable', enabled: '1' })
  const slug = (await one(pool, 'select slug from routers where id = $1', routerId))!.slug
  assert.match((await new Browser().go(`/p/${slug}?mac=${MAC}`)).text, /Choisissez votre ticket/)
  const [used, fresh] = [(await one(pool, `select code from tickets where status = 'active'`))!.code, (await one(pool, `select code from tickets where status = 'new' limit 1`))!.code]
  assert.ok(router.login(used, MAC))
  assert.equal((await awa.go('/app/reglages/fermetures', { from: '08:00', to: '08:00', label: '' })).status, 400)
  assert.equal((await awa.go('/app/reglages/fermetures', { from: '25:00', to: '08:00', label: '' })).status, 400)
  const from = hhmm(-10), to = hhmm(30)
  await awa.go('/app/reglages/fermetures', { from, to, label: 'Pause' })
  await router.sync()
  router.tick()
  assert.equal(router.active.size, 0, 'client coupé')
  assert.equal(router.login(fresh, MAC), false)
  await router.sync()
  assert.equal((await one(pool, 'select status from tickets where code = $1', fresh))!.status, 'new', 'le temps ne démarre pas')
  assert.match((await new Browser().go(`/p/${slug}?mac=${MAC}`)).text, new RegExp(`Il rouvre à ${to}`))
  const n = pawa.pages.length
  await new Browser().go(`/p/${slug}/acheter`, { plan: String(planId), mac: MAC })
  assert.equal(pawa.pages.length, n, 'aucun paiement pendant la fermeture')
  // Rien n'est renvoyé tant que l'horaire ne change pas.
  const before = (await one(pool, `select count(*) n from router_ops where line like 'H|%'`))!.n
  await syncHours(pool)
  assert.equal((await one(pool, `select count(*) n from router_ops where line like 'H|%'`))!.n, before)
  await awa.go('/app/reglages/fermetures/retirer', { n: '0', from })
  await router.sync()
  assert.ok(router.login(fresh, MAC), 'rouvert')
})

test('fidélité : un seul ticket offert, au bon achat', async () => {
  await awa.go('/app/reglages/fidelite', { plan: String(planId), every: '3' })
  const slug = (await one(pool, 'select slug, id from routers where id = $1', routerId))!.slug
  const key = (await one(pool, 'select webhook_key k from orgs where id = $1', org))!.k
  const start = async () => {
    await new Browser().go(`/p/${slug}/acheter`, { plan: String(planId), mac: MAC })
    const id = pawa.pages.at(-1).depositId as string
    pawa.deposits.set(id, { depositId: id, status: 'COMPLETED', amount: '500', currency: 'XOF', payer: { accountDetails: { phoneNumber: '2250701021234' } }, providerTransactionId: id })
    return id
  }
  const confirm = (id: string) => fetch(`${url}/notifications/${key}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ depositId: id }) })
  const gifts = async () => (await one(pool, 'select count(*) n from tickets where gift_of is not null'))!.n
  await confirm(await start())
  assert.equal(await gifts(), 0)
  assert.match((await new Browser().go(`/p/${slug}?mac=${MAC}`)).text, /encore 2 achats/)
  // Les deux suivants sont confirmés ensemble, et plusieurs fois.
  const ids = [await start(), await start()]
  await Promise.all([...ids, ...ids, ...ids].map(confirm))
  assert.equal(await gifts(), 1)
  const gift = (await one(pool, 'select * from tickets where gift_of is not null'))!
  assert.ok(ids.includes(gift.gift_of) && gift.price === 0)
  assert.match((await new Browser().go(`/achat/${gift.gift_of}`)).text, new RegExp(gift.code))
  await router.sync()
  assert.ok(router.login(gift.code, MAC))
  await router.sync()
  assert.equal((await one(pool, 'select coalesce(sum(amount), 0) s from sales where ticket_id = $1', gift.id))!.s, 0, 'un cadeau n’est pas une recette')
  await awa.go('/app/reglages/fidelite', { plan: '', every: '3' })
  assert.equal((await one(pool, 'select loyalty_every e from orgs where id = $1', org))!.e, null)
})

test('stock bas : une seule alerte, coupée sur Telegram si le gérant le demande', async () => {
  await run(pool, `update orgs set telegram_chat_id = '42' where id = $1`, org)
  await run(pool, `update tickets set status = 'active', activated_at = now(), expires_at = now() + interval '1 day' where org_id = $1 and status = 'new'`, org)
  await stockAlerts()
  await stockAlerts()
  assert.equal((await one(pool, `select count(*) n from notices where text like '%Stock bas%'`))!.n, 1)
  await flushOutbox()
  const n = telegram.sent.filter((m) => /Stock bas/.test(m.text)).length
  assert.equal(n, 1)
  await awa.go('/app/reglages/alertes', { on: ['offline', 'online', 'restart', 'sale'] })
  await tx((db) => notify(db, org, 'Essai coupé', undefined, 'low_stock'))
  await tx((db) => notify(db, org, 'Essai gardé', undefined, 'offline'))
  await flushOutbox()
  assert.ok(!telegram.sent.some((m) => m.text === 'Essai coupé') && telegram.sent.some((m) => m.text === 'Essai gardé'))
  assert.match((await awa.go('/app/alertes')).text, /Essai coupé/)
})

test('services : la demande arrive à l’équipe, qui la fait avancer', async () => {
  assert.equal((await awa.go('/app/services', { kind: 'constructor', router: 'x' })).status, 400)
  await awa.go('/app/services', { kind: 'multi_wan_3', router: 'RB5009', notes: 'Fibre et 4G' })
  const o = (await one(pool, 'select * from service_orders'))!
  assert.deepEqual([o.price, o.status], [15000, 'pending'])
  await run(pool, `insert into users (email, name, pass_hash, is_super) values ('equipe@exemple.ci', 'Équipe', $1, true)`, await hashPassword('motdepasse-equipe'))
  const team = new Browser()
  await team.go('/connexion', { email: 'equipe@exemple.ci', password: 'motdepasse-equipe', code: '' })
  assert.match((await team.go(`/equipe/aide/${o.request_id}`)).text, /Où en est la demande.*Prestation/s)
  await team.go(`/equipe/aide/${o.request_id}`, { body: 'C’est installé.', status: 'to_confirm', order: 'active' })
  assert.equal((await one(pool, 'select status from service_orders'))!.status, 'active')
  assert.match((await awa.go('/app/aide?type=service')).text, /À confirmer/)
  assert.match((await awa.go('/app/services')).text, /Terminé/)
  assert.equal((await many(pool, 'select 1 from payments where org_id = $1 and amount = 15000', org)).length, 0, 'rien n’est débité')
  const ghana = await signup('gh@exemple.ci', 'GH', 'Accra')
  assert.match((await ghana.go('/app/services')).text, /prix à convenir/)
})

test('guides et réglages : chaque lien interne mène quelque part', async () => {
  const guides = (await awa.go('/app/guides')).text
  for (const p of ['/app/tickets', '/app/vendeurs', '/app/services']) for (const [, slug] of (await awa.go(p)).text.matchAll(/\/app\/guides#([\w-]+)/g)) assert.ok(guides.includes(`id="${slug}"`), slug)
  const settings = (await awa.go('/app/reglages')).text
  for (const [, a] of settings.matchAll(/href="#([\w-]+)"/g)) assert.ok(settings.includes(`id="${a}"`), a)

})

/** Suit tous les liens depuis une page, comme quelqu'un qui n'utilise que le menu et les boutons. */
const crawl = async (b: Browser, from: string) => {
  const seen = new Set<string>(), todo = [from], broken: string[] = []
  while (todo.length) {
    const path = todo.pop()!
    // Deux éléments d'une même liste mènent à la même page.
    const kind = path.replace(/\/\d+/g, '/:n')
    if (seen.has(kind)) continue
    seen.add(kind)
    const r = await b.go(path)
    if (r.status !== 200) broken.push(`${path} ${r.status}`)
    for (const [, href] of r.text.matchAll(/(?:href|src)="(\/(?:app|equipe)[^"#?]*)/g)) todo.push(href!)
  }
  return { seen, broken }
}
const routes = async (base: string) => {
  const dir = new URL('../src/routes/', import.meta.url)
  const src = (await Promise.all((await readdir(dir)).map((f) => readFile(new URL(f, dir), 'utf8')))).join('\n')
  return [...new Set([...src.matchAll(/app\.get\('([^']+)'/g)].map((m) => m[1]!.replace(/:\w+/g, ':n')))].filter((p) => p === base || p.startsWith(`${base}/`) || p.startsWith(`${base}.`))
}
/** Appelées par les pages elles-mêmes, ou ouvertes par un formulaire. */
const INNER = /\/etat$|\/imprimer$|\/diagnostic$|\/apercu$|^\/app\/(recherche|abonnement\/:n)$/

test('menu : chaque page s’atteint en cliquant, pour chaque rôle et pour l’équipe, sans lien mort', async () => {
  const { may } = await import('../src/access.ts')
  const vendor = (await one(pool, 'select id from vendors where org_id = $1 order by id', org))!.id
  await awa.go(`/app/vendeurs/${vendor}/encaisser`, { amount: '100', note: '' })
  await awa.go('/app/clients/nouveau', { name: 'Madame Yao', phone: '', plan: String(planId), router: String(routerId) })
  await awa.go('/app/tickets/nouveau', { plan: String(planId), router: String(routerId), vendor: '', qty: '3', length: '7' })
  await awa.go('/app/aide', { subject: 'Question', body: 'Bonjour' })
  await run(pool, 'delete from users where org_id = $1 and role <> $2', org, 'owner')
  const people: [string, Browser][] = [['owner', awa]]
  for (const role of ['manager', 'tech', 'reader']) people.push([role, await collaborator(`menu-${role}@exemple.ci`, role)])
  for (const [role, b] of people) {
    const { seen, broken } = await crawl(b, role === 'tech' ? '/app/routeurs' : '/app')
    assert.deepEqual(broken, [], role)
    // Une page qui n'a de sens que pour modifier n'est pas proposée à qui ne modifie rien.
    const missing = (await routes('/app')).filter((p) => !INNER.test(p) && may({ role }, p.replaceAll(':n', '1'), /nouveau|modifier|relier|importer/.test(p)) && !seen.has(p))
    assert.deepEqual(missing, [], role)
  }
  const team = new Browser()
  await team.go('/connexion', { email: 'equipe@exemple.ci', password: 'motdepasse-equipe', code: '' })
  const { seen, broken } = await crawl(team, '/equipe')
  assert.deepEqual(broken, [])
  assert.deepEqual((await routes('/equipe')).filter((p) => !INNER.test(p) && !seen.has(p)), [])
})
