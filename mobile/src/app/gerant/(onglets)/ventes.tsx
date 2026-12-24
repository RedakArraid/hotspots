import { useRouter } from 'expo-router'
import { useState } from 'react'
import { useData } from '../../../lib/data'
import { isoDay, money, plural, when } from '../../../lib/format'
import { useMe } from '../../../lib/manager'
import { Card, Empty, Facts, Hero, Row, Rows, Screen, Segments, T } from '../../../ui/kit'
import { ManagerBar } from '../../../ui/shared'

interface Split { label: string; n: number; amount: number }
interface Sales {
  total: { n: number; amount: number; commission: number; online: number }; by_router: Split[]; by_vendor: Split[]; by_plan: Split[]; more: boolean
  list: { id: number; ticket_id: number; code: string; plan: string; router: string; seller: string; amount: number; sold_at: string; timezone: string }[]
}

export default function SalesScreen() {
  const { org } = useMe()
  const router = useRouter()
  const [span, setSpan] = useState('jour')
  const today = isoDay(org.timezone)
  const start = span === 'jour' ? today : span === 'semaine' ? isoDay(org.timezone, 6) : `${today.slice(0, 8)}01`
  const from = useData<Sales>(`/api/v1/ventes?du=${start}&au=${today}`)
  const d = from.data
  const split = (title: string, rows: Split[]) => <Card title={title}><Rows>{rows.map((r, i) => <Row key={r.label + i} first={!i} title={r.label} sub={plural(r.n, 'ticket')} right={money(r.amount, org)} />)}</Rows></Card>
  return <Screen from={{ ...from, data: true }} top={<ManagerBar title="Ventes" />}>
    <Segments value={span} onChange={setSpan} list={[{ value: 'jour', label: 'Aujourd’hui' }, { value: 'semaine', label: '7 jours' }, { value: 'mois', label: 'Ce mois-ci' }]} />
    {!d ? <T muted>{from.error ? '' : 'Lecture des ventes…'}</T> : !d.total.n ? <Empty title="Aucune vente" help="Une vente apparaît à la première connexion d’un ticket." /> : <>
      <Hero label="Total" value={money(d.total.amount, org)} sub={plural(d.total.n, 'ticket')} />
      <Card><Facts list={[['Commissions', money(d.total.commission, org)], ['Payé en ligne', money(d.total.online, org)]]} /></Card>
      {split('Par vendeur', d.by_vendor)}{split('Par routeur', d.by_router)}{split('Par forfait', d.by_plan)}
      <Card title="Détail"><Rows>{d.list.map((s, i) => <Row key={s.id} first={!i} code title={s.code} sub={`${s.plan} · ${s.seller} · ${when(s.sold_at, s.timezone)}`} right={money(s.amount, org)} onPress={() => router.push({ pathname: '/gerant/ticket/[id]', params: { id: String(s.ticket_id) } })} />)}</Rows>
        {d.more ? <T muted small>Les 50 dernières ventes. La liste complète est sur le site, en PDF ou Excel.</T> : null}</Card></>}
  </Screen>
}
