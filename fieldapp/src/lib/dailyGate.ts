import type { ActiveDayJob, ActiveDays } from '@/api/types'

export const todayISO = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

/** `dismissedFor` is the date of the last successful save; "Later" never sets it. */
export function shouldPrompt(data: ActiveDays, dismissedFor: string | null, today: string): boolean {
  if (data.done || data.jobs.length === 0) return false
  return dismissedFor !== today
}

/** Today's saved sites, or yesterday's as a starting point when today has none yet. */
export function initialSelection(jobs: ActiveDayJob[]): number[] {
  const pick = jobs.some((j) => j.active) ? (j: ActiveDayJob) => j.active : (j: ActiveDayJob) => j.active_yesterday
  return jobs.filter(pick).map((j) => j.job_id)
}

export function blockedJobs(selected: number[], jobs: ActiveDayJob[]): ActiveDayJob[] {
  const set = new Set(selected)
  return jobs.filter((j) => set.has(j.job_id) && !j.has_location)
}
