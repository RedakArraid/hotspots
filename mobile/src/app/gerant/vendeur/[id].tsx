import { useLocalSearchParams, useRouter } from 'expo-router'
import { useState } from 'react'
import { Share } from 'react-native'
import { useAction, useData } from '../../../lib/data'
import { money, plural, when, whatsapp } from '../../../lib/format'
import { useMe } from '../../../lib/manager'
import type { VendorRow } from '../../../lib/vendor'
import { ask, Badge, Button, Card, Facts, Field, Hero, Note, openLink, Row, Rows, Screen, T } from '../../../ui/kit'

interface Detail extends VendorRow {
  payments: { id: number; amount: number; note: string; created_at: string; cancelled_at: string | null }[]
  sales: { id: number; ticket_id: number; sold_at: string; amount: number; plan: string; code: string; router: string; timezone: string }[]
}

export default function Vendor() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { org, can } = useMe()
  const router = useRouter()
  const from = useData<Detail>(`/api/v1/vendeurs/${id}`)
  const { send, busy, error } = useAction()
  const [typed, setTyped] = useState<string>()
  const [note, setNote] = useState('')
  const [said, setSaid] = useState('')
  const [invite, setInvite] = useState<{ link: string; message: string }>()
  const v = from.data
  const unit = 10 ** org.decimals
  const sum = typed ?? (v && v.debt > 0 ? String(v.debt / unit).replace('.', ',') : '')

  const collect = async () => {
    const done = await send(`/app/vendeurs/${id}/encaisser`, { amount: sum, note })
    if (!done) return
    setTyped(undefined); setNote(''); setSaid(`Versement de ${sum} ${org.currency} enregistré.`)
    await from.refresh()
  }
  const act = async (path: string, form = {}) => { const done = await send(`/app/vendeurs/${id}/${path}`, form); if (done) { setSaid(done.message); await from.refresh() } }
  const reminder = v && `Bonjour ${v.name}, vous devez ${money(v.debt, org)} à ${org.name} pour ${plural(v.sold_n, 'ticket vendu', 'tickets vendus')}. Merci de passer régler.`

  return <Screen from={from}>{v ? <>
    <T title>{v.name}</T>
    {said ? <Note tone="ok">{said}</Note> : null}{error ? <Note tone="bad">{error}</Note> : null}
    <Hero label={v.debt < 0 ? 'Avance du vendeur' : 'Doit'} value={money(Math.abs(v.debt), org)} sub={`${plural(v.sold_n, 'ticket vendu', 'tickets vendus')} : ${money(v.sold, org)}, moins ${money(v.commission, org)} de commission et ${money(v.paid, org)} versés`} />
    <Card><Facts list={[['Tickets en main', `${v.stock_n}, soit ${money(v.stock, org)}`], ['Commission', `${String(v.commission_pct).replace('.', ',')} %`]]} /></Card>
    {can.actVendors ? <Card title="Encaisser">
      <Field label={`Montant reçu (${org.currency})`} value={sum} onChangeText={setTyped} keyboardType="decimal-pad" />
      <Field label="Note" value={note} onChangeText={setNote} placeholder="Espèces" maxLength={120} />
      <Button label="Enregistrer le versement" busy={busy} disabled={!sum.trim()} onPress={() => ask(`Enregistrer ${sum} ${org.currency} ?`, `Vous confirmez avoir reçu cette somme de ${v.name}.`, 'Enregistrer', () => void collect())} /></Card> : null}
    {v.phone && v.debt > 0 ? <Button quiet label="Rappeler sur WhatsApp" onPress={() => openLink(whatsapp(reminder!, v.phone))} /> : null}
    {can.createTickets && !v.archived ? <Button quiet label="Confier un nouveau lot" onPress={() => router.push({ pathname: '/gerant/lot/nouveau', params: { vendeur: id } })} /> : null}
    {can.actVendors && !v.archived ? <Card title="Accès à l’application" extra={v.suspended ? <Badge tone="bad" label="Suspendu" /> : v.access ? <Badge tone="ok" label="Actif" /> : <Badge tone="off" label="Pas encore donné" />}>
      {v.phone ? <>
        <T muted small>Le lien sert une fois et expire dans 7 jours. Le vendeur y choisit son mot de passe, puis se connecte ici avec son numéro.</T>
        {invite ? <><T code small>{invite.link}</T><Button label="Envoyer par WhatsApp" onPress={() => openLink(whatsapp(invite.message, v.phone))} /><Button quiet label="Envoyer autrement (SMS…)" onPress={() => { Share.share({ message: invite.message }).catch(() => {}) }} /></>
          : <Button quiet busy={busy} label={v.access ? 'Nouveau lien d’accès' : 'Donner un accès'} onPress={async () => setInvite(await send<{ link: string; message: string }>(`/app/vendeurs/${id}/acces`))} />}
        <Button quiet danger={!v.suspended} busy={busy} label={v.suspended ? 'Rétablir ce vendeur' : 'Suspendre ce vendeur'} onPress={() => v.suspended ? void act('suspendre', { on: '0' }) : ask(`Suspendre ${v.name} ?`, 'Il ne pourra plus vendre depuis son téléphone. Ses tickets déjà remis marchent encore.', 'Suspendre', () => void act('suspendre', { on: '1' }), true)} />
      </> : <T muted>Ajoutez d’abord son numéro de téléphone sur le site : il lui sert d’identifiant.</T>}</Card> : null}
    {v.payments.length ? <Card title="Versements"><Rows>{v.payments.map((p, i) => <Row key={p.id} first={!i} strike={!!p.cancelled_at} title={money(p.amount, org)} sub={[when(p.created_at, org.timezone), p.note, p.cancelled_at && 'annulé'].filter(Boolean).join(' · ')} />)}</Rows></Card> : null}
    {v.sales.length ? <Card title="Dernières ventes"><Rows>{v.sales.map((s, i) => <Row key={s.id} first={!i} code title={s.code} sub={`${s.plan} · ${s.router} · ${when(s.sold_at, s.timezone)}`} right={money(s.amount, org)} onPress={() => router.push({ pathname: '/gerant/ticket/[id]', params: { id: String(s.ticket_id) } })} />)}</Rows></Card> : null}
  </> : null}</Screen>
}
