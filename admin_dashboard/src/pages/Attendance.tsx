import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CalendarCheck, ChevronLeft, ChevronRight, Download, Phone, UserCheck } from 'lucide-react';
import {
  adminAttendanceAPI,
  attendanceAPI,
  authAPI,
  sundayWorkRequestAPI,
  type AdminAttendanceRecord,
  type DailyAttendance,
} from '@/api/services';
import { useAttendance, useWeeklyReports } from '@/hooks/useAttendance';
import { PageHeader } from '@/components/PageHeader';
import { StatusBadge, type Status } from '@/components/StatusBadge';
import { AttendanceDetails } from '@/components/attendance/AttendanceDetails';
import { fromAdmin, fromIp, timeOf, type Entry } from '@/components/attendance/entries';
import MarkAttendanceDialog from '@/components/attendance/MarkAttendanceDialog';
import MarkForSomeoneDialog from '@/components/attendance/MarkForSomeoneDialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { getApiErrorMessage } from '@/lib/apiError';

// The attendance day is the API's (IST), not the browser's. en-CA renders YYYY-MM-DD.
const todayIst = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const shiftDay = (day: string, by: number) => {
  const d = new Date(`${day}T00:00:00`);
  d.setDate(d.getDate() + by);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const monthStart = (day: string) => `${day.slice(0, 7)}-01`;
const lastMonth = (day: string) => {
  const first = shiftDay(monthStart(day), -1); // last day of the previous month
  return { from: monthStart(first), to: first };
};
const MAX_EXPORT_DAYS = 92;
const daysBetween = (from: string, to: string) =>
  Math.round((new Date(`${to}T00:00:00`).getTime() - new Date(`${from}T00:00:00`).getTime()) / 86_400_000) + 1;
const longDay = (day: string) =>
  new Date(`${day}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });

const PAGE_LIMIT = 200;

// "919795044521" or "9795044521" -> "+91 97950 44521"; anything else is shown as typed.
const formatPhone = (raw: string) => {
  const digits = raw.replace(/\D/g, '');
  const local = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits.length === 10 ? digits : '';
  return local ? `+91 ${local.slice(0, 5)} ${local.slice(5)}` : raw;
};
const telHref = (raw: string) => {
  const digits = raw.replace(/\D/g, '');
  return `tel:${digits.length === 10 ? `+91${digits}` : `+${digits}`}`;
};

type Flag = 'absent' | 'report' | null;
type Person = {
  key: string;
  name: string;
  role: string;
  phone?: string;
  entries: Entry[];
  tone: Status;
  label: string;
  sub: string;
  rank: number;
  flag: Flag;
  // Nobody expected them on this day, so they are never counted as missing.
  notRostered?: boolean;
};

function ipPeople(
  records: DailyAttendance[],
  summary: { name: string; phone: string; registered_at: string }[],
  day: string,
  expectAbsent: boolean,
  missing: Set<string>,
  rostered: { phone: string; job_name: string | null }[] | null | undefined,
): Person[] {
  const rosterJobs = new Map<string, string[]>();
  rostered?.forEach((r) => rosterJobs.set(r.phone, [...(rosterJobs.get(r.phone) ?? []), r.job_name ?? 'a job']));
  const byPhone = new Map<string, DailyAttendance[]>();
  records.forEach((r) => byPhone.set(r.phone, [...(byPhone.get(r.phone) ?? []), r]));
  const known = new Map(summary.filter((s) => s.registered_at.slice(0, 10) <= day).map((s) => [s.phone, s.name]));
  byPhone.forEach((_, phone) => known.has(phone) || known.set(phone, phone));

  return [...known].flatMap(([phone, name]): Person[] => {
    const recs = (byPhone.get(phone) ?? []).sort((a, b) => a.recorded_at.localeCompare(b.recorded_at));
    const base = { key: `ip-${phone}`, name, role: 'Installer', phone, entries: recs.map(fromIp) };
    if (!recs.length) {
      if (!rostered) return [];
      const expected = rosterJobs.get(phone);
      if (!expected) return [{ ...base, tone: 'neutral', label: 'Not planned', sub: 'No job today', rank: 5, flag: null, notRostered: true }];
      return expectAbsent
        ? [{ ...base, tone: 'danger', label: 'Not checked in', sub: `Planned for ${[...new Set(expected)].join(', ')}`, rank: 0, flag: 'absent' }]
        : [];
    }
    const jobs = [...new Set(recs.map((r) => r.job_name).filter(Boolean))].join(', ');
    const first = timeOf(recs[0].recorded_at);
    const out = recs.filter((r) => r.attendance_type === 'check_out').at(-1);
    let state: Pick<Person, 'tone' | 'label' | 'rank' | 'flag'>;
    if (!out) {
      state = { tone: 'success', label: 'Checked in', rank: 3, flag: null };
    } else if (out.checkout_source === 'auto') {
      state = { tone: 'warning', label: 'Did not check out', rank: 2, flag: null };
    } else {
      state = { tone: 'success', label: 'Checked out', rank: 4, flag: null };
    }
    if (missing.has(phone)) {
      // Reports are optional: a day without one is information, not a warning.
      state = out?.checkout_source === 'auto'
        ? { tone: 'warning', label: 'Did not check out', rank: 2, flag: 'report' }
        : { tone: 'neutral', label: 'No report', rank: 2, flag: 'report' };
    }
    return [{ ...base, ...state, sub: [recs.find((r) => r.sunday_label)?.sunday_label, `In at ${first}`, out && out.checkout_source !== 'auto' && `out at ${timeOf(out.recorded_at)}`, jobs].filter(Boolean).join(', ') }];
  });
}

function adminPeople(
  records: AdminAttendanceRecord[],
  summary: { admin_id: number; admin_email: string; admin_name: string | null; registered_at: string }[],
  day: string,
  expectAbsent: boolean,
  rostered: { admin_id: number; job_name: string | null }[] | null | undefined,
  only?: { id: number; name: string },
): Person[] {
  const people = only
    ? new Map([[only.id, only.name]])
    : new Map(summary.filter((s) => s.registered_at.slice(0, 10) <= day).map((s) => [s.admin_id, s.admin_name || s.admin_email]));
  records.forEach((r) => people.has(r.admin_id) || people.set(r.admin_id, r.admin_email));

  return [...people].flatMap(([id, name]): Person[] => {
    const recs = records.filter((r) => r.admin_id === id).sort((a, b) => a.marked_at.localeCompare(b.marked_at));
    const base = { key: `admin-${id}`, name, role: only ? 'You' : 'Supervisor', entries: recs.map(fromAdmin) };
    if (!recs.length) {
      // Your own row (only) is always expected; a manager's list only expects rostered supervisors.
      const jobs = [...new Set((rostered ?? []).filter((r) => r.admin_id === id).map((r) => r.job_name ?? 'a job'))];
      if (!only && !jobs.length) return [];
      return expectAbsent
        ? [{ ...base, tone: 'danger', label: 'Not checked in', sub: jobs.length ? `Planned for ${jobs.join(', ')}` : 'No check-in yet', rank: 0, flag: 'absent' }]
        : [];
    }
    return [{ ...base, tone: 'success', label: 'Marked present', sub: `At ${timeOf(recs[0].marked_at)}`, rank: 4, flag: null }];
  });
}

function PersonRow({ person, onOpen }: Readonly<{ person: Person; onOpen: () => void }>) {
  return (
    <li className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="truncate font-medium">{person.name} <span className="text-sm font-normal text-muted-foreground">{person.role}</span></p>
        <p className="text-sm text-muted-foreground">{person.sub}</p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <StatusBadge status={person.tone}>{person.label}</StatusBadge>
        {person.entries.length ? (
          <Button variant="outline" size="sm" onClick={onOpen}>View details</Button>
        ) : person.phone ? (
          <Button variant="outline" size="sm" asChild>
            <a href={telHref(person.phone)}><Phone className="size-4" />Call {formatPhone(person.phone)}</a>
          </Button>
        ) : null}
      </div>
    </li>
  );
}

export default function Attendance() {
  const [params] = useSearchParams();
  return params.get('filter') === 'report_missing' ? <WeeklyReports /> : <DailyAttendanceView />;
}

function WeeklyReports() {
  const { data, isError, isLoading, refetch } = useWeeklyReports();
  const names = new Map(data?.completion_summary?.map((person) => [person.phone, person.name]));
  return (
    <>
      <PageHeader title="Days without a report" description="Last 7 days, including today. Reports are optional, so this is only for information."
        actions={<Button asChild variant="outline"><Link to="/dashboard/attendance">Daily attendance</Link></Button>} />
      {isError ? <p role="alert">Could not load reports. <Button onClick={() => void refetch()}>Try again</Button></p>
        : isLoading ? <Skeleton className="h-24" />
        : !data?.missing_reports?.length ? <p>Every work day in the last 7 days has a report.</p> : (
          <Card className="gap-0 divide-y py-0">
            {data.missing_reports.map((visit, i) => (
              <div key={i} className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div>
                  <p className="font-semibold">{names.get(visit.phone) || visit.phone}</p>
                  <p className="text-sm text-muted-foreground">{longDay(visit.attendance_date)} · {visit.job_name || 'Job'}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {visit.phone && <Button asChild variant="outline"><a href={telHref(visit.phone)}><Phone />Call installer</a></Button>}
                  {visit.job_id && <Button asChild><Link to={`/dashboard/jobs/${visit.job_id}`}>Open job</Link></Button>}
                </div>
              </div>
            ))}
          </Card>
        )}
    </>
  );
}

function DailyAttendanceView() {
  const [day, setDay] = useState(todayIst);
  const [searchParams] = useSearchParams();
  const [view, setView] = useState<'all' | Exclude<Flag, null>>(
    searchParams.get('filter') === 'not_checked_in' ? 'absent' : 'all',
  );
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [markOpen, setMarkOpen] = useState(false);
  const [markForOpen, setMarkForOpen] = useState(false);
  const [exportFrom, setExportFrom] = useState(() => monthStart(todayIst()));
  const [exportTo, setExportTo] = useState(todayIst);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const { data: user, isLoading: userLoading, isError: userError, refetch: refetchUser } = useQuery({
    queryKey: ['auth', 'user'],
    queryFn: () => authAPI.getCurrentUser(),
    staleTime: 1000 * 60 * 5,
  });
  const global = Boolean(user?.is_superadmin || user?.is_dev || user?.is_city_ops);
  const today = todayIst();
  const isSunday = new Date(`${day}T00:00:00`).getDay() === 0;
  const expectAbsent = !isSunday && day <= today;
  const filters = { date_from: day, date_to: day, limit: PAGE_LIMIT };

  const ip = useAttendance(filters);
  const admins = useQuery({
    queryKey: ['admin-attendance', 'all', filters],
    queryFn: () => adminAttendanceAPI.getAll(filters),
    enabled: global,
    staleTime: 1000 * 60 * 2,
  });
  const mine = useQuery({
    queryKey: ['admin-attendance', 'mine', { limit: 50 }],
    queryFn: () => adminAttendanceAPI.getMine({ limit: 50 }),
    enabled: Boolean(user) && !global,
    staleTime: 1000 * 60 * 2,
  });
  const sunday = useQuery({ queryKey: ['sunday-work-requests'], queryFn: () => sundayWorkRequestAPI.list(), enabled: Boolean(user) });

  const ipRecords = useMemo(() => ip.data?.records ?? [], [ip.data]);
  const ipComplete = (ip.data?.total ?? 0) <= ipRecords.length;
  const allPeople = useMemo(() => {
    const list: Person[] = ip.data
      ? ipPeople(ipRecords, ip.data.completion_summary ?? [], day, expectAbsent && ipComplete, new Set(ip.data.missing_reports?.map((r) => r.phone)), ip.data.rostered)
      : [];
    if (global && admins.data) {
      list.push(...adminPeople(admins.data.records, admins.data.completion_summary ?? [], day, expectAbsent && admins.data.total <= admins.data.records.length, admins.data.rostered));
    } else if (!global && user && mine.data) {
      const own = mine.data.records.filter((r) => r.marked_at.slice(0, 10) === day);
      list.push(...adminPeople(own, [], day, expectAbsent, null, { id: user.id, name: user.name || user.email }));
    }
    return list.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
  }, [ip.data, ipRecords, ipComplete, admins.data, mine.data, user, global, day, expectAbsent]);
  const people = useMemo(() => allPeople.filter((p) => !p.notRostered), [allPeople]);

  const idle = allPeople.filter((p) => p.notRostered);
  const absent = people.filter((p) => p.flag === 'absent').length;
  const reports = people.filter((p) => p.flag === 'report').length;
  const here = people.filter((p) => p.entries.length).length;
  const shown = view === 'all' ? people : people.filter((p) => p.flag === view);
  const opened = allPeople.find((p) => p.key === openKey);
  const markedToday = !global && people.some((p) => p.role === 'You' && p.entries.length) && day === today;

  const pending = (sunday.data ?? []).filter((r) => r.status === 'pending');

  const loading = userLoading || ip.isLoading || admins.isLoading || mine.isLoading;
  const failures = [
    ip.isError && { what: 'Installer attendance', retry: ip.refetch, err: ip.error },
    admins.isError && { what: 'Supervisor attendance', retry: admins.refetch, err: admins.error },
    mine.isError && { what: 'Your attendance', retry: mine.refetch, err: mine.error },
  ].filter(Boolean) as { what: string; retry: () => unknown; err: unknown }[];
  const allFailed = failures.length > 0 && !people.length && !loading;

  const rangeError = !exportFrom || !exportTo
    ? 'Choose both dates.'
    : exportFrom > exportTo
      ? 'The start date must be on or before the end date.'
      : daysBetween(exportFrom, exportTo) > MAX_EXPORT_DAYS
        ? `Choose a range of ${MAX_EXPORT_DAYS} days or fewer.`
        : null;

  async function download(from: string, to: string) {
    setExporting(true);
    setExportError(null);
    try {
      await attendanceAPI.exportXlsx({ date_from: from, date_to: to });
    } catch (error) {
      setExportError(getApiErrorMessage(error, 'The spreadsheet did not download. Check your connection.'));
    } finally {
      setExporting(false);
    }
  }

  if (userError) {
    return (
      <Alert variant="destructive">
        <AlertDescription className="flex items-center gap-3">
          Could not check who you are, so attendance cannot load. Check your connection.
          <Button variant="outline" size="sm" onClick={() => refetchUser()}>Try again</Button>
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="flex flex-col gap-5 sm:gap-6">
      <PageHeader
        title="Attendance"
        description="Who checked in, who did not, and what needs your approval."
        actions={(
          <>
            <Button variant="outline" onClick={() => download(today, today)} disabled={exporting}>
              <Download className="size-4" />{exporting ? 'Preparing…' : 'Download today'}
            </Button>
            {!global ? (
              <Button onClick={() => setMarkOpen(true)} variant={markedToday ? 'outline' : 'default'}>
                <CalendarCheck className="size-4" />
                {markedToday ? 'Mark again' : 'Mark my attendance'}
              </Button>
            ) : null}
            {user?.is_superadmin ? (
              <Button onClick={() => setMarkForOpen(true)}>
                <UserCheck className="size-4" />Mark for someone
              </Button>
            ) : null}
          </>
        )}
      />
      {user?.is_superadmin ? <MarkForSomeoneDialog open={markForOpen} onClose={() => setMarkForOpen(false)} /> : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Needs your action</CardTitle>
        </CardHeader>
        <CardContent className="divide-y">
          {sunday.isError ? (
            <Alert variant="destructive">
              <AlertDescription className="flex flex-wrap items-center gap-3">
                Sunday requests could not be counted.
                <Button variant="outline" size="sm" onClick={() => sunday.refetch()}>Try again</Button>
              </AlertDescription>
            </Alert>
          ) : null}
          {sunday.isLoading ? <Skeleton className="h-12 w-full" /> : null}
          {pending.length > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 py-3">
              <p className="text-sm font-medium">{pending.length} Sunday {pending.length === 1 ? 'request is' : 'requests are'} waiting</p>
              <Button size="sm" variant="outline" asChild><Link to="/dashboard/sunday-requests">Review</Link></Button>
            </div>
          ) : null}
          {absent > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 py-3">
              <p className="text-sm font-medium">{absent} {absent === 1 ? 'person has' : 'people have'} not checked in on {longDay(day)}</p>
              <Button size="sm" variant="outline" onClick={() => setView('absent')}>Show them</Button>
            </div>
          ) : null}
          {reports > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 py-3">
              <p className="text-sm font-medium">{reports} {reports === 1 ? 'installer has' : 'installers have'} a day without a report</p>
              <Button size="sm" variant="outline" onClick={() => setView('report')}>Show them</Button>
            </div>
          ) : null}
          {!sunday.isLoading && !sunday.isError && !failures.length && ipComplete && !loading && !pending.length && !absent && !reports ? (
            <p className="text-sm text-muted-foreground">Nothing needs your action right now.</p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="text-lg">{longDay(day)}</CardTitle>
              <CardDescription>
                {loading ? 'Loading…' : people.length ? `${here} of ${people.length} checked in` : 'Nobody to show for this day'}
              </CardDescription>
            </div>
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <Button variant="outline" size="icon" aria-label="Previous day" onClick={() => setDay(shiftDay(day, -1))}><ChevronLeft /></Button>
              <Input type="date" aria-label="Choose a day" value={day} max={today} onChange={(e) => e.target.value && setDay(e.target.value)} className="min-w-0 flex-1 sm:w-40 sm:flex-none" />
              <Button variant="outline" size="icon" aria-label="Next day" disabled={day >= today} onClick={() => setDay(shiftDay(day, 1))}><ChevronRight /></Button>
              <Button variant="outline" disabled={day === today} onClick={() => setDay(today)}>Today</Button>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {([['all', `Everyone (${people.length})`], ['absent', `Not checked in (${absent})`], ['report', `Days without a report (${reports})`]] as const).map(([key, label]) => (
              <Button key={key} size="sm" variant={view === key ? 'default' : 'outline'} aria-pressed={view === key} onClick={() => setView(key)}>{label}</Button>
            ))}
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {failures.length && !allFailed ? failures.map((f) => (
            <Alert key={f.what} variant="destructive">
              <AlertDescription className="flex flex-wrap items-center gap-3">
                {f.what} could not be loaded. {people.length ? 'The rest is still shown below.' : ''} {getApiErrorMessage(f.err, '')}
                <Button variant="outline" size="sm" onClick={() => f.retry()}>Try again</Button>
              </AlertDescription>
            </Alert>
          )) : null}
          {!ipComplete ? (
            <Alert>
              <AlertDescription>Too many records to show for one day. Use "Download spreadsheet" at the bottom of the page to see all of them. Missing check-ins are hidden until then.</AlertDescription>
            </Alert>
          ) : null}
          {isSunday && !loading ? <p className="text-sm text-muted-foreground">Sunday is a day off, so nobody is marked as missing. Sunday work is always recorded. Work without an approved request is labelled for payroll review.</p> : null}
          {day > today ? <p className="text-sm text-muted-foreground">This day has not happened yet.</p> : null}

          {loading ? (
            <div className="space-y-3">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
          ) : allFailed ? (
            <div role="alert" className="space-y-3 py-6 text-center">
              <p>{failures.map((f) => f.what).join(' and ')} could not be loaded. {getApiErrorMessage(failures[0].err, 'Check your connection and try again.')}</p>
              <Button onClick={() => failures.forEach((f) => f.retry())}>Try again</Button>
            </div>
          ) : shown.length ? (
            <ul className="divide-y">
              {shown.map((p) => <PersonRow key={p.key} person={p} onOpen={() => setOpenKey(p.key)} />)}
            </ul>
          ) : (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {view === 'all' ? 'No attendance on this day. Pick another day above.' : 'No matching records in this list.'}
            </p>
          )}

          {idle.length ? (
            <details className="pt-2">
              <summary className="cursor-pointer text-sm font-medium">Not planned today ({idle.length})</summary>
              <ul className="divide-y">{idle.map((p) => <PersonRow key={p.key} person={p} onOpen={() => setOpenKey(p.key)} />)}</ul>
            </details>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Download attendance for payroll</CardTitle>
          <CardDescription>
            One sheet for the dates you choose: each job, who was planned for it, and whether they checked in. Times are in IST.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <Label htmlFor="export-from">From</Label>
              <Input id="export-from" type="date" value={exportFrom} max={exportTo || undefined} onChange={(e) => setExportFrom(e.target.value)} className="w-40" aria-invalid={Boolean(rangeError)} aria-describedby="export-range-error" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="export-to">To</Label>
              <Input id="export-to" type="date" value={exportTo} min={exportFrom || undefined} onChange={(e) => setExportTo(e.target.value)} className="w-40" aria-invalid={Boolean(rangeError)} aria-describedby="export-range-error" />
            </div>
            <Button variant="outline" size="sm" onClick={() => { setExportFrom(monthStart(today)); setExportTo(today); }}>This month</Button>
            <Button variant="outline" size="sm" onClick={() => { const m = lastMonth(today); setExportFrom(m.from); setExportTo(m.to); }}>Last month</Button>
            <Button onClick={() => download(exportFrom, exportTo)} disabled={exporting || Boolean(rangeError)}>
              <Download className="size-4" />{exporting ? 'Preparing…' : 'Download spreadsheet'}
            </Button>
          </div>
          <p id="export-range-error" role={rangeError ? 'alert' : undefined} className="min-h-5 text-sm text-destructive">{rangeError}</p>
          {exportError ? (
            <Alert variant="destructive">
              <AlertDescription className="flex items-center gap-3">
                {exportError}
                <Button variant="outline" size="sm" onClick={() => download(exportFrom, exportTo)} disabled={exporting || Boolean(rangeError)}>Try again</Button>
              </AlertDescription>
            </Alert>
          ) : null}
        </CardContent>
      </Card>

      {opened ? (
        <AttendanceDetails
          who={opened.name}
          dayLabel={longDay(day)}
          entries={opened.entries}
          canDelete={Boolean(user?.is_dev)}
          onClose={() => setOpenKey(null)}
        />
      ) : null}
      {!global ? <MarkAttendanceDialog open={markOpen} onClose={() => setMarkOpen(false)} /> : null}
    </div>
  );
}
