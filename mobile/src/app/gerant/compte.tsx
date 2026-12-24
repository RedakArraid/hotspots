import { siteOf } from '../../lib/address'
import { useMe } from '../../lib/manager'
import { useSession } from '../../lib/session'
import { ask, Button, Card, Facts, openLink, Screen, T } from '../../ui/kit'

export default function Account() {
  const me = useMe()
  const { session, signOut } = useSession()
  return <Screen>
    <Card><Facts list={[['Nom', me.name], ['Compte', me.org.name], ['Adresse e-mail', me.email], ...(me.org.left_d === null ? [] : [['Abonnement', me.org.unpaid ? 'Terminé' : me.org.left_d === 0 ? 'Se termine ce soir' : `Encore ${me.org.left_d} jours`] as [string, string]])]} /></Card>
    <T muted small>Les forfaits, les paiements, les réglages et l’abonnement se gèrent sur le site.</T>
    <Button quiet label="Ouvrir le site" onPress={() => openLink(`${siteOf(session!.server)}/app`)} />
    <Button quiet label="Se déconnecter" onPress={() => ask('Se déconnecter ?', 'Il faudra votre mot de passe pour revenir.', 'Se déconnecter', () => void signOut())} />
    <T muted small>{siteOf(session!.server).replace(/^https?:\/\//, '')}</T>
  </Screen>
}
