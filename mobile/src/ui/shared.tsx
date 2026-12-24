import { siteOf } from '../lib/address'
import { useRouter } from 'expo-router'
import { plural, roughly } from '../lib/format'
import { useMeData, type RouterRow, type TicketRow } from '../lib/manager'
import { Badge, BarButton, Button, Note, openLink, TopBar } from './kit'
import { useSession } from '../lib/session'

/** Haut de chaque onglet du gérant : titre, alertes, compte. */
export function ManagerBar({ title }: { title: string }) {
  const { data: me, refresh } = useMeData()
  const router = useRouter()
  return <TopBar title={title} sub={me?.org.name}>
    {me?.can.notices ? <BarButton icon="bell" label="Alertes" count={me.unseen} onPress={() => { router.push('/gerant/alertes'); setTimeout(() => void refresh(), 3000) }} /> : null}
    <BarButton icon="vendor" label="Mon compte" onPress={() => router.push('/gerant/compte')} /></TopBar>
}

export function AccountNote() {
  const { data: me } = useMeData()
  const { session } = useSession()
  if (!me) return null
  const { org } = me
  if (org.suspended) return <Note tone="bad">Ce compte est suspendu. Les tickets déjà vendus fonctionnent, mais vous ne pouvez pas en créer.</Note>
  if (!org.unpaid) return null
  return <><Note tone="bad">Votre abonnement est terminé. Les tickets déjà créés fonctionnent, mais vous ne pouvez pas en créer d’autres.</Note><Button quiet label="Renouveler sur le site" onPress={() => openLink(`${siteOf(session!.server)}/app/abonnement`)} /></>
}

export const StateBadge = ({ state }: { state: RouterRow['state'] }) => state === 'online' ? <Badge tone="ok" label="En ligne" /> : state === 'offline' ? <Badge tone="bad" label="Hors ligne" /> : <Badge tone="wait" label="À relier" />
export const routerLine = (r: RouterRow) => r.state === 'offline' ? `Sans réponse depuis ${r.last_seen ? roughly((Date.now() - Date.parse(r.last_seen)) / 1000) : 'longtemps'}` : r.state === 'pending' ? 'Pas encore relié' : plural(r.active_count, 'client connecté', 'clients connectés')

export function TicketBadge({ t }: { t: Pick<TicketRow, 'status' | 'suspended'> }) {
  if (t.suspended && (t.status === 'new' || t.status === 'active')) return <Badge tone="bad" label="Suspendu" />
  const [label, tone] = ({ new: ['Pas utilisé', 'off'], active: ['En cours', 'ok'], expired: ['Terminé', 'wait'], deleted: ['Supprimé', 'bad'] } as const)[t.status]
  return <Badge tone={tone} label={label} />
}
