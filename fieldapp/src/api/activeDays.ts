import client from './client'
import type { ActiveDays } from './types'

export const activeDaysAPI = {
  get: (date?: string) => client.get<ActiveDays>('/active-days', { params: { date } }).then((r) => r.data),
  set: (body: { work_date: string; job_ids: number[] }) => client.post<ActiveDays>('/active-days', body).then((r) => r.data),
}
