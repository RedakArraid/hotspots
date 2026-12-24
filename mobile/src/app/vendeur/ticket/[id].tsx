import { useLocalSearchParams, useRouter } from 'expo-router'
import { useState } from 'react'
import { FOREVER, when } from '../../../lib/format'
import { useVendor } from '../../../lib/vendor'
import { ask, Button, Empty, Note, Screen, T } from '../../../ui/kit'
import { GiveTicket, Stub } from '../../../ui/ticket'

export default function Ticket() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const v = useVendor()
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const t = v.history.find((x) => String(x.id) === id)
  if (!v.data || !t) return <Screen><Empty title="Ticket introuvable" help="Il a été repris, ou il est trop ancien pour cet écran."><Button quiet label="Revenir" onPress={() => router.dismissTo('/vendeur')} /></Empty></Screen>
  const take = async () => { setBusy(true); await v.cancel(t); router.dismissTo('/vendeur') }
  return <Screen>
    {t.waiting ? <Note tone="wait">Vendu sans réseau. Le code marche déjà : la vente sera envoyée au retour du réseau.</Note> : null}
    {t.status === 'new' ? <>
      {t.ready ? null : <Note tone="wait">Activation sur le Wi-Fi, moins d’une minute…</Note>}
      <GiveTicket org={v.data.org} ticket={t} />
      <Button danger label="Le client ne l’a pas pris" busy={busy} onPress={() => ask('Reprendre ce ticket ?', 'Faites-le seulement si le client n’a pas vu le code.', 'Reprendre', () => void take(), true)} />
    </> : <><Stub code={t.code} line={t.plan} /><T>{`Première connexion : ${when(t.activated_at, t.timezone)}. ${t.duration_s >= FOREVER ? 'Sans limite de temps.' : `Fin : ${when(t.expires_at, t.timezone)}.`}`}</T></>}
    <Button quiet label="Vendre un autre ticket" onPress={() => router.dismissTo('/vendeur')} />
  </Screen>
}
