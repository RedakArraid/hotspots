import { useState, type ReactNode } from 'react'
import { ActivityIndicator, Alert, KeyboardAvoidingView, Linking, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View, type StyleProp, type TextInputProps, type TextStyle, type ViewStyle } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import Svg, { Path } from 'react-native-svg'
import { roughly } from '../lib/format'
import { TITLE, useTheme, type Tone } from './theme'

// Mêmes dessins que le menu du site : src/layout.ts à la racine.
const ICON = {
  home: 'M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  ticket: 'M3 7h18v3.5a1.8 1.8 0 0 0 0 3V17H3v-3.5a1.8 1.8 0 0 0 0-3zM14 7v2m0 2v2m0 2v2',
  vendor: 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4.4 3.6-7 8-7s8 2.6 8 7',
  sales: 'M4 20V11m6 9V4m6 16v-7m5 7H2',
  router: 'M4 14h16v6H4zM8 17h.01M12 14v-3M8.5 7.5a5 5 0 0 1 7 0M6 5a8.500 8.500 0 0 1 12 0',
  bell: 'M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15zM10 21h4',
  next: 'M9 5l7 7-7 7',
  back: 'M15 5l-7 7 7 7',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM16 16l5 5',
}
export type IconName = keyof typeof ICON
export const Icon = ({ name, color, size = 24 }: { name: IconName; color: string; size?: number }) => (
  <Svg width={size} height={size} viewBox="0 0 24 24"><Path d={ICON[name]} stroke={color} strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" fill="none" /></Svg>
)

export function T({ children, style, title, muted, small, bold, right, code, lines }: { children: ReactNode; style?: StyleProp<TextStyle>; title?: boolean; muted?: boolean; small?: boolean; bold?: boolean; right?: boolean; code?: boolean; lines?: number }) {
  const c = useTheme()
  return <Text numberOfLines={lines} style={[{ color: muted ? c.muted : c.ink, fontSize: small ? 14 : 16, lineHeight: small ? 20 : 23 }, bold && { fontWeight: '600' }, title && { fontFamily: TITLE, fontSize: 20, lineHeight: 26 }, right && { textAlign: 'right' },
    code && { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }) }, style]}>{children}</Text>
}

export function Note({ tone, children }: { tone: Tone; children: ReactNode }) {
  const c = useTheme()
  return <View accessibilityLiveRegion="polite" style={{ backgroundColor: c[`${tone}Bg`], borderRadius: 10, paddingHorizontal: 14, paddingVertical: 12, gap: 8 }}><T style={{ color: c[tone] }}>{children}</T></View>
}

interface Freshness { at: number; error: { message: string } | null; busy: boolean; refresh: () => Promise<void>; data?: unknown }

/** Écran qui défile, se tire vers le bas pour actualiser, et dit quand ses données datent. */
export function Screen({ from, children, top, footer }: { from?: Freshness; children: ReactNode; top?: ReactNode; footer?: ReactNode }) {
  const c = useTheme()
  const [pulled, setPulled] = useState(false)
  const pull = async () => { setPulled(true); try { await from!.refresh() } finally { setPulled(false) } }
  return (
    <SafeAreaView edges={top ? ['top', 'left', 'right'] : ['left', 'right']} style={{ flex: 1, backgroundColor: top ? c.indigo : c.bg }}>
      {top}
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, backgroundColor: c.bg }}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 14, width: '100%', maxWidth: 720, alignSelf: 'center' }}
          refreshControl={from ? <RefreshControl refreshing={pulled} onRefresh={pull} tintColor={c.muted} /> : undefined}>
          {from?.error ? <Note tone="wait">{from.data !== undefined ? `${from.error.message} Chiffres d’il y a ${roughly((Date.now() - from.at) / 1000)}.` : from.error.message}</Note> : null}
          {from && from.data === undefined ? (from.error ? <Button label="Réessayer" quiet onPress={() => void pull()} /> : <ActivityIndicator style={{ padding: 40 }} color={c.muted} />) : children}
        </ScrollView>
        {footer}
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}

