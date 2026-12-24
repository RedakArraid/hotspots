import { siteOf } from '../../../lib/address'
import { money, plural, when } from '../../../lib/format'
import { useSession } from '../../../lib/session'
import { useVendor } from '../../../lib/vendor'
import { ask, Button, Card, Facts, Hero, openLink, Row, Rows, Screen, T, TopBar } from '../../../ui/kit'

export default function Account() {
  const v = useVendor()
  const { signOut, session } = useSession()
  const d = v.data
  const leave = <Button quiet label="Se déconnecter" onPress={() => ask('Se déconnecter ?', v.waiting ? `${plural(v.waiting, 'opération n’est pas encore partie', 'opérations ne sont pas encore parties')}. Elles restent sur ce téléphone et partiront quand vous vous reconnecterez ici.` : 'Il faudra votre mot de passe pour revenir.', 'Se déconnecter', () => void signOut())} />
  return <>
    <Screen from={v} top={<TopBar title={d?.vendor.name ?? 'Mon compte'} sub={d?.org.name} />}>{d ? <>
      <Hero label={d.vendor.debt < 0 ? 'Votre avance' : 'À verser au gérant'} value={money(Math.abs(d.vendor.debt), d.org)} />
      <Card><Facts list={[['Votre commission', `${money(d.vendor.commission, d.org)} (${String(d.vendor.commission_pct).replace('.', ',')} %)`], ['Tickets en main', `${d.vendor.stock_n}, soit ${money(d.vendor.stock, d.org)}`], ...(d.vendor.credit_limit ? [['Votre plafond', money(d.vendor.credit_limit, d.org)] as [string, string]] : [])]} /></Card>
      {d.payments.length ? <Card title="Vos versements"><Rows>{d.payments.map((p, i) => <Row key={p.id} first={!i} title={when(p.created_at, d.org.timezone)} sub={p.note} right={money(p.amount, d.org)} />)}</Rows></Card> : null}
      {d.org.phone ? <Button quiet label="Appeler le gérant" onPress={() => openLink(`tel:+${d.org.phone}`)} /> : null}
      {leave}<T muted small>{siteOf(session!.server).replace(/^https?:\/\//, '')}</T>
    </> : null}</Screen>
    {d ? null : leave}
  </>
}
