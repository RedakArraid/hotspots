function need(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`Variable d'environnement manquante : ${name}`)
  return v
}

const appKey = Buffer.from(need('APP_KEY'), 'hex')
if (appKey.length !== 32) throw new Error('APP_KEY doit contenir 64 caractères hexadécimaux (openssl rand -hex 32)')

export const config = {
  appName: process.env.APP_NAME || 'Wifizone',
  /** Adresse publique, sans barre finale. Les routeurs et les clients l'utilisent. */
  publicUrl: need('PUBLIC_URL').replace(/\/+$/, ''),
  /** Adresse donnée aux gérants et à l'équipe, si elle diffère de celle vue par les routeurs (simulateur). */
  webUrl: (process.env.WEB_URL || need('PUBLIC_URL')).replace(/\/+$/, ''),
  /** Autres adresses d'où un gérant peut ouvrir la plateforme, séparées par des virgules. */
  extraOrigins: (process.env.EXTRA_ORIGINS || '').split(',').filter(Boolean),
  databaseUrl: need('DATABASE_URL'),
  appKey,
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || '0.0.0.0',
  signup: process.env.SIGNUP !== '0',
  trialDays: Number(process.env.TRIAL_DAYS || 14),
  /** Active le prestataire de paiement fictif, pour les essais seulement. */
  testPayments: process.env.ALLOW_TEST_PAYMENTS === '1',
  telegramToken: process.env.TELEGRAM_BOT_TOKEN || '',
  telegramApi: process.env.TELEGRAM_API || 'https://api.telegram.org',
  /** Alertes WhatsApp par l'API officielle de Meta : jeton, identifiant du numéro d'envoi et modèle approuvé. */
  whatsapp: {
    token: process.env.WHATSAPP_TOKEN || '', phoneId: process.env.WHATSAPP_PHONE_ID || '', template: process.env.WHATSAPP_TEMPLATE || '',
    lang: process.env.WHATSAPP_LANG || 'fr', api: process.env.WHATSAPP_API || 'https://graph.facebook.com/v23.0',
  },
  /** Envoi des e-mails, par exemple smtps://utilisateur:motdepasse@smtp.exemple.com. */
  smtpUrl: process.env.SMTP_URL || '',
  mailFrom: process.env.MAIL_FROM || '',
  /** Durée de conservation des adresses MAC et des 4 derniers chiffres des payeurs. */
  keepMonths: Number(process.env.KEEP_MONTHS || 12),
  /** Sans nouvelle depuis ce délai, un routeur est déclaré hors ligne. */
  offlineAfterS: Number(process.env.OFFLINE_AFTER_S || 180),
  supportContact: process.env.SUPPORT_CONTACT || '',
  /** Adresses des proxys de confiance devant l'application, par exemple « uniquelocal ». */
  trustProxy: process.env.TRUST_PROXY || '',
  fedapayApi: {
    sandbox: process.env.FEDAPAY_SANDBOX_API || 'https://sandbox-api.fedapay.com',
    live: process.env.FEDAPAY_LIVE_API || 'https://api.fedapay.com',
  },
  paystackApi: process.env.PAYSTACK_API || 'https://api.paystack.co',
  pawapayApi: {
    sandbox: process.env.PAWAPAY_SANDBOX_API || 'https://api.sandbox.pawapay.io',
    live: process.env.PAWAPAY_LIVE_API || 'https://api.pawapay.io',
  },
}

if (config.smtpUrl && !config.mailFrom) throw new Error('MAIL_FROM est obligatoire avec SMTP_URL')

export const secure = config.publicUrl.startsWith('https://')
