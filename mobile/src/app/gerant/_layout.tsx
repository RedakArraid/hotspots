import { Stack } from 'expo-router'
import { ManagerProvider, useMeData } from '../../lib/manager'
import { useSession } from '../../lib/session'
import { Button, Screen, TopBar } from '../../ui/kit'
import { TITLE, useTheme } from '../../ui/theme'

function Screens() {
  const c = useTheme()
  const me = useMeData()
  const { signOut } = useSession()
  if (!me.data) return <Screen from={me} top={<TopBar title="Wifizone" />} footer={me.error ? <Button quiet label="Se déconnecter" onPress={() => void signOut()} /> : null}>{null}</Screen>
  return <Stack screenOptions={{ headerStyle: { backgroundColor: c.indigo }, headerTintColor: '#fff', headerTitleStyle: { fontFamily: TITLE }, headerBackTitle: 'Retour', contentStyle: { backgroundColor: c.bg } }}>
    <Stack.Screen name="(onglets)" options={{ headerShown: false }} />
    <Stack.Screen name="alertes" options={{ title: 'Alertes' }} />
    <Stack.Screen name="compte" options={{ title: 'Mon compte' }} />
    <Stack.Screen name="lot/nouveau" options={{ title: 'Créer des tickets' }} />
    <Stack.Screen name="lot/[id]" options={{ title: 'Lot' }} />
    <Stack.Screen name="ticket/[id]" options={{ title: 'Ticket' }} />
    <Stack.Screen name="routeur/[id]" options={{ title: 'Routeur' }} />
    <Stack.Screen name="vendeur/[id]" options={{ title: 'Vendeur' }} />
  </Stack>
}

export default function Layout() {
  const { session } = useSession()
  if (session?.role !== 'gerant') return null
  return <ManagerProvider key={session.token}><Screens /></ManagerProvider>
}
