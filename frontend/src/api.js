import axios from 'axios';

export const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || '/api',
  timeout: 15000
});

export function errorMessage(error) {
  return error.response?.data?.error?.message || error.message || 'Something went wrong.';
}

export function searchError(error) {
  return error.response?.data?.error?.details?.map(item => item.message).join(' ') || errorMessage(error);
}
