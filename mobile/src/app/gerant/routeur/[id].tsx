import { useLocalSearchParams } from 'expo-router'
import { useState } from 'react'
import { useAction, useData } from '../../../lib/data'
import { duration, plural, roughly, volume, when } from '../../../lib/format'
import { useMe, type RouterRow } from '../../../lib/manager'
import { ask, Button, Card, Facts, Note, Row, Rows, Screen, T } from '../../../ui/kit'
import { routerLine, StateBadge } from '../../../ui/shared'

interface Detail extends RouterRow {
  board: string | null; version: string | null; uptime_s: number | null; clock_ok: boolean | null; waiting: number
  active_list: { code: string; mac: string; s: number; up: number; down: number }[]; events: { id: number; kind: 'online' | 'offline' | 'restart'; at: string; gap_s: number | null }[]
}
const KIND = { online: 'En ligne', offline: 'Hors ligne', restart: 'Redémarrage' }

export default function RouterScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { can } = useMe()
  const from = useData<Detail>(`/api/v1/routeurs/${id}`, { every: 15 })
  const { send, busy, error } = useAction()
  const [said, setSaid] = useState('')
  const r = from.data
  const act = async (path: string, form = {}) => { const done = await send(`/app/routeurs/${id}/${path}`, form); if (done) { setSaid(done.message); await from.refresh() } }
  const on = r?.state === 'online'
  return <Screen from={from}>{r ? <>
    <T title>{r.name}</T>
    {said ? <Note tone="ok">{said}</Note> : null}{error ? <Note tone="bad">{error}</Note> : null}
    {r.state === 'offline' ? <Note tone="bad">{`${routerLine(r)}. Les tickets déjà actifs continuent si le routeur est allumé. Les nouveaux partiront dès son retour.`}</Note> : null}
    {on && !r.clock_ok ? <Note tone="wait">L’heure du routeur n’est pas encore confirmée. Le décompte des nouveaux tickets démarrera ensuite.</Note> : null}
    {r.waiting ? <Note tone="wait">{`${plural(r.waiting, 'ordre en attente', 'ordres en attente')} d’envoi au routeur.`}</Note> : null}
    <Card><Facts list={[['État', <StateBadge key="e" state={r.state} />], ['Allumé depuis', on && r.uptime_s ? roughly(r.uptime_s) : 'Inconnu'], ['Lieu', r.place || 'Non précisé'], ['Modèle', r.board ?? 'Inconnu'], ['RouterOS', r.version ?? 'Inconnu']]} /></Card>
    <Card title={`Clients connectés : ${r.active_count}`}>{r.active_list.length ? <Rows>{r.active_list.map((a, i) => <Row key={a.code + a.mac} first={!i} code title={a.code} sub={`${duration(a.s)} · ${volume(a.up + a.down)} · ${a.mac}`}
      right={can.actRouters && on ? <Button quiet label="Déconnecter" busy={busy} onPress={() => ask(`Déconnecter ${a.code} ?`, 'Le client peut revenir tant que son ticket est valable.', 'Déconnecter', () => void act('deconnecter', { code: a.code }))} /> : null} />)}</Rows> : <T muted>Personne n’est connecté en ce moment.</T>}
      {r.active_count > r.active_list.length ? <T muted small>{`Seuls les ${r.active_list.length} premiers sont affichés.`}</T> : null}</Card>
    {r.events.length ? <Card title="Coupures et redémarrages"><Rows>{r.events.map((e, i) => <Row key={e.id} first={!i} title={`${KIND[e.kind]}${e.kind === 'online' && e.gap_s ? ` après ${roughly(e.gap_s)}` : ''}`} right={<T muted small>{when(e.at, r.timezone)}</T>} />)}</Rows></Card> : null}
    {can.actRouters && on ? <Button danger busy={busy} label="Redémarrer le routeur" onPress={() => ask(`Redémarrer ${r.name} ?`, 'Les clients seront coupés environ deux minutes.', 'Redémarrer', () => void act('redemarrer'), true)} /> : null}
  </> : null}</Screen>
}
