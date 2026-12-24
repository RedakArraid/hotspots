import QRCode from 'qrcode'
import { useMemo, useState } from 'react'
import { Pressable, Share, Text, View } from 'react-native'
import Svg, { Path, Rect } from 'react-native-svg'
import { loginLink, money, planLine, ticketMessage, whatsapp, type Unit } from '../lib/format'
import { Button, openLink, T } from './kit'
import { TITLE, useTheme } from './theme'

/** Encoches de part et d'autre, comme un ticket déchiré du carnet. */
const Notches = ({ color }: { color: string }) => <>{(['left', 'right'] as const).map((side) => <View key={side} style={{ position: 'absolute', [side]: -11, top: '50%', marginTop: -11, width: 22, height: 22, borderRadius: 11, backgroundColor: color }} />)}</>

export function Stub({ code, password, line }: { code: string; password?: string | null; line: string }) {
  const c = useTheme()
  return <View style={{ backgroundColor: c.gold, borderRadius: 14, paddingVertical: 26, paddingHorizontal: 28, alignItems: 'center', gap: 4, overflow: 'hidden' }}><Notches color={c.bg} />
    <Text selectable adjustsFontSizeToFit numberOfLines={1} accessibilityLabel={`Code ${code.split('').join(' ')}`} style={{ color: c.onGold, fontFamily: TITLE, fontSize: 42, lineHeight: 52, letterSpacing: 2 }}>{code}</Text>
    {password ? <Text selectable style={{ color: c.onGold, fontSize: 16 }}>Mot de passe : {password}</Text> : null}<Text style={{ color: c.onGold, fontSize: 15, textAlign: 'center' }}>{line}</Text></View>
}

export function PlanTicket({ price, name, line, left, busy, disabled, onPress }: { price: string; name: string; line: string; left: string; busy: boolean; disabled: boolean; onPress: () => void }) {
  const c = useTheme()
  return <Pressable accessibilityRole="button" accessibilityLabel={`Vendre ${name}, ${price}, ${line}. ${left}.`} disabled={disabled} onPress={onPress}
    style={({ pressed }) => ({ backgroundColor: c.gold, borderRadius: 14, overflow: 'hidden', flexDirection: 'row', alignItems: 'center', opacity: pressed || busy ? 0.7 : 1 })}><Notches color={c.bg} />
    <View style={{ flex: 1, paddingVertical: 16, paddingLeft: 26, paddingRight: 12 }}><Text style={{ color: c.onGold, fontFamily: TITLE, fontSize: 28, lineHeight: 34 }}>{price}</Text><Text style={{ color: c.onGold, fontWeight: '600', fontSize: 17 }}>{name}</Text><Text style={{ color: c.onGold, fontSize: 14, lineHeight: 20 }}>{line}</Text></View>
    <View style={{ alignSelf: 'stretch', borderLeftWidth: 2, borderStyle: 'dashed', borderColor: c.indigo, justifyContent: 'center', alignItems: 'center', width: 112, paddingRight: 14, paddingLeft: 8, gap: 4 }}><Text style={{ color: c.indigo, fontWeight: '700', fontSize: 17 }}>{busy ? 'Un instant…' : 'Vendre'}</Text><Text style={{ color: c.onGold, fontSize: 13 }}>{left}</Text></View></Pressable>
}

function Qr({ text }: { text: string }) {
  const { size, path } = useMemo(() => {
    const { modules } = QRCode.create(text, { errorCorrectionLevel: 'M' })
    let d = ''
    for (let y = 0; y < modules.size; y++) for (let x = 0; x < modules.size; x++) if (modules.get(y, x)) d += `M${x + 3} ${y + 3}h1v1h-1z`
    return { size: modules.size + 6, path: d }
  }, [text])
  return <Svg accessibilityLabel="QR code de connexion" width={240} height={240} viewBox={`0 0 ${size} ${size}`}><Rect width={size} height={size} fill="#fff" /><Path d={path} fill="#000" /></Svg>
}

/** Le code en grand, et les façons de le donner au client. Tout marche sans réseau, sauf WhatsApp. */
export function GiveTicket({ org, ticket, phone = '' }: { org: Unit & { name: string }; ticket: { code: string; password?: string | null; plan: string; duration_s: number; price: number; host: string | null }; phone?: string }) {
  const [qr, setQr] = useState(false)
  const text = ticketMessage(org.name, ticket)
  const link = !ticket.password && loginLink(ticket.host, ticket.code)
  return <View style={{ gap: 12 }}>
    <Stub code={ticket.code} password={ticket.password} line={`${planLine(ticket.plan, ticket.duration_s)} · ${money(ticket.price, org)}`} />
    <Button label="Envoyer par WhatsApp" onPress={() => openLink(whatsapp(text, phone))} />
    <Button quiet label="Envoyer autrement (SMS…)" onPress={() => { Share.share({ message: text }).catch(() => {}) }} />
    {link ? <Button quiet label={qr ? 'Cacher le QR code' : 'Montrer un QR code'} onPress={() => setQr(!qr)} /> : null}
    {qr && link ? <View style={{ alignItems: 'center', gap: 8 }}><Qr text={link} /><T muted small>Le client le scanne une fois connecté au Wi-Fi.</T></View> : null}</View>
}
