import axios from 'axios';

export const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || '/api',
  timeout: 15000,
  withCredentials: true,
  headers: { 'X-Finder-Request': '1' }
});
api.interceptors.response.use(response => response, error => {
  if (error.response?.status === 401 && error.config?.url !== '/auth/login') {
    window.dispatchEvent(new Event('finder-session-expired'));
  }
  return Promise.reject(error);
});

export function errorMessage(error) {
  return error.response?.data?.error?.message || error.message || 'Something went wrong.';
}

export function searchError(error) {
  return error.response?.data?.error?.details?.map(item => item.message).join(' ') || errorMessage(error);
}
