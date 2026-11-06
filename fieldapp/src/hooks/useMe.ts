import { useQuery } from '@tanstack/react-query'
import { authAPI } from '@/api/auth'

export const ME_KEY = ['me'] as const

export function useMe() {
  return useQuery({ queryKey: ME_KEY, queryFn: authAPI.me, retry: false, staleTime: 5 * 60_000 })
}