export function TopBar({ title, sub, children }: { title: string; sub?: string; children?: ReactNode }) {
  return <View style={{ paddingHorizontal: 16, paddingTop: 10, paddingBottom: 14, flexDirection: 'row', alignItems: 'center', gap: 8, width: '100%', maxWidth: 720, alignSelf: 'center' }}>
    <View style={{ flex: 1 }}><Text accessibilityRole="header" numberOfLines={1} style={{ color: '#fff', fontFamily: TITLE, fontSize: 24, lineHeight: 30 }}>{title}</Text>{sub ? <Text numberOfLines={1} style={{ color: '#d5d9f3', fontSize: 14 }}>{sub}</Text> : null}</View>{children}</View>
}
export const BarButton = ({ icon, label, count, onPress }: { icon: IconName; label: string; count?: number; onPress: () => void }) => (
  <Pressable accessibilityRole="button" accessibilityLabel={count ? `${label}, ${count} non lues` : label} onPress={onPress} style={({ pressed }) => ({ width: 46, height: 46, alignItems: 'center', justifyContent: 'center', borderRadius: 23, backgroundColor: pressed ? '#ffffff33' : '#ffffff14' })}>
    <Icon name={icon} color="#fff" />{count ? <View style={{ position: 'absolute', top: 2, right: 0, minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 5, backgroundColor: '#f3b32b', alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: '#161a35', fontSize: 12, fontWeight: '700' }}>{count > 99 ? '99+' : count}</Text></View> : null}
  </Pressable>
)

export function Card({ title, extra, children, style }: { title?: string; extra?: ReactNode; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const c = useTheme()
  return <View style={[{ backgroundColor: c.card, borderColor: c.line, borderWidth: 1, borderRadius: 14, padding: 16, gap: 12 }, style]}>
    {title ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}><Text accessibilityRole="header" style={{ flex: 1, color: c.ink, fontFamily: TITLE, fontSize: 18, lineHeight: 24 }}>{title}</Text>{extra}</View> : null}{children}</View>
}

/** Liste de lignes. Une ligne avec `onPress` mène à un autre écran. */
export const Rows = ({ children }: { children: ReactNode }) => <View style={{ marginVertical: -6 }}>{children}</View>
export function Row({ title, sub, right, code, onPress, first, strike, plain }: { title: string; sub?: string; right?: ReactNode; code?: boolean; onPress?: () => void; first?: boolean; strike?: boolean; plain?: boolean }) {
  const c = useTheme()
  const body = <>
    <View style={{ flex: 1, minWidth: 0 }}><T bold={!plain} code={code} style={strike && { textDecorationLine: 'line-through' }}>{title}</T>{sub ? <T muted small>{sub}</T> : null}</View>
    {typeof right === 'string' ? <T bold right>{right}</T> : right}{onPress ? <Icon name="next" size={18} color={c.edge} /> : null}</>
  const base: ViewStyle = { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11, minHeight: 48, borderTopWidth: first ? 0 : StyleSheet.hairlineWidth, borderTopColor: c.edge }
  return onPress ? <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [base, pressed && { opacity: 0.55 }]}>{body}</Pressable> : <View style={base}>{body}</View>
}

export function Facts({ list }: { list: [string, ReactNode][] }) {
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 12 }}>{list.map(([k, v]) => <View key={k} style={{ width: '50%', paddingRight: 10 }}><T muted small>{k}</T>{typeof v === 'string' || typeof v === 'number' ? <T bold>{v}</T> : v}</View>)}</View>
}

export function Badge({ tone, label }: { tone: Tone; label: string }) {
  const c = useTheme()
  return <View style={{ backgroundColor: c[`${tone}Bg`], borderRadius: 99, paddingHorizontal: 10, paddingVertical: 2, alignSelf: 'flex-start' }}><Text style={{ color: c[tone], fontWeight: '600', fontSize: 13, lineHeight: 20 }}>{label}</Text></View>
}

export function Button({ label, onPress, quiet, danger, busy, disabled }: { label: string; onPress: () => void; quiet?: boolean; danger?: boolean; busy?: boolean; disabled?: boolean }) {
  const c = useTheme()
  const ink = quiet || danger ? (danger ? c.bad : c.link) : c.onGold
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled: disabled || busy, busy }} disabled={disabled || busy} onPress={onPress}
    style={({ pressed }) => ({ minHeight: 50, borderRadius: 12, paddingHorizontal: 18, paddingVertical: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: quiet || danger ? 'transparent' : c.gold, borderWidth: quiet || danger ? 1 : 0, borderColor: danger ? c.bad : c.edge, opacity: disabled ? 0.45 : pressed ? 0.7 : 1 })}>
    {busy ? <ActivityIndicator color={ink} /> : <Text style={{ color: ink, fontWeight: '600', fontSize: 16, textAlign: 'center' }}>{label}</Text>}</Pressable>
}

