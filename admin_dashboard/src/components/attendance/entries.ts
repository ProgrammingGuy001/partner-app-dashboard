import type { AdminAttendanceRecord, DailyAttendance } from '@/api/services';

/** One check-in or check-out, in the same shape for installers and supervisors. */
export type Entry = {
  id: number;
  subject: 'ip' | 'admin';
  at: string;
  title: string;
  job?: string | null;
  place?: string | null;
  mapUrl?: string | null;
  fence: string;
  photo?: string | null;
  reportUrl?: string | null;
  reportNote?: string | null;
  notes?: string | null;
};

export const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });

const distance = (m: number | null) => (m == null ? '' : ` (${m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`} away)`);

// null means the job had no map pin, which is not the same as being away from the site.
function fenceText(r: { within_geofence: boolean | null; distance_meters: number | null }) {
  if (r.within_geofence == null) return 'No site pin to compare with';
  return `${r.within_geofence ? 'At the site' : 'Away from the site'}${distance(r.distance_meters)}`;
}

const mapUrl = (r: { latitude: number | null; longitude: number | null }) =>
  r.latitude == null || r.longitude == null ? null : `https://www.google.com/maps?q=${r.latitude},${r.longitude}`;

const REPORT_NOTE: Record<string, string> = {
  auto_closed: 'Clocked out automatically. No report was sent.',
  submitted_late: 'Report was sent late.',
};

export function fromIp(r: DailyAttendance): Entry {
  return {
    id: r.id,
    subject: 'ip',
    at: r.recorded_at,
    title: (r.attendance_type === 'check_out' ? 'Checked out' : 'Checked in') + (r.marked_by_admin_id ? ' (marked by a superadmin)' : ''),
    job: r.job_name || (r.job_id ? `Job #${r.job_id}` : 'No job'),
    place: r.manual_location,
    mapUrl: mapUrl(r),
    fence: fenceText(r),
    photo: r.photo_url,
    notes: r.notes,
    reportUrl: r.report_document_url,
    reportNote: r.report_status ? REPORT_NOTE[r.report_status] : null,
  };
}

export function fromAdmin(r: AdminAttendanceRecord): Entry {
  return {
    id: r.id,
    subject: 'admin',
    at: r.marked_at,
    title: r.marked_by_admin_id ? 'Marked present (by a superadmin)' : 'Marked present',
    job: r.matched_job_name ? `Nearest site: ${r.matched_job_name}` : null,
    place: r.manual_location,
    mapUrl: mapUrl(r),
    fence: fenceText(r),
    photo: r.photo_url,
    notes: r.notes,
  };
}
