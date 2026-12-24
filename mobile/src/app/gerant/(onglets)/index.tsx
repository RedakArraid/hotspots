import { Redirect, useRouter } from 'expo-router'
import { useData } from '../../../lib/data'
import { money, plural, when } from '../../../lib/format'
import { useMe, type RouterRow } from '../../../lib/manager'
import { Bars, type Day } from '../../../ui/chart'
import { Card, Facts, Hero, Row, Rows, Screen } from '../../../ui/kit'
import { AccountNote, ManagerBar, routerLine, StateBadge } from '../../../ui/shared'

interface Home {
  today: number; today_n: number; last_week: number; this_month: number; to_collect: number | null; connected: number; days: Day[]; routers: RouterRow[]
  low: { id: number; router_id: number; name: string; router: string; left_n: number; week_n: number }[]
  last: { amount: number; sold_at: string; ticket_id: number; plan: string; router: string; timezone: string; by: string }[]
}

export default function HomeScreen() {
  const me = useMe()
  const from = useData<Home>(me.can.home ? '/api/v1/accueil' : null)
  const router = useRouter()
  if (!me.can.home) return <Redirect href="/gerant/routeurs" />
  const d = from.data
  const diff = d ? d.today - d.last_week : 0
  return <Screen from={from} top={<ManagerBar title="Accueil" />}>{d ? <>
    <AccountNote />
    <Hero label="Ventes du jour" value={money(d.today, me.org)} sub={`${plural(d.today_n, 'ticket')}${d.today || d.last_week ? ` · ${diff ? `${money(Math.abs(diff), me.org)} de ${diff > 0 ? 'plus' : 'moins'} que` : 'comme'} la semaine dernière à la même heure` : ''}`} />
    <Card><Facts list={[['Ce mois-ci', money(d.this_month, me.org)], ['Clients connectés', d.connected], ...(d.to_collect === null ? [] : [['À encaisser', money(d.to_collect, me.org)] as [string, string]])]} /></Card>
    <Card title={`Ventes des ${d.days.length} derniers jours`}><Bars days={d.days} unit={me.org} /></Card>
    {d.routers.length ? <Card title="Routeurs"><Rows>{d.routers.slice(0, 6).map((r, i) => <Row key={r.id} first={!i} title={r.name} sub={routerLine(r)} right={<StateBadge state={r.state} />} onPress={() => router.push({ pathname: '/gerant/routeur/[id]', params: { id: String(r.id) } })} />)}</Rows></Card> : null}
    {d.low.length ? <Card title="Stock bientôt épuisé"><Rows>{d.low.map((s, i) => <Row key={`${s.id}-${s.router_id}`} first={!i} title={s.name} sub={`${s.router} · ${plural(s.left_n, 'ticket restant', 'tickets restants')}, ${plural(s.week_n, 'utilisé')} en 7 jours`}
      onPress={me.can.createTickets ? () => router.push({ pathname: '/gerant/lot/nouveau', params: { plan: String(s.id), routeur: String(s.router_id) } }) : undefined} />)}</Rows></Card> : null}
    {d.last.length ? <Card title="Dernières ventes"><Rows>{d.last.map((s, i) => <Row key={`${s.ticket_id}-${s.sold_at}`} first={!i} title={s.plan} sub={`${s.router} · ${s.by} · ${when(s.sold_at, s.timezone)}`} right={money(s.amount, me.org)} onPress={() => router.push({ pathname: '/gerant/ticket/[id]', params: { id: String(s.ticket_id) } })} />)}</Rows></Card> : null}
  </> : null}</Screen>
}
