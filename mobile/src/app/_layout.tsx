import { BricolageGrotesque_700Bold, useFonts } from '@expo-google-fonts/bricolage-grotesque'
import { Stack } from 'expo-router'
import * as SplashScreen from 'expo-splash-screen'
import { StatusBar } from 'expo-status-bar'
import { useEffect } from 'react'
import { SessionProvider, useSession } from '../lib/session'
import { TITLE, useTheme } from '../ui/theme'

void SplashScreen.preventAutoHideAsync()

function Screens() {
  const { ready, session } = useSession()
  const [fonts, failed] = useFonts({ BricolageGrotesque_700Bold })
  const c = useTheme()
  const shown = ready && (fonts || !!failed)
  useEffect(() => { if (shown) void SplashScreen.hideAsync() }, [shown])
  if (!shown) return null
  return <>
    <StatusBar style="light" />
    <Stack screenOptions={{ headerShown: false, headerStyle: { backgroundColor: c.indigo }, headerTintColor: '#fff', headerTitleStyle: { fontFamily: TITLE }, contentStyle: { backgroundColor: c.bg } }}>
      <Stack.Protected guard={!session}><Stack.Screen name="connexion" /></Stack.Protected>
      <Stack.Protected guard={session?.role === 'gerant'}><Stack.Screen name="gerant" /></Stack.Protected>
      <Stack.Protected guard={session?.role === 'vendeur'}><Stack.Screen name="vendeur" /></Stack.Protected>
    </Stack>
  </>
}

export default function Root() {
  return <SessionProvider><Screens /></SessionProvider>
}
