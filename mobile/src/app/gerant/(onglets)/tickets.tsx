import { useRouter } from 'expo-router'
import { useEffect, useState } from 'react'
import { useData } from '../../../lib/data'
import { plural, when } from '../../../lib/format'
import { useMe, type BatchRow, type TicketRow } from '../../../lib/manager'
import { Button, Card, Empty, Field, Row, Rows, Screen, T } from '../../../ui/kit'
import { AccountNote, ManagerBar, TicketBadge } from '../../../ui/shared'

export default function Tickets() {
  const { can } = useMe()
  const router = useRouter()
  const [typed, setTyped] = useState('')
  const [search, setSearch] = useState('')
  useEffect(() => { const t = setTimeout(() => setSearch(typed.trim()), 400); return () => clearTimeout(t) }, [typed])
  const batches = useData<{ list: BatchRow[]; more: boolean }>('/api/v1/lots')
  const found = useData<{ list: TicketRow[]; more: boolean }>(search ? `/api/v1/tickets?q=${encodeURIComponent(search)}` : null, { keep: false })
  return <Screen from={{ ...(search ? found : batches), data: true }} top={<ManagerBar title="Tickets" />}>
    <AccountNote />
    {can.createTickets ? <Button label="Créer des tickets" onPress={() => router.push('/gerant/lot/nouveau')} /> : null}
    <Field label="Chercher un ticket" value={typed} onChangeText={setTyped} placeholder="Code ou adresse MAC" autoCapitalize="none" autoCorrect={false} code />
    {search ? (found.data ? (found.data.list.length ? <Card><Rows>{found.data.list.map((t, i) => <Row key={t.id} first={!i} code title={t.code} sub={`${t.plan} · ${t.router}`} right={<TicketBadge t={t} />} onPress={() => router.push({ pathname: '/gerant/ticket/[id]', params: { id: String(t.id) } })} />)}</Rows>
      {found.data.more ? <T muted small>Seuls les 100 premiers sont affichés. Tapez plus de caractères.</T> : null}</Card> : <T>Aucun ticket ne correspond.</T>) : <T muted>{found.error ? '' : 'Recherche…'}</T>)
      : batches.data ? (batches.data.list.length ? <Card title="Derniers lots"><Rows>{batches.data.list.map((b, i) => <Row key={b.id} first={!i} title={b.name || `${plural(b.qty, 'ticket')} ${b.plan}`} sub={[b.name && `${plural(b.qty, 'ticket')} ${b.plan}`, b.router, b.vendor ?? 'Sans vendeur', when(b.created_at, b.timezone)].filter(Boolean).join(' · ')}
        right={b.left_n ? plural(b.left_n, 'restant') : 'Épuisé'} onPress={() => router.push({ pathname: '/gerant/lot/[id]', params: { id: String(b.id) } })} />)}</Rows></Card> : <Empty title="Aucun ticket" help="Créez un lot, puis confiez-le à un vendeur ou envoyez les codes un par un." />) : <T muted>{batches.error ? '' : 'Lecture des lots…'}</T>}
  </Screen>
}
