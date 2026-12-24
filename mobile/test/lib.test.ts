import assert from 'node:assert/strict'
import { test } from 'node:test'
import { endpoint, serverAddress, siteOf } from '../src/lib/address.ts'
import { duration, isoDay, money, ticketMessage } from '../src/lib/format.ts'
import { add, asSold, groups, history, settle, type Pending, type Stock } from '../src/lib/pending.ts'
import * as site from '../../src/format.ts'

const stock = (id: number, n = 3): Stock => ({ id, code: `c${id}`, plan_id: 1, plan: 'Journée', price: 200, duration_s: 86400, everywhere: false, router_id: 1, router: 'Gare', host: 'wifi.zone', n })
const sale = (id: number, more: Partial<Pending> = {}): Pending => ({ key: `k${id}`, kind: 'sell', ticket: asSold(stock(id), 'Africa/Abidjan', 1000), at: 1000, ...more })

test('un ticket remis sans réseau ne peut pas être remis deux fois', () => {
  const all = [stock(1), stock(2), stock(3)]
  assert.equal(groups(all, [])[0]!.next!.id, 1)
  const [g] = groups(all, [sale(1), sale(2)])
  assert.deepEqual([g!.next!.id, g!.left], [3, 1])
  assert.deepEqual(groups(all, [sale(1), sale(2), sale(3)]), [])
})

test('reprendre un ticket remplace sa vente, et il reste indisponible jusqu’à l’accord de la plateforme', () => {
  const list = add([sale(1)], sale(1, { kind: 'cancel', key: 'x' }))
  assert.equal(list.length, 1)
  assert.equal(groups([stock(1), stock(2)], list)[0]!.next!.id, 2)
  assert.deepEqual(history([], list), [])
})

test('une vente confirmée reste visible jusqu’à la lecture suivante', () => {
  const list = [sale(1, { sent: 500 }), sale(2)]
  assert.deepEqual(history([], list).map((t) => [t.id, t.waiting]), [[2, true], [1, false]])
  assert.deepEqual(settle(list, 400).length, 2, 'lecture commencée avant la confirmation')
  assert.deepEqual(settle(list, 600).map((p) => p.ticket.id), [2])
})

test('adresse du serveur : https partout, sauf sur le réseau local', () => {
  assert.equal(serverAddress(' Wifi.MonDomaine.com/connexion '), 'https://wifi.mondomaine.com')
  assert.equal(serverAddress('192.168.1.20:3000'), 'http://192.168.1.20:3000')
  assert.equal(serverAddress('http://mac-de-k.local:3000/'), 'http://mac-de-k.local:3000')
  for (const bad of ['http://wifi.mondomaine.com', '', 'bonjour', 'ftp://a.b', 'http://10.evil.com', 'http://localhost@evil.com']) assert.throws(() => serverAddress(bad), bad)
})

test('API sur son sous-domaine : demandes sous /v1, liens vers le site', () => {
  const api = serverAddress('api.mondomaine.com/v1')
  assert.equal(api, 'https://api.mondomaine.com')
  assert.equal(endpoint(api, '/api/v1'), `${api}/v1`)
  assert.equal(endpoint(api, '/api/v1/tickets?q=a'), `${api}/v1/tickets?q=a`)
  assert.equal(endpoint(api, '/app/tickets/7/suspendre'), `${api}/v1/app/tickets/7/suspendre`)
  assert.equal(endpoint(api, '/vendeur/vendre'), `${api}/v1/vendeur/vendre`)
  assert.equal(siteOf(api), 'https://mondomaine.com')
  for (const site of ['https://wifi.mondomaine.com', 'http://192.168.1.20:3000']) {
    assert.equal(endpoint(site, '/api/v1/moi'), `${site}/api/v1/moi`)
    assert.equal(siteOf(site), site)
  }
})

test('mêmes textes que le site', () => {
  const same = (s: string) => s.replace(/\s/g, ' ')
  for (const [n, u] of [[1234567, { currency: 'XOF', decimals: 0 }], [1250, { currency: 'EUR', decimals: 2 }], [100, { currency: 'GHS', decimals: 2 }], [-500, { currency: 'XOF', decimals: 0 }]] as const) assert.equal(same(money(n, u)), same(site.money(n, u)))
  for (const s of [300, 3600, 5400, 86400, 604800, 315360000]) assert.equal(duration(s), site.duration(s))
  assert.match(ticketMessage('Zone', { code: 'abc', duration_s: 3600, host: 'wifi.zone' }), /http:\/\/wifi\.zone\/login\?wz=abc/)
  assert.match(isoDay('Africa/Abidjan', 1), /^\d{4}-\d\d-\d\d$/)
})
