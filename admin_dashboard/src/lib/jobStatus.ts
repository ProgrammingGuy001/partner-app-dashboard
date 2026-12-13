import type { Status } from '@/components/StatusBadge';

// One source for how a job status reads and which semantic tone it wears.
export const JOB_STATUS: Record<string, { label: string; tone: Status }> = {
  created: { label: 'Not started', tone: 'neutral' },
  pending_approval: { label: 'Waiting for approval', tone: 'warning' },
  in_progress: { label: 'Working', tone: 'info' },
  paused: { label: 'Paused', tone: 'neutral' },
  completed: { label: 'Done', tone: 'success' },
  creation_rejected: { label: 'Rejected', tone: 'danger' },
};

export function jobStatusMeta(status?: string | null): { label: string; tone: Status } {
  if (!status) return { label: 'Unknown', tone: 'neutral' };
  return JOB_STATUS[status] ?? { label: status.replaceAll('_', ' '), tone: 'neutral' };
}

const todayIST = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

export function needsDailyStart(job: { status?: string | null; started_on?: string | null; paused_on?: string | null }): boolean {
  return job.status === 'in_progress' && job.started_on !== todayIST() && !isPausedToday(job);
}

/** True when the site was paused for today only (it is back on the roster tomorrow). */
export function isPausedToday(job: { status?: string | null; paused_on?: string | null }): boolean {
  return Boolean(job.paused_on && job.paused_on === todayIST() && job.status !== 'completed' && job.status !== 'creation_rejected');
}

/** True when a job that is not finished has run past its start date (not started) or delivery date. Dates are YYYY-MM-DD. */
export function isJobLate(job: { status?: string | null; start_date?: string | null; delivery_date?: string | null }): boolean {
  if (job.status === 'completed' || job.status === 'creation_rejected') return false;
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  return Boolean(
    (job.delivery_date && job.delivery_date < today) ||
    (job.status === 'created' && job.start_date && job.start_date < today),
  );
}

/** The one badge a job wears: its status, or "Late · not started" with a warning tone when it is behind. */
export function jobStatusLabel(job: { status?: string | null; start_date?: string | null; delivery_date?: string | null; paused_on?: string | null }): { label: string; tone: Status } {
  if (isPausedToday(job)) return { label: 'Paused today', tone: 'neutral' };
  const meta = jobStatusMeta(job.status ?? 'created');
  return isJobLate(job) ? { label: `Late · ${meta.label.toLowerCase()}`, tone: 'warning' } : meta;
}

const JOB_TYPE_LABEL: Record<string, string> = {
  site_validation: 'Site validation',
  measurement: 'Site measurement',
  site_readiness: 'Site readiness',
  grn: 'Materials received',
  installation: 'Installation',
};
export const jobTypeLabel = (type?: string | null) =>
  type ? JOB_TYPE_LABEL[type.trim().toLowerCase().replace(/\s+/g, '_')] ?? type.replaceAll('_', ' ') : '—';
