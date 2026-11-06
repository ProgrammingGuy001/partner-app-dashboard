import type { ActiveDayJob, ActiveDays } from '@/api/types'

export const todayISO = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

export function shouldPrompt(data: ActiveDays, dismissedFor: string | null, today: string): boolean {
  if (data.done || data.jobs.length === 0) return false
  return dismissedFor !== today
}

export function blockedJobs(selected: number[], jobs: ActiveDayJob[]): ActiveDayJob[] {
  const set = new Set(selected)
  return jobs.filter((j) => set.has(j.job_id) && !j.has_location)
}
