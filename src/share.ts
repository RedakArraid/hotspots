import type { Row } from './db.ts'
import { duration } from './format.ts'

/** Sans numéro, WhatsApp demande à qui envoyer. */
export const whatsapp = (text: string, phone = '') => `https://wa.me/${phone}?text=${encodeURIComponent(text)}`

export const loginLink = (host: string | null, code: string) => host && `http://${host}/login?wz=${encodeURIComponent(code)}`

export function ticketMessage(org: Row, t: Row, host: string | null): string {
  const link = loginLink(host, t.code)
  return [`${org.name} : votre ticket Wi-Fi`, `Code : ${t.code}`, `Durée : ${duration(t.duration_s)}, à partir de la première connexion`,
    link && `Connectez-vous au Wi-Fi, puis ouvrez ${link}`].filter(Boolean).join('\n')
}

/** Identifiant permanent d'un client régulier. Le lien ne sert que s'il n'y a pas de mot de passe. */
export function customerMessage(org: Row, c: Row, host: string | null): string {
  const link = !c.password && loginLink(host, c.code)
  return [`${org.name} : votre accès Wi-Fi`, `Identifiant : ${c.code}`, c.password && `Mot de passe : ${c.password}`, 'Il reste le même à chaque recharge.',
    link && `Connectez-vous au Wi-Fi, puis ouvrez ${link}`].filter(Boolean).join('\n')
}
