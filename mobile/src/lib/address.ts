/** Un ordinateur du même réseau, ou le téléphone lui-même : seul cas où http est accepté. */
const LOCAL = /^(localhost|[^.]+\.local|10\.\d+\.\d+\.\d+|127\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/

/** Adresse de la plateforme telle qu'une personne la tape. Lève une erreur lisible si elle ne convient pas. */
export function serverAddress(typed: string): string {
  const m = /^(?:(https?):\/\/)?([^/\s:?#@]+)(:\d{1,5})?(?:[/?#].*)?$/i.exec(typed.trim())
  if (!m) throw new Error('Cette adresse n’est pas valable. Exemple : wifi.mondomaine.com')
  const host = m[2]!.toLowerCase()
  const local = LOCAL.test(host)
  if (!local && !host.includes('.')) throw new Error('Cette adresse n’est pas valable. Exemple : wifi.mondomaine.com')
  const scheme = m[1]?.toLowerCase() ?? (local ? 'http' : 'https')
  if (scheme === 'http' && !local) throw new Error('Cette adresse doit commencer par https:// pour protéger votre mot de passe.')
  return `${scheme}://${host}${m[3] ?? ''}`
}

/** L'API sur son propre sous-domaine, api.mondomaine.com/v1, sans les pages du site. */
const API = /^https:\/\/api\./

/** Où envoyer une demande. Les chemins sont ceux de la plateforme : /api/v1/… pour lire, /app/… et /vendeur/… pour agir. */
export const endpoint = (server: string, path: string): string =>
  server + (API.test(server) ? `/v1${path.replace(/^\/api\/v1(?=[/?]|$)/, '')}` : path)

/** Adresse du site, à ouvrir dans un navigateur ou à montrer. */
export const siteOf = (server: string): string => server.replace(API, 'https://')
