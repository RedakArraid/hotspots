import { useColorScheme } from 'react-native'

// Mêmes couleurs que le site : public/style.css.
const light = {
  indigo: '#232d6b', gold: '#f3b32b', onGold: '#161a35', bg: '#f3f4fa', card: '#ffffff', ink: '#161a35', muted: '#565b7c', line: '#dfe2ee', edge: '#8b90b0',
  link: '#2f3da0', bar: '#3d4db3', ok: '#17693f', okBg: '#e2f3ea', bad: '#a3221a', badBg: '#fdeceb', wait: '#7a4d00', waitBg: '#fdf1d8', off: '#565b7c', offBg: '#e9ebf4',
}
const dark: typeof light = {
  ...light, bg: '#10132a', card: '#1a1e3c', ink: '#eceefb', muted: '#a9aecd', line: '#2e3461', edge: '#6d74a3', link: '#aab4ff', bar: '#8794f5',
  ok: '#7fd6a6', okBg: '#153a2a', bad: '#ff9f97', badBg: '#452025', wait: '#ffd07a', waitBg: '#42330f', off: '#a9aecd', offBg: '#2a2f56',
}
export type Tone = 'ok' | 'bad' | 'wait' | 'off'
export const useTheme = () => (useColorScheme() === 'dark' ? dark : light)
export const TITLE = 'BricolageGrotesque_700Bold'
