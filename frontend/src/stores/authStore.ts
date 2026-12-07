import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { AdminUser } from '../types';
import { setAuthToken } from '../services/api';
import { isTokenExpired } from '../utils/jwt';

interface AuthState {
  token: string | null;
  user: AdminUser | null;
  isAuthenticated: boolean;
  /** True once the persisted state has been rehydrated from localStorage. */
  hydrated: boolean;
  setSession: (token: string, user: AdminUser) => void;
  logout: () => void;
  setHydrated: (value: boolean) => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      token: null,
      user: null,
      isAuthenticated: false,
      hydrated: false,
      setSession: (token, user) => {
        setAuthToken(token);
        set({ token, user, isAuthenticated: true });
      },
      logout: () => {
        setAuthToken(null);
        set({ token: null, user: null, isAuthenticated: false });
      },
      setHydrated: (value) => set({ hydrated: value }),
    }),
    {
      name: 'isp-billing-admin-auth',
      onRehydrateStorage: () => (state) => {
        // Runs after the store is rehydrated from storage. Drop an expired
        // token so a stale session can never reach a protected route.
        if (state?.token && isTokenExpired(state.token)) {
          setAuthToken(null);
          state.logout();
        } else if (state?.token) {
          setAuthToken(state.token);
        }
        state?.setHydrated(true);
      },
    },
  ),
);
