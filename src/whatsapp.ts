import { config } from './config.ts'

/**
 * Alertes WhatsApp par l'API officielle de Meta (Cloud API). Une entreprise ne peut écrire la première
 * qu'avec un modèle approuvé : le nôtre a une seule variable, le texte de l'alerte.
 */
export const whatsappReady = !!(config.whatsapp.token && config.whatsapp.phoneId && config.whatsapp.template)

export async function sendWhatsapp(to: string, message: string): Promise<void> {
  const res = await fetch(`${config.whatsapp.api}/${config.whatsapp.phoneId}/messages`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${config.whatsapp.token}` }, signal: AbortSignal.timeout(15000),
    body: JSON.stringify({
      messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'template',
      // Une variable de modèle ne contient ni retour à la ligne ni longue suite d'espaces.
      template: { name: config.whatsapp.template, language: { code: config.whatsapp.lang }, components: [{ type: 'body', parameters: [{ type: 'text', text: message.replace(/\s+/g, ' ').trim().slice(0, 900) }] }] },
    }),
  })
  if (!res.ok) throw new Error(`WhatsApp : ${((await res.json().catch(() => null)) as any)?.error?.message ?? res.status}`)
}
