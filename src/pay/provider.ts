export type PayState =
  | { state: 'paid'; amount: number; currency: string; last4: string | null; ref: string | null }
  | { state: 'pending' }
  | { state: 'failed'; detail: string }
  /** Le prestataire ne connaît pas ce paiement : page abandonnée ou expirée. */
  | { state: 'unknown' }

export interface PayRequest {
  id: string
  /** En unités entières de la devise du compte. */
  amount: number
  currency: string
  decimals: number
  countryIso3: string
  label: string
  returnUrl: string
}

export interface Account { token: string; live: boolean }

export interface Provider {
  name: string
  /** Renvoie l'adresse où envoyer le client pour payer. */
  start(a: Account, r: PayRequest): Promise<string>
  check(a: Account, id: string, decimals: number): Promise<PayState>
  /** Vérifie la clé du gérant sans rien débiter. */
  verify(a: Account): Promise<boolean>
}
