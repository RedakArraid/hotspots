import { useLocalSearchParams, useRouter } from 'expo-router'
import { useState } from 'react'
import { useAction, useData } from '../../../lib/data'
import { duration, money } from '../../../lib/format'
import { useMe } from '../../../lib/manager'
import { Button, Card, Choose, Empty, Field, Note, Screen } from '../../../ui/kit'

interface Choices { plans: { id: number; name: string; price: number; duration_s: number }[]; routers: { id: number; name: string }[]; vendors: { id: number; name: string }[]; everywhere: boolean }

export default function NewBatch() {
  const { org } = useMe()
  const q = useLocalSearchParams<{ plan?: string; routeur?: string; vendeur?: string }>()
  const router = useRouter()
  const from = useData<Choices>('/api/v1/lots/choix', { every: 300 })
  const { send, busy, error } = useAction()
  const [set, setSet] = useState({ plan: q.plan ?? '', router: q.routeur ?? '', vendor: q.vendeur ?? '', qty: '50' })
  const d = from.data
  const plan = set.plan || String(d?.plans[0]?.id ?? '')
  const site = set.router || String(d?.routers[0]?.id ?? '')
  const put = (k: keyof typeof set) => (v: string) => setSet((s) => ({ ...s, [k]: v }))
  const create = async () => {
    const done = await send('/app/tickets/nouveau', { plan, router: site, vendor: set.vendor, qty: set.qty, length: '7' })
    if (done) router.replace({ pathname: '/gerant/lot/[id]', params: { id: /\d+$/.exec(done.url)![0] } })
  }
  return <Screen from={from}>{d && (!d.plans.length || !d.routers.length) ? <Empty title={d.plans.length ? 'Ajoutez d’abord un routeur' : 'Créez d’abord un forfait'} help="Cela se fait sur le site." /> : d ? <Card>
    <Choose label="Forfait" value={plan} onChange={put('plan')} list={d.plans.map((p) => ({ value: String(p.id), label: `${p.name}, ${money(p.price, org)}`, sub: p.name === duration(p.duration_s) ? undefined : duration(p.duration_s) }))} />
    <Choose label="Routeur" value={site} onChange={put('router')} list={[...d.routers.map((r) => ({ value: String(r.id), label: r.name })), ...(d.everywhere ? [{ value: 'tous', label: 'Tous mes routeurs' }] : [])]} hint={d.everywhere ? 'Avec « Tous mes routeurs », le client garde son ticket d’un site à l’autre.' : undefined} />
    <Field label="Nombre de tickets" value={set.qty} onChangeText={put('qty')} keyboardType="number-pad" maxLength={4} hint="Jusqu’à 1 000 à la fois." />
    <Choose label="Confier à" value={set.vendor} onChange={put('vendor')} list={[{ value: '', label: 'Personne, je les vends moi-même' }, ...d.vendors.map((v) => ({ value: String(v.id), label: v.name }))]} hint="Le vendeur doit l’argent d’un ticket à partir de sa première connexion." />
    {error ? <Note tone="bad">{error}</Note> : null}
    <Button label="Créer les tickets" busy={busy} disabled={!set.qty} onPress={() => void create()} /></Card> : null}</Screen>
}
