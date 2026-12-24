import { siteOf } from '../../../lib/address'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useData } from '../../../lib/data'
import { plural, when } from '../../../lib/format'
import { type BatchRow, type TicketRow } from '../../../lib/manager'
import { useSession } from '../../../lib/session'
import { Button, Card, Facts, Note, openLink, Row, Rows, Screen, T } from '../../../ui/kit'
import { TicketBadge } from '../../../ui/shared'

export default function Batch() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const router = useRouter()
  const { session } = useSession()
  const from = useData<BatchRow & { used_n: number; waiting: number; tickets: TicketRow[]; more: boolean }>(`/api/v1/lots/${id}`)
  const b = from.data
  return <Screen from={from}>{b ? <>
    <T title>{b.name || `${plural(b.qty, 'ticket')} ${b.plan}`}</T>
    {b.waiting ? <Note tone="wait">{`${plural(b.waiting, 'ticket est', 'tickets sont')} encore en route vers le routeur. Attendez avant de les vendre.`}</Note> : null}
    <Card><Facts list={[['Forfait', b.plan], ['Routeur', b.router], ['Vendeur', b.vendor ?? 'Aucun'], ['Créé', when(b.created_at, b.timezone)], ['Pas utilisés', b.left_n], ['Utilisés', b.used_n]]} /></Card>
    <Button quiet label="Imprimer depuis le site" onPress={() => openLink(`${siteOf(session!.server)}/app/tickets/lots/${b.id}`)} />
    <Card title="Codes"><Rows>{b.tickets.map((t, i) => <Row key={t.id} first={!i} code title={t.code} right={<TicketBadge t={t} />} onPress={() => router.push({ pathname: '/gerant/ticket/[id]', params: { id: String(t.id) } })} />)}</Rows>
      {b.more ? <T muted small>Les 100 derniers codes du lot. Les autres sont sur le site.</T> : null}</Card>
  </> : null}</Screen>
}
