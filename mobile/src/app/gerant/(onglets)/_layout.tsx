import { Tabs } from 'expo-router'
import { useMe } from '../../../lib/manager'
import { tab, useTabStyle } from '../../../ui/tabs'

export default function Layout() {
  const { can } = useMe()
  return <Tabs screenOptions={useTabStyle()}>
    <Tabs.Screen name="index" options={tab('Accueil', 'home', can.home)} />
    <Tabs.Screen name="ventes" options={tab('Ventes', 'sales', can.sales)} />
    <Tabs.Screen name="tickets" options={tab('Tickets', 'ticket', can.tickets)} />
    <Tabs.Screen name="routeurs" options={tab('Routeurs', 'router', can.routers)} />
    <Tabs.Screen name="vendeurs" options={tab('Vendeurs', 'vendor', can.vendors)} />
  </Tabs>
}
