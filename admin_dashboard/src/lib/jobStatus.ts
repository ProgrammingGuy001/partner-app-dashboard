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

export const todayIST = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

/** A live job the supervisor has not started today (never started, paused overnight, or past midnight). Installers cannot check in until it is. */
export function notStartedToday(job: { status?: string | null; started_on?: string | null; paused_on?: string | null }): boolean {
  return ['created', 'paused', 'in_progress'].includes(job.status ?? '') && job.started_on !== todayIST() && !isPausedToday(job);
}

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

/** The one badge a job wears: its status, "Not started today" when it needs its daily start, or "Late · not started" when it is behind. */
export function jobStatusLabel(job: { status?: string | null; start_date?: string | null; delivery_date?: string | null; paused_on?: string | null; started_on?: string | null }): { label: string; tone: Status } {
  if (isPausedToday(job)) return { label: 'Paused today', tone: 'neutral' };
  // A job that ran before and has not been started today reads the same whether midnight paused it or not.
  if (['paused', 'in_progress'].includes(job.status ?? '') && 'started_on' in job && notStartedToday(job)) return { label: 'Not started today', tone: 'neutral' };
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

/** One date format everywhere: "10 Dec 2026". Accepts YYYY-MM-DD or an ISO timestamp. */
export const formatDate = (value?: string | null): string => {
  if (!value) return '—';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00+05:30`) : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
};

/** Who is on a job, in words: the assigned installer, a scheduled one, the supervisor alone, or nobody yet. */
export function installerLabel(job: {
  assigned_ip?: { first_name?: string | null; last_name?: string | null; phone_number?: string | null } | null;
  installer_rostered?: boolean; supervisor_rostered?: boolean;
}): string {
  const ip = job.assigned_ip;
  const name = ip ? `${ip.first_name ?? ''} ${ip.last_name ?? ''}`.trim() || ip.phone_number || '' : '';
  return name || (job.installer_rostered ? 'Installer scheduled' : job.supervisor_rostered ? 'Supervisor only' : 'No installer yet');
}
