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
