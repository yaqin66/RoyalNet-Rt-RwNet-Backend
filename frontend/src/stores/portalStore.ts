import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { PortalCustomer } from '../types';
import { setAuthToken } from '../services/api';
import { isTokenExpired } from '../utils/jwt';

interface PortalState {
  token: string | null;
  customer: PortalCustomer | null;
  isAuthenticated: boolean;
  /** True once the persisted state has been rehydrated from localStorage. */
  hydrated: boolean;
  setSession: (token: string, customer: PortalCustomer) => void;
  logout: () => void;
  setHydrated: (value: boolean) => void;
}

export const usePortalStore = create<PortalState>()(
  persist(
    (set) => ({
      token: null,
      customer: null,
      isAuthenticated: false,
      hydrated: false,
      setSession: (token, customer) => {
        setAuthToken(token);
        set({ token, customer, isAuthenticated: true });
      },
      logout: () => {
        setAuthToken(null);
        set({ token: null, customer: null, isAuthenticated: false });
      },
      setHydrated: (value) => set({ hydrated: value }),
    }),
    {
      name: 'isp-billing-client-auth',
      onRehydrateStorage: () => (state) => {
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