export function Field({ label, hint, code, ...input }: TextInputProps & { label: string; hint?: string; code?: boolean }) {
  const c = useTheme()
  return <View style={{ gap: 6 }}><T bold>{label}</T>
    <TextInput accessibilityLabel={label} placeholderTextColor={c.muted} {...input} style={{ minHeight: 50, borderWidth: 1, borderColor: c.edge, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10, fontSize: 17, color: c.ink, backgroundColor: c.card, ...(code && { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }) }) }} />
    {hint ? <T muted small>{hint}</T> : null}</View>
}

export interface Choice { value: string; label: string; sub?: string }
/** Choix unique. Au-delà de quelques lignes, la liste se replie sur la valeur retenue. */
export function Choose({ label, hint, list, value, onChange }: { label: string; hint?: string; list: Choice[]; value: string; onChange: (v: string) => void }) {
  const c = useTheme()
  const [open, setOpen] = useState(false)
  const short = list.length <= 3
  const shown = short || open ? list : list.filter((o) => o.value === value)
  return <View style={{ gap: 6 }}><T bold>{label}</T>
    <View accessibilityRole="radiogroup" style={{ borderWidth: 1, borderColor: c.edge, borderRadius: 10, backgroundColor: c.card, overflow: 'hidden' }}>{shown.map((o, i) => {
      const on = o.value === value
      return <Pressable key={o.value} accessibilityRole={short || open ? 'radio' : 'button'} accessibilityState={{ checked: on, expanded: short ? undefined : open }} onPress={() => { if (!short && !open) return setOpen(true); onChange(o.value); setOpen(false) }}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 50, paddingHorizontal: 14, paddingVertical: 8, borderTopWidth: i ? StyleSheet.hairlineWidth : 0, borderTopColor: c.edge, backgroundColor: on && (short || open) ? c.offBg : 'transparent' }}>
        {short || open ? <View style={{ width: 20, height: 20, borderRadius: 10, borderWidth: on ? 6 : 1.5, borderColor: on ? c.bar : c.edge }} /> : null}
        <View style={{ flex: 1 }}><T>{o.label}</T>{o.sub ? <T muted small>{o.sub}</T> : null}</View>{!short && !open ? <T style={{ color: c.link }}>Changer</T> : null}</Pressable>
    })}</View>{hint ? <T muted small>{hint}</T> : null}</View>
}

export function Segments({ list, value, onChange }: { list: Choice[]; value: string; onChange: (v: string) => void }) {
  const c = useTheme()
  return <View accessibilityRole="tablist" style={{ flexDirection: 'row', backgroundColor: c.offBg, borderRadius: 12, padding: 3 }}>{list.map((o) => {
    const on = o.value === value
    return <Pressable key={o.value} accessibilityRole="tab" accessibilityState={{ selected: on }} onPress={() => onChange(o.value)} style={{ flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 10, paddingHorizontal: 4, backgroundColor: on ? c.card : 'transparent' }}><Text numberOfLines={1} style={{ color: on ? c.ink : c.muted, fontWeight: on ? '600' : '400', fontSize: 15 }}>{o.label}</Text></Pressable>
  })}</View>
}

export function Hero({ label, value, sub, children }: { label: string; value: string; sub?: string; children?: ReactNode }) {
  const c = useTheme()
  return <View style={{ backgroundColor: c.indigo, borderRadius: 16, padding: 20, gap: 4 }}><Text style={{ color: '#d5d9f3', fontSize: 16 }}>{label}</Text>
    <Text adjustsFontSizeToFit numberOfLines={1} style={{ color: '#fff', fontFamily: TITLE, fontSize: 40, lineHeight: 48 }}>{value}</Text>{sub ? <Text style={{ color: '#d5d9f3', fontSize: 15, lineHeight: 21 }}>{sub}</Text> : null}{children}</View>
}

export const Empty = ({ title, help, children }: { title: string; help: string; children?: ReactNode }) =>
  <View style={{ alignItems: 'center', paddingVertical: 40, paddingHorizontal: 16, gap: 10 }}><T title style={{ textAlign: 'center' }}>{title}</T><T muted style={{ textAlign: 'center' }}>{help}</T>{children}</View>

/** Demande une confirmation avant un geste qui coupe un client ou touche à l'argent. */
export function ask(title: string, message: string, yes: string, then: () => void, danger = false): void {
  if (Platform.OS === 'web') { if (globalThis.confirm(`${title}\n${message}`)) then(); return }
  Alert.alert(title, message, [{ text: 'Annuler', style: 'cancel' }, { text: yes, style: danger ? 'destructive' : 'default', onPress: then }])
}
export const openLink = (url: string) => { Linking.openURL(url).catch(() => Alert.alert('Ouverture impossible', 'Aucune application de ce téléphone ne peut ouvrir ce lien.')) }
