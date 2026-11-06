import { describe, expect, it } from 'vitest'
import { blockedJobs, shouldPrompt } from './dailyGate'
import type { ActiveDays } from '@/api/types'

const base: ActiveDays = { work_date: '2026-11-06', done: false, jobs: [
  { job_id: 1, status: 'created', has_location: true, active: false },
  { job_id: 2, status: 'created', has_location: false, active: false },
] }

describe('shouldPrompt', () => {
  it('prompts when not done and not dismissed today', () => expect(shouldPrompt(base, null, '2026-11-06')).toBe(true))
  it('does not prompt when done', () => expect(shouldPrompt({ ...base, done: true }, null, '2026-11-06')).toBe(false))
  it('respects a dismissal for today only', () => {
    expect(shouldPrompt(base, '2026-11-06', '2026-11-06')).toBe(false)
    expect(shouldPrompt(base, '2026-11-05', '2026-11-06')).toBe(true)
  })
  it('does not prompt when there are no open jobs', () => expect(shouldPrompt({ ...base, jobs: [] }, null, '2026-11-06')).toBe(false))
})

describe('blockedJobs', () => {
  it('returns selected jobs that have no location', () => expect(blockedJobs([1, 2], base.jobs).map((j) => j.job_id)).toEqual([2]))
})
