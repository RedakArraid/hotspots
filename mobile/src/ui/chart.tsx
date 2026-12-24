import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { dayLabel, money, plural, type Unit } from '../lib/format'
import { T } from './kit'
import { useTheme } from './theme'

export interface Day { day: string; n: number; amount: number }
/** Une seule série, une seule teinte. Le détail d'un jour s'affiche au toucher. */
export function Bars({ days, unit }: { days: Day[]; unit: Unit }) {
  const c = useTheme()
  const [picked, setPicked] = useState<string>()
  const max = Math.max(...days.map((d) => d.amount), 1)
  const day = days.find((d) => d.day === picked) ?? days.at(-1)!
  return <View style={{ gap: 10 }}>
    <T muted small>{`${dayLabel(day.day)} : `}<T small bold>{money(day.amount, unit)}</T>{`, ${plural(day.n, 'ticket')}`}</T>
    <View style={{ flexDirection: 'row', height: 130, gap: 3 }}>{days.map((d) => <Pressable key={d.day} accessibilityRole="button" accessibilityLabel={`${dayLabel(d.day)} : ${money(d.amount, unit)}, ${plural(d.n, 'ticket')}`} onPress={() => setPicked(d.day)} style={{ flex: 1, justifyContent: 'flex-end', alignItems: 'center', gap: 4 }}>
      <View style={{ width: '100%', maxWidth: 26, height: Math.max(2, 104 * d.amount / max), borderTopLeftRadius: 4, borderTopRightRadius: 4, backgroundColor: c.bar, opacity: d.day === day.day ? 1 : 0.45 }} />
      <T muted={d.day !== day.day} bold={d.day === day.day} style={{ fontSize: 11, lineHeight: 14 }}>{String(Number(d.day.slice(8)))}</T></Pressable>)}</View></View>
}
