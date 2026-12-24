import AsyncStorage from '@react-native-async-storage/async-storage'
import * as SecureStore from 'expo-secure-store'
import { Platform } from 'react-native'

// Le navigateur ne sert qu'aux essais des écrans : il n'a pas de coffre.
const vault = Platform.OS !== 'web'

/** Coffre du téléphone (Keychain, Keystore), pour le jeton de session. */
export const secret = {
  get: (k: string) => vault ? SecureStore.getItemAsync(k) : AsyncStorage.getItem(k),
  set: (k: string, v: string) => vault ? SecureStore.setItemAsync(k, v, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }) : AsyncStorage.setItem(k, v),
  remove: (k: string) => vault ? SecureStore.deleteItemAsync(k) : AsyncStorage.removeItem(k),
}

export async function load<T>(k: string): Promise<T | undefined> {
  const s = await AsyncStorage.getItem(k)
  if (!s) return undefined
  try { return JSON.parse(s) as T } catch { return undefined }
}
export const save = (k: string, v: unknown) => AsyncStorage.setItem(k, JSON.stringify(v))

/** Dernières données lues, pour afficher quelque chose sans réseau. Effacées à la déconnexion. */
export const CACHE = 'lu:'
export async function clearCache(): Promise<void> {
  await AsyncStorage.multiRemove((await AsyncStorage.getAllKeys()).filter((k) => k.startsWith(CACHE)))
}
