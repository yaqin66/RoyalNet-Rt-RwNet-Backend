import axios, { type AxiosError } from 'axios';

const API_BASE_URL = import.meta.env.VITE_API_URL ?? '';

/**
 * Shared axios instance. The admin JWT is injected by the auth store via the
 * `setAuthToken` helper so this module stays free of store imports.
 */
export const api = axios.create({
  baseURL: `${API_BASE_URL}/api`,
  headers: { 'Content-Type': 'application/json' },
});

let authToken: string | null = null;

export function setAuthToken(token: string | null): void {
  authToken = token;
}

api.interceptors.request.use((config) => {
  if (authToken) {
    config.headers.Authorization = `Bearer ${authToken}`;
  }
  return config;
});

/** Extract a human readable message from an axios error. */
export function getErrorMessage(error: unknown): string {
  const axiosError = error as AxiosError<{ message?: string; details?: unknown }>;
  if (axiosError?.response?.data?.message) return axiosError.response.data.message;
  if (axiosError?.message) return axiosError.message;
  return 'Terjadi kesalahan yang tidak terduga';
}
