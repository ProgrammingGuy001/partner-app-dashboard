import client from './client'
import type { Job, JobCreateBody, LeadLookup } from './types'

export interface JobListParams { status?: string; search?: string; supervisor_id?: number; date?: string }

export const jobsAPI = {
  list: (params: JobListParams = {}) => client.get<Job[]>('/jobs', { params }).then((r) => r.data),
  get: (id: number) => client.get<Job>(`/jobs/${id}`).then((r) => r.data),
  create: (body: JobCreateBody) => client.post<Job>('/jobs', body).then((r) => r.data),
  update: (id: number, body: Partial<JobCreateBody>) => client.put<Job>(`/jobs/${id}`, body).then((r) => r.data),
  start: (id: number) => client.post<Job>(`/jobs/${id}/start`).then((r) => r.data),
  pause: (id: number) => client.post<Job>(`/jobs/${id}/pause`).then((r) => r.data),
  finish: (id: number) => client.post<Job>(`/jobs/${id}/finish`, {}).then((r) => r.data),
  searchLeads: (q: string) => client.get<{ id: number; name: string; contact_name: string | false }[]>('/jobs/search-leads', { params: { q } }).then((r) => r.data),
  lookupLead: (id: number) => client.get<LeadLookup>(`/jobs/lookup-lead/${id}`).then((r) => r.data),
  resolveMapUrl: (url: string) => client.post<{ latitude: number | null; longitude: number | null; place_name: string | null }>('/jobs/resolve-map-url', { url }).then((r) => r.data),
}

export const JOB_TYPES = ['measurement', 'site_readiness', 'site_validation', 'installation', 'grn'] as const
export const jobTypeLabel = (t?: string | null) => (t ?? '').replaceAll('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase()) || '—'
