import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { getInventorySessionUser, inventorySessionsEnabled } from './inventorySession';
import { endStocktakeSession, getStocktakePermission, getStocktakeToken, loginStocktakeAccount, setStocktakeToken, stocktakeRpc } from './stocktakeAccount';
import { supabase } from './supabase';
import type { AppUser, UserPermission, PermissionModule, TransactionType, TransactionTypePermission } from './supabase';
import { fetchTransactionTypePermissions } from './database';

type AuthContextValue = {
  user: AppUser | null;
  permissions: UserPermission[];
  transactionTypePermissions: TransactionTypePermission[];
  loading: boolean;
  login: (username: string, password: string) => Promise<LoginResult>;
  logout: () => void;
  hasPermission: (module: PermissionModule, action: 'view' | 'add' | 'edit' | 'delete' | 'print' | 'approve' | 'cancel' | 'export' | 'edit_approved') => boolean;
  hasTransactionTypePermission: (transactionType: TransactionType, action: 'view' | 'add' | 'edit' | 'delete' | 'print') => boolean;
  refreshUser: () => Promise<void>;
};

export type LoginResult = 'ok' | 'invalid' | 'error' | 'limited';

const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AppUser | null>(null);
  const [permissions, setPermissions] = useState<UserPermission[]>([]);
  const [transactionTypePermissions, setTransactionTypePermissions] = useState<TransactionTypePermission[]>([]);
  const [loading, setLoading] = useState(true);

  const attempt = useRef(0);

  const loadUserData = async (account: AppUser, request: number) => {
    const [permissionResult, typePermissions, stocktakePermission] = await Promise.all([
      supabase.from('user_permissions').select('*').eq('user_id', account.id),
      fetchTransactionTypePermissions(account.id).catch(() => []),
      !inventorySessionsEnabled && getStocktakeToken() ? getStocktakePermission().catch(() => null) : null,
    ]);
    if (request !== attempt.current) return;
    const regular = permissionResult.error ? [] : permissionResult.data ?? [];
    setPermissions(stocktakePermission?.user_id === account.id
      ? [...regular.filter(row => row.module !== 'inventory_counts'), stocktakePermission]
      : regular);
    setTransactionTypePermissions(typePermissions);
    setUser(account);
  };

  const getProfile = () => stocktakeRpc<AppUser>('app_record_access_profile');

  useEffect(() => {
    const request = ++attempt.current;
    const restore = async () => {
      try {
        if (inventorySessionsEnabled) {
          const { data } = await supabase.auth.getSession();
          if (data.session) {
            const trusted = await getInventorySessionUser();
            if (trusted) await loadUserData(trusted, request);
          }
          return;
        }
        if (!getStocktakeToken()) return;
        const account = await getProfile();
        if (account) await loadUserData(account, request);
      } catch {
        if (request === attempt.current) localStorage.removeItem('warehouse_auth_user');
      } finally {
        if (request === attempt.current) setLoading(false);
      }
    };
    void restore();
    return () => { attempt.current += 1; };
  }, []);

  const login = async (username: string, password: string): Promise<LoginResult> => {
    const request = ++attempt.current;
    try {
      if (inventorySessionsEnabled) {
        const { data, error } = await supabase.functions.invoke('inventory-login', { body: { username, password } });
        if (error || !data) return 'error';
        if (data.outcome === 'invalid') return 'invalid';
        if (data.outcome !== 'ok' || request !== attempt.current) return 'error';
        const signed = await supabase.auth.setSession({ access_token: data.access_token, refresh_token: data.refresh_token });
        if (signed.error) return 'error';
        const trusted = await getInventorySessionUser();
        if (!trusted || request !== attempt.current) {
          await supabase.auth.signOut({ scope: 'local' });
          return 'error';
        }
        localStorage.removeItem('warehouse_auth_user');
        await loadUserData(trusted, request);
        return request === attempt.current ? 'ok' : 'error';
      }
      const loginResult = await loginStocktakeAccount(username, password);
      if (request !== attempt.current) return 'error';
      if (loginResult?.outcome === 'limited') return 'limited';
      if (loginResult?.outcome === 'invalid') return 'invalid';
      if (loginResult?.outcome !== 'ok' || !loginResult.token) return 'error';
      await endStocktakeSession().catch(() => {});
      if (request !== attempt.current) return 'error';
      setStocktakeToken(loginResult.token);
      const account = loginResult.user;
      await loadUserData(account, request);
      if (request !== attempt.current) return 'error';
      localStorage.setItem('warehouse_auth_user', JSON.stringify(account));
      return 'ok';
    } catch {
      return 'error';
    }
  };

  const logout = () => {
    attempt.current += 1;
    setUser(null);
    setPermissions([]);
    setTransactionTypePermissions([]);
    setLoading(false);
    if (!inventorySessionsEnabled) void endStocktakeSession().catch(() => {});
    if (inventorySessionsEnabled) void supabase.auth.signOut({ scope: 'local' }).catch(() => {});
    localStorage.removeItem('warehouse_auth_user');
  };

  const refreshUser = async () => {
    if (!user) return;
    const request = ++attempt.current;
    try {
      const fresh = inventorySessionsEnabled ? await getInventorySessionUser() : await getProfile();
      if (request !== attempt.current) return;
      if (!fresh) { logout(); return; }
      await loadUserData(fresh, request);
      if (!inventorySessionsEnabled && request === attempt.current) localStorage.setItem('warehouse_auth_user', JSON.stringify(fresh));
    } catch {
      if (request === attempt.current) logout();
    }
  };

  useEffect(() => {
    if (!user || user.role === 'admin') return;
    const recheckPermissions = () => { void refreshUser(); };
    window.addEventListener('focus', recheckPermissions);
    return () => window.removeEventListener('focus', recheckPermissions);
  }, [user?.id, user?.role]);

  const hasPermission = (module: PermissionModule, action: 'view' | 'add' | 'edit' | 'delete' | 'print' | 'approve' | 'cancel' | 'export' | 'edit_approved'): boolean => {
    if (loading || !user?.is_active) return false;
    if (user.role === 'admin') return true;
    if (module === 'users') return false;
    const perm = permissions.find((p) => p.module === module);
    if (!perm) return false;
    const key = `can_${action}` as keyof UserPermission;
    return perm.can_view && Boolean(perm[key]);
  };

  const hasTransactionTypePermission = (transactionType: TransactionType, action: 'view' | 'add' | 'edit' | 'delete' | 'print'): boolean => {
    if (loading || !user?.is_active) return false;
    if (user.role === 'admin') return true;
    const permission = transactionTypePermissions.find((p) => p.transaction_type === transactionType);
    if (!permission) return false;
    return permission.can_view && Boolean(permission[`can_${action}` as keyof TransactionTypePermission]);
  };

  return (
    <AuthContext.Provider value={{ user, permissions, transactionTypePermissions, loading, login, logout, hasPermission, hasTransactionTypePermission, refreshUser }}>
      {children}
    </AuthContext.Provider>
  );
}
