import { Stack } from 'expo-router'
import { useSession } from '../../lib/session'
import { VendorProvider } from '../../lib/vendor'
import { TITLE, useTheme } from '../../ui/theme'

export default function Layout() {
  const { session } = useSession()
  const c = useTheme()
  if (session?.role !== 'vendeur') return null
  return <VendorProvider key={session.token}>
    <Stack screenOptions={{ headerStyle: { backgroundColor: c.indigo }, headerTintColor: '#fff', headerTitleStyle: { fontFamily: TITLE }, headerBackTitle: 'Retour', contentStyle: { backgroundColor: c.bg } }}>
      <Stack.Screen name="(onglets)" options={{ headerShown: false }} />
      <Stack.Screen name="ticket/[id]" options={{ title: 'Ticket' }} />
    </Stack>
  </VendorProvider>
}
