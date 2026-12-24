export interface Country {
  name: string
  iso3: string
  currency: string
  /** Décimales réellement utilisées. */
  decimals: number
  timezone: string
  dial: string
  /** Longueurs admises du numéro national, sans indicatif. */
  phoneDigits: number[]
  /** Prestataires de paiement proposés dans les réglages. */
  providers: string[]
  regulator?: string
  /** Rappel affiché au gérant. Information générale, à confirmer auprès du régulateur. */
  rules?: string[]
}

const c = (
  name: string, iso3: string, currency: string, decimals: number, timezone: string, dial: string,
  phoneDigits: number[], providers: string[] = [], extra: Partial<Country> = {},
): Country => ({ name, iso3, currency, decimals, timezone, dial, phoneDigits, providers, ...extra })

// Ouvrir un pays = ajouter une ligne ici. Sans prestataire de paiement,
// les tickets imprimés et les vendeurs fonctionnent quand même.
export const countries: Record<string, Country> = {
  CI: c('Côte d’Ivoire', 'CIV', 'XOF', 0, 'Africa/Abidjan', '225', [10], ['pawapay', 'fedapay', 'paystack'], {
    regulator: 'ARTCI',
    rules: [
      'Revendre au public un abonnement internet privé est interdit sans licence ou autorisation générale (communiqué de l’ARTCI du 19 mars 2026).',
      'La loi 2024-352 prévoit peut-être une simple déclaration pour la revente achetée en gros. Demandez une réponse écrite à l’ARTCI avant d’ouvrir au public.',
    ],
  }),
  BJ: c('Bénin', 'BEN', 'XOF', 0, 'Africa/Porto-Novo', '229', [10], ['pawapay', 'fedapay'], {
    regulator: 'ARCEP Bénin',
    rules: [
      'Zone Wi-Fi sur un seul lieu fixe : déclaration gratuite en ligne auprès de l’ARCEP (note du 23 janvier 2026).',
      'Réseau qui traverse le domaine public ou relie plusieurs sites : autorisation préalable, accordée par commune.',
    ],
  }),
  SN: c('Sénégal', 'SEN', 'XOF', 0, 'Africa/Dakar', '221', [9], ['fedapay']),
  TG: c('Togo', 'TGO', 'XOF', 0, 'Africa/Lome', '228', [8], ['fedapay']),
  BF: c('Burkina Faso', 'BFA', 'XOF', 0, 'Africa/Ouagadougou', '226', [8], ['fedapay']),
  ML: c('Mali', 'MLI', 'XOF', 0, 'Africa/Bamako', '223', [8], ['fedapay']),
  NE: c('Niger', 'NER', 'XOF', 0, 'Africa/Niamey', '227', [8], ['fedapay']),
  GN: c('Guinée', 'GIN', 'GNF', 0, 'Africa/Conakry', '224', [9], ['fedapay']),
  CM: c('Cameroun', 'CMR', 'XAF', 0, 'Africa/Douala', '237', [9]),
  GA: c('Gabon', 'GAB', 'XAF', 0, 'Africa/Libreville', '241', [8, 9]),
  CG: c('Congo', 'COG', 'XAF', 0, 'Africa/Brazzaville', '242', [9]),
  CD: c('RD Congo', 'COD', 'CDF', 2, 'Africa/Kinshasa', '243', [9]),
  TD: c('Tchad', 'TCD', 'XAF', 0, 'Africa/Ndjamena', '235', [8]),
  GH: c('Ghana', 'GHA', 'GHS', 2, 'Africa/Accra', '233', [9], ['paystack']),
  NG: c('Nigeria', 'NGA', 'NGN', 2, 'Africa/Lagos', '234', [10], ['paystack']),
  KE: c('Kenya', 'KEN', 'KES', 2, 'Africa/Nairobi', '254', [9], ['paystack']),
  RW: c('Rwanda', 'RWA', 'RWF', 0, 'Africa/Kigali', '250', [9]),
  MG: c('Madagascar', 'MDG', 'MGA', 0, 'Indian/Antananarivo', '261', [9]),
  MA: c('Maroc', 'MAR', 'MAD', 2, 'Africa/Casablanca', '212', [9]),
  FR: c('France', 'FRA', 'EUR', 2, 'Europe/Paris', '33', [9]),
}

export const timezones = Intl.supportedValuesOf('timeZone')

/** Numéro international sans « + », ou null s'il est invalide pour ce pays. */
export function phoneFor(country: string, input: string): string | null {
  const def = countries[country]
  if (!def) return null
  let d = input.replace(/[^\d+]/g, '')
  if (d.startsWith('+')) d = d.slice(1)
  else if (d.startsWith('00')) d = d.slice(2)
  else if (def.phoneDigits.includes(d.length)) d = def.dial + d
  // Dans les pays où le 0 initial tombe à l'international (France, Ghana...).
  else if (d.startsWith('0') && def.phoneDigits.includes(d.length - 1)) d = def.dial + d.slice(1)
  else if (!d.startsWith(def.dial)) return null
  if (d.startsWith(def.dial)) return def.phoneDigits.includes(d.length - def.dial.length) ? d : null
  return /^[1-9]\d{7,14}$/.test(d) ? d : null
}
