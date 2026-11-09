import { describe, expect, it } from 'vitest'
import { blockedJobs, initialSelection, shouldPrompt } from './dailyGate'
import type { ActiveDays } from '@/api/types'

const base: ActiveDays = { work_date: '2026-11-06', done: false, jobs: [
  { job_id: 1, status: 'created', has_location: true, active: false, active_yesterday: false },
  { job_id: 2, status: 'created', has_location: false, active: false, active_yesterday: false },
] }

describe('shouldPrompt', () => {
  it('prompts when not done and not saved today', () => expect(shouldPrompt(base, null, '2026-11-06')).toBe(true))
  it('does not prompt when done', () => expect(shouldPrompt({ ...base, done: true }, null, '2026-11-06')).toBe(false))
  it('a save today suppresses the prompt', () => {
    expect(shouldPrompt(base, '2026-11-06', '2026-11-06')).toBe(false)
    expect(shouldPrompt(base, '2026-11-05', '2026-11-06')).toBe(true)
  })
  it('does not prompt when there are no open jobs', () => expect(shouldPrompt({ ...base, jobs: [] }, null, '2026-11-06')).toBe(false))
})

describe('initialSelection', () => {
  const jobs = [
    { job_id: 1, status: 'created', has_location: true, active: false, active_yesterday: true },
    { job_id: 2, status: 'created', has_location: true, active: false, active_yesterday: false },
    { job_id: 3, status: 'created', has_location: true, active: false, active_yesterday: true },
  ]
  it("pre-ticks yesterday's sites when nothing is active today", () => expect(initialSelection(jobs)).toEqual([1, 3]))
  it("uses today's sites once any is active", () => {
    const today = jobs.map((j) => (j.job_id === 2 ? { ...j, active: true } : j))
    expect(initialSelection(today)).toEqual([2])
  })
  it('starts empty with no history', () => expect(initialSelection(base.jobs)).toEqual([]))
})

describe('blockedJobs', () => {
  it('returns selected jobs that have no location', () => expect(blockedJobs([1, 2], base.jobs).map((j) => j.job_id)).toEqual([2]))
})
