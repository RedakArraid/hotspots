import type { ComponentProps } from 'react'
import type { Tabs } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Icon, type IconName } from './kit'
import { useTheme } from './theme'

type Options = Exclude<ComponentProps<typeof Tabs>['screenOptions'], ((...a: never[]) => unknown) | undefined>
export function useTabStyle(): Options {
  const c = useTheme()
  const { bottom } = useSafeAreaInsets()
  return { headerShown: false, tabBarActiveTintColor: c.link, tabBarInactiveTintColor: c.muted, tabBarStyle: { backgroundColor: c.card, borderTopColor: c.line, height: 58 + bottom, paddingTop: 4 }, tabBarLabelStyle: { fontSize: 12 }, sceneStyle: { backgroundColor: c.bg } }
}
export const tab = (title: string, name: IconName, shown = true): Options => ({ title, tabBarIcon: ({ color, size }) => <Icon name={name} color={String(color)} size={size} />, ...(!shown && { href: null }) })
