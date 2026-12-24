import { useRouter } from 'expo-router'
import { money, plural, when } from '../../../lib/format'
import { useVendor } from '../../../lib/vendor'
import { Card, Empty, Facts, Row, Rows, Screen, T, TopBar } from '../../../ui/kit'

export default function Sales() {
  const v = useVendor()
  const router = useRouter()
  const d = v.data
  return <Screen from={v} top={<TopBar title="Mes ventes" sub={d?.org.name} />}>{d ? <>
    <Card><Facts list={[['Aujourd’hui', `${money(d.sales.today, d.org)}, ${plural(d.sales.today_n, 'ticket')}`], ['Ce mois-ci', money(d.sales.this_month, d.org)]]} /></Card>
    <T muted small>Une vente compte quand le client se connecte pour la première fois.</T>
    {v.history.length ? <Card><Rows>{v.history.map((t, i) => <Row key={t.id} first={!i} code title={t.code} right={money(t.price, d.org)} onPress={() => router.push({ pathname: '/vendeur/ticket/[id]', params: { id: String(t.id) } })}
      sub={`${t.plan} · ${when(t.handed_at ?? t.activated_at, t.timezone)}${t.waiting ? ' · à envoyer' : t.status === 'new' ? ' · pas encore utilisé' : ''}`} />)}</Rows></Card>
      : <Empty title="Aucune vente" help="Les tickets que vous remettez apparaîtront ici." />}
  </> : null}</Screen>
}
