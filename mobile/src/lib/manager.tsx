import { createContext, use, type ReactNode } from 'react'
import { useData, type Data } from './data'
import type { Org } from './vendor'

export interface Me {
  name: string; email: string; org: Org; unseen: number
  can: Record<'home' | 'sales' | 'tickets' | 'createTickets' | 'routers' | 'actRouters' | 'vendors' | 'actVendors' | 'notices', boolean>
}
export interface RouterRow { id: number; name: string; place: string; state: 'online' | 'offline' | 'pending'; last_seen: string | null; active_count: number; timezone: string }
export interface TicketRow {
  id: number; code: string; status: 'new' | 'active' | 'expired' | 'deleted'; plan: string; price: number; duration_s: number; suspended: boolean; ready: boolean
  router: string; seller: string; activated_at: string | null; expires_at: string | null; created_at: string; handed_at: string | null; timezone: string
}
export interface BatchRow { id: number; name: string; qty: number; plan: string; vendor: string | null; router: string; left_n: number; created_at: string; timezone: string }

const Context = createContext<Data<Me>>(null as never)
export const ManagerProvider = ({ children }: { children: ReactNode }) => <Context value={useData<Me>('/api/v1/moi', { every: 60 })}>{children}</Context>
export const useMeData = () => use(Context)
/** À n'utiliser que sous les écrans du gérant : ils ne s'affichent qu'une fois le compte lu. */
export const useMe = () => use(Context).data!
