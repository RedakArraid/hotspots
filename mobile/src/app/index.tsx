import { useIsFocused, useRouter } from 'expo-router'
import { useEffect } from 'react'
import { useSession } from '../lib/session'

/** Point de passage : mène à l'espace de la personne, et y revient après chaque connexion ou déconnexion. */
export default function Start() {
  const { session } = useSession()
  const router = useRouter()
  const here = useIsFocused()
  const to = session ? (session.role === 'gerant' ? '/gerant' : '/vendeur') : '/connexion'
  useEffect(() => { if (here) router.replace(to) }, [here, router, to])
  return null
}
