import axios from 'axios'

const ROOT = import.meta.env.VITE_API_BASE_URL || 'https://adminapi.modula.in'
export const API_BASE = `${ROOT}/field`

const client = axios.create({ baseURL: API_BASE, timeout: 30000, withCredentials: true })

let refreshing: Promise<unknown> | null = null

/** Calls whose 401 means "wrong credentials" or "refresh failed", never "access expired". */
const NO_REFRESH = new Set(['/auth/login', '/auth/otp', '/auth/verify-otp', '/auth/refresh'])

client.interceptors.request.use((config) => {
  if (typeof FormData !== 'undefined' && config.data instanceof FormData) {
    delete config.headers['Content-Type']
  }
  return config
})

client.interceptors.response.use(
  (r) => r,
  async (error) => {
    const { response, config } = error
    const url: string = config?.url ?? ''
    if (response?.status === 401 && config && !config._retry && !NO_REFRESH.has(url.split('?')[0])) {
      config._retry = true
      refreshing ??= axios.post(`${API_BASE}/auth/refresh`, {}, { withCredentials: true, timeout: 30000 }).finally(() => { refreshing = null })
      await refreshing
      return client(config)
    }
    throw error
  },
)

export default client
