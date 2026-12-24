import { useData } from '../../lib/data'
import { when } from '../../lib/format'
import { useMe } from '../../lib/manager'
import { Badge, Card, Empty, Row, Rows, Screen, T } from '../../ui/kit'

export default function Notices() {
  const { org } = useMe()
  const from = useData<{ id: number; text: string; at: string; fresh: boolean }[]>('/api/v1/alertes', { every: 60 })
  return <Screen from={from}>{from.data?.length ? <><Card><Rows>{from.data.map((n, i) => <Row key={n.id} first={!i} plain title={n.text} sub={when(n.at, org.timezone)} right={n.fresh ? <Badge tone="wait" label="Nouveau" /> : null} />)}</Rows></Card>
    <T muted small>Pour être prévenu quand l’application est fermée, reliez Telegram dans les réglages du site.</T></>
    : <Empty title="Aucune alerte" help="Coupures, retours en ligne, ventes en ligne et rappels d’abonnement apparaîtront ici." />}</Screen>
}
