import { Tabs } from 'expo-router'
import { tab, useTabStyle } from '../../../ui/tabs'

export default function Layout() {
  return <Tabs screenOptions={useTabStyle()}>
    <Tabs.Screen name="index" options={tab('Vendre', 'ticket')} />
    <Tabs.Screen name="ventes" options={tab('Mes ventes', 'sales')} />
    <Tabs.Screen name="compte" options={tab('Mon compte', 'vendor')} />
  </Tabs>
}
