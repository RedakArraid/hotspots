import { useRouter } from 'expo-router'
import { useState } from 'react'
import { useAction, useData } from '../../../lib/data'
import { money, plural } from '../../../lib/format'
import { useMe } from '../../../lib/manager'
import type { VendorRow } from '../../../lib/vendor'
import { Button, Card, Empty, Field, Hero, Note, Row, Rows, Screen } from '../../../ui/kit'
import { ManagerBar } from '../../../ui/shared'

export default function Vendors() {
  const me = useMe()
  const from = useData<VendorRow[]>(me.can.vendors ? '/api/v1/vendeurs' : null)
  const router = useRouter()
  const { send, busy, error } = useAction()
  const [form, setForm] = useState<{ name: string; phone: string; commission: string } | null>(null)
  const show = (id: string) => router.push({ pathname: '/gerant/vendeur/[id]', params: { id } })
  const add = async () => {
    const done = await send('/app/vendeurs/nouveau', form!)
    if (done) { setForm(null); show(/\d+$/.exec(done.url)![0]) }
  }
  const list = from.data ?? []
  return <Screen from={from} top={<ManagerBar title="Vendeurs" />}>
    {list.length ? <Hero label="À encaisser" value={money(list.reduce((n, v) => n + Math.max(0, v.debt), 0), me.org)} /> : null}
    {list.length ? <Card><Rows>{list.map((v, i) => <Row key={v.id} first={!i} title={v.name} sub={`${plural(v.stock_n, 'ticket')} en main${v.archived ? ' · retiré' : v.suspended ? ' · suspendu' : ''}`} right={v.debt < 0 ? `${money(-v.debt, me.org)} d’avance` : money(v.debt, me.org)} onPress={() => show(String(v.id))} />)}</Rows></Card>
      : <Empty title="Aucun vendeur" help="Confiez des tickets à un vendeur : sa dette se calcule toute seule, à chaque ticket utilisé." />}
    {!me.can.actVendors ? null : form ? <Card title="Nouveau vendeur">
      <Field label="Nom" value={form.name} onChangeText={(name) => setForm({ ...form, name })} maxLength={60} />
      <Field label="Téléphone" value={form.phone} onChangeText={(phone) => setForm({ ...form, phone })} keyboardType="phone-pad" hint="Il lui sert d’identifiant pour ouvrir l’application." />
      <Field label="Commission (%)" value={form.commission} onChangeText={(commission) => setForm({ ...form, commission })} keyboardType="decimal-pad" hint="La part que le vendeur garde sur chaque ticket." />
      {error ? <Note tone="bad">{error}</Note> : null}
      <Button label="Ajouter" busy={busy} disabled={!form.name.trim()} onPress={() => void add()} /><Button quiet label="Annuler" onPress={() => setForm(null)} /></Card>
      : <Button quiet label="Ajouter un vendeur" onPress={() => setForm({ name: '', phone: '', commission: '10' })} />}
  </Screen>
}
