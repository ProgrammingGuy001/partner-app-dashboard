import axios from 'axios'

const ROOT = import.meta.env.VITE_API_BASE_URL || 'https://adminapi.modula.in'
export const API_BASE = `${ROOT}/field`

const client = axios.create({ baseURL: API_BASE, timeout: 30000, withCredentials: true })

let refreshing: Promise<unknown> | null = null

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
    if (response?.status === 401 && config && !config._retry && !url.includes('/auth/')) {
      config._retry = true
      refreshing ??= axios.post(`${API_BASE}/auth/refresh`, {}, { withCredentials: true }).finally(() => { refreshing = null })
      await refreshing
      return client(config)
    }
    throw error
  },
)

export default client
