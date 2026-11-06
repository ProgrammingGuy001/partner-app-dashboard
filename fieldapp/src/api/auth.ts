import client from './client'
import type { Me } from './types'

export const authAPI = {
  me: () => client.get<Me>('/auth/me').then((r) => r.data),
  login: (body: { email: string; password: string }) => client.post<Me>('/auth/login', body).then((r) => r.data),
  sendOtp: (phone_number: string) => client.post('/auth/otp', { phone_number }).then((r) => r.data),
  verifyOtp: (body: { phone_number: string; otp: string }) => client.post<Me>('/auth/verify-otp', body).then((r) => r.data),
  logout: () => client.post('/auth/logout').then((r) => r.data),
}
