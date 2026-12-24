import { siteOf } from '../../../lib/address'
import { useRouter } from 'expo-router'
import { useData } from '../../../lib/data'
import { type RouterRow } from '../../../lib/manager'
import { useSession } from '../../../lib/session'
import { Button, Card, Empty, openLink, Row, Rows, Screen, T } from '../../../ui/kit'
import { ManagerBar, routerLine, StateBadge } from '../../../ui/shared'

export default function Routers() {
  const from = useData<RouterRow[]>('/api/v1/routeurs')
  const router = useRouter()
  const { session } = useSession()
  return <Screen from={from} top={<ManagerBar title="Routeurs" />}>{from.data?.length ? <><Card><Rows>{from.data.map((r, i) => <Row key={r.id} first={!i} title={r.name} sub={[r.place, routerLine(r)].filter(Boolean).join(' · ')} right={<StateBadge state={r.state} />} onPress={() => router.push({ pathname: '/gerant/routeur/[id]', params: { id: String(r.id) } })} />)}</Rows></Card>
    <T muted small>Un nouveau routeur s’ajoute depuis le site, sur l’ordinateur qui ouvre WinBox.</T></>
    : <Empty title="Aucun routeur" help="Ajoutez votre premier routeur depuis le site, sur l’ordinateur qui ouvre WinBox."><Button quiet label="Ouvrir le site" onPress={() => openLink(`${siteOf(session!.server)}/app/routeurs`)} /></Empty>}</Screen>
}
