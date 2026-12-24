import { useLocalSearchParams } from 'expo-router'
import { useState } from 'react'
import { useAction, useData } from '../../../lib/data'
import { FOREVER, money, planLine, volume, when } from '../../../lib/format'
import { useMe, type TicketRow } from '../../../lib/manager'
import { ask, Button, Card, Facts, Note, Screen } from '../../../ui/kit'
import { TicketBadge } from '../../../ui/shared'
import { GiveTicket, Stub } from '../../../ui/ticket'

export default function Ticket() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { org, can } = useMe()
  const from = useData<TicketRow & { host: string | null; password: string | null; mac: string | null; bytes: number; live: string | null }>(`/api/v1/tickets/${id}`)
  const { send, busy, error } = useAction()
  const [said, setSaid] = useState('')
  const t = from.data
  const act = async (path: string, form = {}) => { const done = await send(`/app/tickets/${id}/${path}`, form); if (done) { setSaid(done.message); await from.refresh() } }
  const usable = t?.status === 'new' || t?.status === 'active'
  return <Screen from={from}>{t ? <>
    {said ? <Note tone="ok">{said}</Note> : null}{error ? <Note tone="bad">{error}</Note> : null}
    {usable && !t.ready ? <Note tone="wait">Ce ticket est encore en route vers le routeur.</Note> : null}
    {usable && !t.suspended ? <GiveTicket org={org} ticket={t} /> : <Stub code={t.code} line={`${planLine(t.plan, t.duration_s)} · ${money(t.price, org)}`} />}
    <Card><Facts list={[['État', <TicketBadge key="e" t={t} />], ['Connecté sur', t.live ?? 'Pas en ce moment'], ['Routeur', t.router], ['Vendu par', t.seller], ['Première connexion', when(t.activated_at, t.timezone) || 'Pas encore'],
      ...(t.expires_at ? [['Fin', t.duration_s >= FOREVER ? 'Sans limite' : when(t.expires_at, t.timezone)] as [string, string]] : []), ...(t.mac ? [['Appareil', t.mac] as [string, string]] : []), ...(t.bytes ? [['Volume', volume(t.bytes)] as [string, string]] : [])]} /></Card>
    {usable && can.createTickets ? <>
      <Button quiet busy={busy} label={t.suspended ? 'Rétablir ce ticket' : 'Suspendre ce ticket'} onPress={() => void act('suspendre', { on: t.suspended ? '0' : '1' })} />
      {t.status === 'active' ? <Button danger busy={busy} label="Couper définitivement" onPress={() => ask(`Couper le ticket ${t.code} ?`, 'Le client perd le temps restant.', 'Couper', () => void act('couper'), true)} /> : null}</> : null}
  </> : null}</Screen>
}
