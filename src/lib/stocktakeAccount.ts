import { supabase, type AppUser, type UserPermission } from './supabase';

import { clearStocktakeToken, getStocktakeToken } from './appSessionToken';
export { getStocktakeToken, setStocktakeToken } from './appSessionToken';

type StocktakeLogin = { outcome: 'ok' | 'unlinked'; user: AppUser; token?: string } | { outcome: 'invalid' | 'limited' };

export async function endStocktakeSession() {
  const token = getStocktakeToken();
  clearStocktakeToken();
  if (token) await supabase.rpc('end_stocktake_session', { p_token: token });
}

export async function stocktakeRpc<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const token = getStocktakeToken();
  if (!token) throw new Error('سجّل الخروج ثم ادخل باسم المستخدم وكلمة المرور المعتادين لاستعادة صلاحياتك.');
  const { data, error } = await supabase.rpc(name, { ...args, p_token: token });
  if (error) {
    if (error.code === '28000' && getStocktakeToken() === token) clearStocktakeToken();
    throw error;
  }
  return data as T;
}

export async function loginStocktakeAccount(username: string, password: string) {
  const { data, error } = await supabase.rpc('login_stocktake_account', { p_username: username, p_password: password });
  if (error) {
    if (error.code === 'PGRST202') return null;
    throw error;
  }
  return data as StocktakeLogin;
}

export function getStocktakePermission(userId?: string) {
  return stocktakeRpc<UserPermission>('stocktake_account_permissions', userId ? { p_user: userId } : {});
}
