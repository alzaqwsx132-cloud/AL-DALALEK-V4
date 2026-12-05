import { supabase, type AppUser } from './supabase';

export const inventorySessionsEnabled = import.meta.env.VITE_INVENTORY_SESSIONS === 'true';

export async function getInventorySessionUser(): Promise<AppUser | null> {
  const { data, error } = await supabase.rpc('inventory_session_profile');
  if (error || !Array.isArray(data)) return null;
  return (data[0] as AppUser | undefined) ?? null;
}
