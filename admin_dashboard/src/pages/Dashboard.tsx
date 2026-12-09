import React, { lazy, Suspense, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useJobs, usePendingApprovalJobs } from '@/hooks/useJobs';
import { useCustomers } from '@/hooks/useCustomers';
import { isPausedToday, jobStatusLabel } from '@/lib/jobStatus';
import { getApiErrorMessage } from '@/lib/apiError';
import { toast } from 'sonner';
import { useIPUsers } from '@/hooks/useIPUsers';
import { useAttendance } from '@/hooks/useAttendance';
import { adminAPI, authAPI, jobAPI, type Job } from '@/api/services';
import { useIPPerformance, usePayoutReport } from '@/hooks/useAnalytics';
import { Activity, Briefcase, CheckCircle2, ChevronDown, IndianRupee, Plus, Search, Users } from 'lucide-react';
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { PageHeader } from "@/components/PageHeader";
import { StatCard } from "@/components/StatCard";
import { StatusBadge } from "@/components/StatusBadge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const JobFormModal = lazy(() => import('@/components/JobFormModal'));
const CloseJobDialog = lazy(() => import('@/components/CloseJobDialog'));
const StartJobButton = lazy(() => import('@/components/StartJobButton'));
// Not-started and paused sites get a Start button; it asks for anything missing first.
const canStart = (job: Job) => job.status === 'created' || job.status === 'paused';
// The live-sites check opens every time Home opens, unless it was turned off for today in this browser.
const SITES_CHECKED_KEY = 'liveSitesCheckedOn';
type JobFormProps = React.ComponentProps<typeof JobFormModal>;

const JOB_TYPE_LABEL: Record<string, string> = {
  site_validation: 'Site validation',
  measurement: 'Site measurement',
  site_readiness: 'Site readiness',
  grn: 'Materials received',
  installation: 'Installation',
};
const jobTypeLabel = (type?: string | null) =>
  type ? JOB_TYPE_LABEL[type.trim().toLowerCase().replace(/\s+/g, '_')] ?? type.replaceAll('_', ' ') : '—';

const isLive = (job: Job) => job.status !== 'completed' && job.status !== 'creation_rejected';

const PERIODS = [
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
  { value: 'quarter', label: 'Quarter' },
  { value: 'year', label: 'Year' },
] as const;
type Period = typeof PERIODS[number]['value'];

const formatCurrency = (value?: number) => new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
}).format(value || 0);

// Table cards carry their own header row, so they drop the Card's default padding and gap.
const TABLE_CARD = 'gap-0 overflow-hidden py-0 shadow-none sm:gap-0 sm:py-0';

const isoDay = (offsetDays = 0) =>
  new Date(Date.now() + offsetDays * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

// Why a job needs a look today, or null when it is on track. Dates are YYYY-MM-DD, so string compare orders them.
const lateReason = (job: Job, today: string) => {
  if (job.status === 'completed' || job.status === 'creation_rejected') return null;
  if (job.delivery_date && job.delivery_date < today) return 'Past its delivery date';
  if (job.status === 'created' && job.start_date && job.start_date < today) return 'Start date has passed and work has not started';
  return null;
};

const installerName = (job: Job) =>
  job.assigned_ip
    ? `${job.assigned_ip.first_name ?? ''} ${job.assigned_ip.last_name ?? ''}`.trim() || job.assigned_ip.phone_number || ''
    : '';

const Dashboard: React.FC = () => {
  const today = isoDay();
  const navigate = useNavigate();
  const jobsQuery = useJobs();
  const customersQuery = useCustomers();
  const [siteSearch, setSiteSearch] = useState('');
  // Props for the job form while it is open from this page; null when closed.
  const [jobForm, setJobForm] = useState<Pick<JobFormProps, 'job' | 'initialStep' | 'initialCustomer'> | null>(null);
  const [closingJob, setClosingJob] = useState<Job | null>(null);
  const [pausingId, setPausingId] = useState<number | null>(null);
  // Closed for this visit only; reopening Home shows it again unless it is off for today.
  const [sitesChecked, setSitesChecked] = useState(() => localStorage.getItem(SITES_CHECKED_KEY) === isoDay());
  const siteSearchRef = useRef<HTMLInputElement>(null);
  const ipsQuery = useIPUsers();
  const { data: jobsData, isLoading: jobsLoading } = jobsQuery;
  const { data: ipsData, isLoading: ipsLoading } = ipsQuery;
  const { data: currentUser } = useQuery({
    queryKey: ['auth', 'user'],
    queryFn: () => authAPI.getCurrentUser(),
    staleTime: 5 * 60 * 1000,
  });
  const isSuperadmin = Boolean((currentUser?.is_superadmin || currentUser?.is_dev || currentUser?.is_city_ops));
  const [payoutPeriod, setPayoutPeriod] = useState<Period>('month');
  const payoutQuery = usePayoutReport({ period: payoutPeriod }, isSuperadmin);
  const performanceQuery = useIPPerformance(isSuperadmin);
  const pendingJobsQuery = usePendingApprovalJobs(isSuperadmin);
  // Same key as the sidebar badges, so both share one request.
  const waitingQuery = useQuery({
    queryKey: ['admin', 'waiting-counts'],
    queryFn: () => adminAPI.getWaitingCounts(),
    enabled: isSuperadmin,
    refetchInterval: 60 * 1000,
  });
  // limit 1: only the missing_reports list is used, not the records.
  const attendanceQuery = useAttendance({ date_from: isoDay(-7), date_to: today, limit: 1 });
  const { data: payout, isLoading: payoutLoading } = payoutQuery;
  const { data: ipPerformance = [], isLoading: performanceLoading } = performanceQuery;
  const failedQueries = [
    { label: 'Jobs', query: jobsQuery },
    { label: 'Installers', query: ipsQuery },
    { label: 'Missing visit reports', query: attendanceQuery },
    ...(isSuperadmin ? [
      { label: 'Jobs waiting for approval', query: pendingJobsQuery },
      { label: 'Invoices, purchase orders and bills waiting', query: waitingQuery },
      { label: 'Payouts', query: payoutQuery },
      { label: 'Installer performance', query: performanceQuery },
    ] : []),
  ].filter(({ query }) => query.isError);
  const jobsMissing = jobsQuery.isError && !jobsData;
  const ipsMissing = ipsQuery.isError && !ipsData;

  const jobs = useMemo(() => (Array.isArray(jobsData) ? jobsData : []), [jobsData]);
  const ips = useMemo(() => (Array.isArray(ipsData) ? ipsData : []), [ipsData]);
  const lateJobs = useMemo(
    () => jobs.flatMap((job) => { const reason = lateReason(job, today); return reason ? [{ job, reason }] : []; }),
    [jobs, today],
  );
  const liveJobs = useMemo(() => jobs.filter(isLive), [jobs]);
  // Late sites first: those are the ones most likely to need a new date or closing.
  const sitesToCheck = useMemo(
    () => [...liveJobs].sort((a, b) => Number(Boolean(lateReason(b, today))) - Number(Boolean(lateReason(a, today)))),
    [liveJobs, today],
  );
  const markSitesChecked = () => setSitesChecked(true);
  const togglePauseToday = async (job: Job) => {
    const paused = isPausedToday(job);
    setPausingId(job.id!);
    try {
      await (paused ? jobAPI.resumeToday(job.id!) : jobAPI.pauseToday(job.id!));
      toast.success(paused ? 'Site is back on today' : 'Site paused for today. It is back on the roster tomorrow.');
      await jobsQuery.refetch();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'That did not work. Check your internet connection and try again.'));
    } finally {
      setPausingId(null);
    }
  };
  const hideSitesCheckToday = () => { localStorage.setItem(SITES_CHECKED_KEY, today); setSitesChecked(true); };
  const customerMatches = useMemo(() => {
    const q = siteSearch.trim().toLowerCase();
    if (!q) return [];
    return (customersQuery.data ?? [])
      .filter((c) => c.name.toLowerCase().includes(q) || (c.phone_number ?? '').includes(q))
      .slice(0, 6);
  }, [customersQuery.data, siteSearch]);
  const inProgress = useMemo(() => jobs.filter((job) => job.status === 'in_progress'), [jobs]);
  const approvalCount = isSuperadmin ? pendingJobsQuery.data?.length : undefined;
  const waiting = waitingQuery.data;
  const invoiceCount = isSuperadmin ? waiting?.invoices ?? undefined : undefined;
  const orderCount = isSuperadmin ? waiting?.purchase_orders ?? undefined : undefined;
  const billCount = isSuperadmin ? waiting?.vendor_bills ?? undefined : undefined;
  const missingReports = attendanceQuery.data?.missing_reports?.length;
  const unverifiedInstallers = ipsMissing ? undefined : ips.filter((ip) => !ip.is_id_verified).length;

  // Only things that need someone are listed; an empty list is the good news.
  const attention = [
    { count: approvalCount, text: (n: number) => `${n} new job${n === 1 ? ' is' : 's are'} waiting for your approval`, to: '/dashboard/jobs#job-approvals', action: (n: number) => `Review ${n} job${n === 1 ? '' : 's'}` },
    { count: missingReports, text: (n: number) => `${n} visit report${n === 1 ? ' is' : 's are'} missing from the last 7 days`, to: '/dashboard/attendance?filter=report_missing', action: (n: number) => `See ${n} missing report${n === 1 ? '' : 's'}` },
    { count: unverifiedInstallers, text: (n: number) => `${n} installer${n === 1 ? ' needs' : 's need'} an ID check`, to: '/dashboard/workers?filter=check', action: (n: number) => `Check ${n} installer ID${n === 1 ? '' : 's'}` },
    { count: invoiceCount, text: (n: number) => `${n} invoice${n === 1 ? ' is' : 's are'} waiting for your approval`, to: '/dashboard/jobs', action: (n: number) => `Check ${n} invoice${n === 1 ? '' : 's'}` },
    { count: orderCount, text: (n: number) => `${n} purchase order${n === 1 ? ' is' : 's are'} waiting for your approval`, to: '/dashboard/purchase-orders', action: (n: number) => `Review ${n} purchase order${n === 1 ? '' : 's'}` },
    { count: billCount, text: (n: number) => `${n} vendor bill${n === 1 ? ' is' : 's are'} waiting for your approval`, to: '/dashboard/purchase-orders#bills', action: (n: number) => `Review ${n} vendor bill${n === 1 ? '' : 's'}` },
  ].filter((item) => item.count);
  const attentionLoading = jobsLoading || ipsLoading || attendanceQuery.isLoading
    || (isSuperadmin && (pendingJobsQuery.isLoading || waitingQuery.isLoading));
  const allClear = !attentionLoading && attention.length === 0 && lateJobs.length === 0 && failedQueries.length === 0;

  return (
    <div className="mx-auto flex w-full max-w-[1320px] flex-col gap-6 lg:gap-7">
      <PageHeader
        title="Today"
        description={new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}
        actions={
          <nav aria-label="Common tasks" className="flex flex-wrap gap-2">
            <Button asChild variant="outline"><Link to="/dashboard/attendance">Check attendance</Link></Button>
            <Button asChild><Link to="/dashboard/jobs?new=1"><Plus className="size-4" />New job</Link></Button>
          </nav>
        }
      />

      <Card className={TABLE_CARD}>
        <div className="space-y-3 border-b px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xl font-semibold tracking-tight">Live sites</h2>
            <Link to="/dashboard/jobs" className="text-sm font-medium text-primary hover:text-primary-hover">All jobs</Link>
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              role="combobox"
              aria-expanded={Boolean(siteSearch.trim())}
              aria-controls="site-options"
              ref={siteSearchRef}
              aria-label="Find a customer or add a new site"
              placeholder="Find a customer or add a new site"
              value={siteSearch}
              onChange={(e) => setSiteSearch(e.target.value)}
              className="pl-9"
              autoComplete="off"
            />
            {siteSearch.trim() && (
              <ul id="site-options" role="listbox" className="absolute z-20 mt-1 w-full overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-md">
                {customerMatches.map((c) => (
                  <li key={c.id} role="option" aria-selected={false}>
                    <button
                      type="button"
                      className="block w-full px-3 py-2 text-left text-sm hover:bg-muted"
                      onClick={() => { setJobForm({ initialCustomer: { id: c.id, name: c.name } }); setSiteSearch(''); }}
                    >
                      <span className="font-medium">{c.name}</span>
                      <span className="text-muted-foreground">{[c.city, c.phone_number].filter(Boolean).map((x) => ` · ${x}`)}</span>
                    </button>
                  </li>
                ))}
                {customersQuery.isError && (
                  <li role="presentation" className="px-3 py-2 text-xs text-muted-foreground">Saved customers could not be loaded, so only new sites can be added right now.</li>
                )}
                <li role="option" aria-selected={false}>
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm font-medium text-primary hover:bg-muted"
                    onClick={() => { setJobForm({ initialCustomer: { name: siteSearch.trim() } }); setSiteSearch(''); }}
                  >
                    <Plus className="size-4" aria-hidden="true" />Add “{siteSearch.trim()}” as a new site
                  </button>
                </li>
              </ul>
            )}
          </div>
        </div>
        {jobsLoading ? (
          <div className="space-y-3 p-5">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-6 w-full" />)}</div>
        ) : jobsMissing ? (
          <div className="flex flex-wrap items-center gap-3 p-5 text-sm">
            <p role="alert" className="text-muted-foreground">Live sites could not be loaded. Check your internet connection.</p>
            <Button size="sm" variant="outline" disabled={jobsQuery.isFetching} onClick={() => void jobsQuery.refetch()}>Try again</Button>
          </div>
        ) : liveJobs.length === 0 ? (
          <p className="p-8 text-center text-sm text-muted-foreground">No live sites yet. Search above to add one.</p>
        ) : (
          <>
          <ul className="divide-y md:hidden">
            {liveJobs.map((job) => {
              const status = jobStatusLabel(job);
              return (
                <li key={job.id} className="space-y-2 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <Link to={`/dashboard/jobs/${job.id}`} className="line-clamp-2 min-w-0 break-words text-sm font-semibold hover:underline">{job.name || job.customer_name || `Job #${job.id}`}</Link>
                    <StatusBadge status={status.tone}>{status.label}</StatusBadge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {[job.city, jobTypeLabel(job.type)].filter(Boolean).join(' · ')}
                    {job.start_date ? ` · Starts ${new Date(job.start_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}` : ''}
                  </p>
                  {installerName(job) || (job.supervisor_rostered ? 'Supervisor visit' : (
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="text-muted-foreground">No installer yet</span>
                      <Button size="sm" variant="outline" onClick={() => setJobForm({ job, initialStep: 'people' })}>Choose installer</Button>
                    </div>
                  ))}
                </li>
              );
            })}
          </ul>
          <Table className="hidden md:table">
            <TableHeader className="bg-muted/60">
              <TableRow>
                <TableHead className="px-5">Customer</TableHead>
                <TableHead>City</TableHead>
                <TableHead>Job</TableHead>
                <TableHead>Installer</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Starts</TableHead>
                <TableHead className="px-5"><span className="sr-only">Actions</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {liveJobs.map((job) => {
                const status = jobStatusLabel(job);
                const open = () => navigate(`/dashboard/jobs/${job.id}`);
                return (
                  <TableRow
                    key={job.id}
                    tabIndex={0}
                    onClick={open}
                    onKeyDown={(e) => { if (e.target === e.currentTarget && e.key === 'Enter') open(); }}
                    className="cursor-pointer"
                  >
                    <TableCell className="px-5 font-medium">{job.name || job.customer_name || `Job #${job.id}`}</TableCell>
                    <TableCell>{job.city || '—'}</TableCell>
                    <TableCell>{jobTypeLabel(job.type)}</TableCell>
                    <TableCell>
                      {installerName(job) || (job.supervisor_rostered ? 'Supervisor visit' : (
                        <span className="text-muted-foreground">No installer yet</span>
                      ))}
                    </TableCell>
                    <TableCell><StatusBadge status={status.tone}>{status.label}</StatusBadge></TableCell>
                    <TableCell className="text-right tabular-nums">{job.start_date ? new Date(job.start_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '—'}</TableCell>
                    <TableCell className="px-5 text-right">
                      {canStart(job) && !isPausedToday(job) && (!installerName(job) && !job.supervisor_rostered
                        ? <span className="text-sm text-muted-foreground">Add an installer to start</span>
                        : <Suspense fallback={null}><StartJobButton job={job} size="sm" onChanged={() => jobsQuery.refetch()} /></Suspense>)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          </>
        )}
      </Card>

      {failedQueries.length > 0 && (
        <Card className="border-destructive/30 bg-destructive/5 py-0 shadow-none sm:py-0">
          <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <p role="alert" className="text-sm">
              <span className="font-semibold">Could not load: {failedQueries.map(({ label }) => label).join(', ')}.</span>{' '}
              Everything else below is still correct. Check your internet connection, then press Try again.
            </p>
            <Button variant="outline" size="sm" disabled={failedQueries.some(({ query }) => query.isFetching)} onClick={() => { failedQueries.forEach(({ query }) => void query.refetch()); }}>Try again</Button>
          </CardContent>
        </Card>
      )}

      <Card className="shadow-none">
        <CardContent className="space-y-3">
          <h2 className="text-xl font-semibold tracking-tight">Needs your attention</h2>
          {attentionLoading ? (
            <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
          ) : allClear ? (
            <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <CheckCircle2 className="size-5 text-success" />Nothing needs your attention right now.
            </p>
          ) : (
            <ul className="divide-y">
              {attention.map((item) => (
                <li key={item.to} className="flex flex-wrap items-center gap-3 py-3">
                  <p className="min-w-0 flex-1 text-sm">{item.text(item.count!)}</p>
                  <Button asChild size="sm"><Link to={item.to}>{item.action(item.count!)}</Link></Button>
                </li>
              ))}
              {lateJobs.slice(0, 5).map(({ job, reason }) => (
                <li key={job.id} className="flex flex-wrap items-center gap-3 py-3">
                  <p className="min-w-0 flex-1 text-sm">
                    <span className="font-medium">{job.name || job.customer_name || `Job #${job.id}`}</span>
                    <span className="text-muted-foreground"> · {reason}</span>
                  </p>
                  <Button asChild size="sm" variant="outline"><Link to={`/dashboard/jobs/${job.id}`}>Open job</Link></Button>
                </li>
              ))}
              {lateJobs.length > 5 && (
                <li className="py-3 text-sm"><Link to="/dashboard/jobs" className="font-medium text-primary hover:text-primary-hover">See all {lateJobs.length} late jobs in the jobs list</Link></li>
              )}
            </ul>
          )}
        </CardContent>
      </Card>

      <section aria-label="Totals" className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatCard title="Jobs working" value={jobsMissing ? 'Unavailable' : inProgress.length} icon={<Activity />} loading={jobsLoading} />
        <StatCard title="Jobs done" value={jobsMissing ? 'Unavailable' : jobs.filter((job) => job.status === 'completed').length} description="Among the latest 100 jobs" icon={<CheckCircle2 />} loading={jobsLoading} />
        <StatCard title="Installers free" value={ipsMissing ? 'Unavailable' : ips.filter((ip) => !ip.is_assigned).length} description={ipsMissing ? undefined : `${ips.length} installers in total`} icon={<Users />} loading={ipsLoading} />
      </section>

      {isSuperadmin && (
        <details className="group space-y-4" >
          <summary className="flex cursor-pointer items-center gap-2 text-xl font-semibold tracking-tight"><ChevronDown className="size-5 transition-transform group-open:rotate-180" />Payouts and installer performance</summary>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 id="payout-analytics-title" className="text-xl font-semibold tracking-tight">Payouts</h2>
              <p className="text-sm text-muted-foreground">
                {payout?.start_date && payout?.end_date ? `${payout.start_date} to ${payout.end_date} · ` : ''}Only managers see this
              </p>
            </div>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              aria-label="Payout period"
              value={payoutPeriod}
              onValueChange={(value) => { if (value) setPayoutPeriod(value as Period); }}
            >
              {PERIODS.map((period) => (
                <ToggleGroupItem key={period.value} value={period.value} className="px-3">{period.label}</ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>

          {payoutQuery.isError && !payout ? (
            <p className="text-sm text-muted-foreground">Payout figures could not be loaded. Press Try again at the top of the page.</p>
          ) : (
            <div className="grid gap-4 sm:grid-cols-3">
              <StatCard title="Jobs in this period" value={payout?.total_jobs ?? 0} icon={<Briefcase />} loading={payoutLoading} />
              <StatCard title="Total payout" value={formatCurrency(payout?.total_payout)} icon={<IndianRupee />} loading={payoutLoading} />
              <StatCard title="Extra expenses" value={formatCurrency(payout?.total_additional_expense)} icon={<Activity />} loading={payoutLoading} />
            </div>
          )}

          <Card className={TABLE_CARD}>
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b px-5 py-4">
              <h3 className="font-semibold">Installer performance</h3>
              <p className="text-xs text-muted-foreground">All-time jobs and payouts</p>
            </div>
            {performanceLoading ? (
              <div className="space-y-3 p-5">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-6 w-full" />)}</div>
            ) : performanceQuery.isError && !performanceQuery.data ? (
              <p className="p-5 text-sm text-muted-foreground">Installer performance could not be loaded. Press Try again at the top of the page.</p>
            ) : ipPerformance.length === 0 ? (
              <p className="p-8 text-center text-sm text-muted-foreground">No installer performance data yet.</p>
            ) : (
              <Table>
                <TableHeader className="bg-muted/60">
                  <TableRow>
                    <TableHead className="px-5">Installer</TableHead>
                    <TableHead className="text-right">Jobs</TableHead>
                    <TableHead className="px-5 text-right">Payout</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {ipPerformance.map((ip) => (
                    <TableRow key={ip.ip_id}>
                      <TableCell className="px-5 font-medium">{ip.ip_name}</TableCell>
                      <TableCell className="text-right font-mono tabular-nums">{ip.job_count}</TableCell>
                      <TableCell className="px-5 text-right font-mono font-medium tabular-nums">{formatCurrency(ip.total_payout)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Card>
        </details>
      )}

      <Dialog open={!sitesChecked && !jobForm && !closingJob && !jobsLoading && sitesToCheck.length > 0} onOpenChange={(open) => { if (!open) markSitesChecked(); }}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Are these sites still live?</DialogTitle>
            <DialogDescription>
              Check today's sites before the day starts. Update a site whose date or installer changed, mark finished ones as done, and add any new site.
            </DialogDescription>
          </DialogHeader>
          <ul className="divide-y rounded-lg border">
            {sitesToCheck.map((job) => {
              const status = jobStatusLabel(job);
              const reason = lateReason(job, today);
              return (
                <li key={job.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
                  <div className="min-w-0 basis-full">
                    <p className="truncate font-medium">{job.name || job.customer_name || `Job #${job.id}`}</p>
                    <p className="text-sm text-muted-foreground">
                      {[job.city, jobTypeLabel(job.type), installerName(job) || 'No installer yet'].filter(Boolean).join(' · ')}
                    </p>
                    {reason && <p className="text-sm text-warning">{reason}</p>}
                  </div>
                  <StatusBadge status={status.tone}>{status.label}</StatusBadge>
                  <Button size="sm" variant="outline" onClick={() => setJobForm({ job, initialStep: installerName(job) ? 'work' : 'people' })}>Update</Button>
                  <Button size="sm" variant="outline" disabled={pausingId === job.id} onClick={() => void togglePauseToday(job)}>
                    {isPausedToday(job) ? 'Undo pause' : 'Pause today'}
                  </Button>
                  {canStart(job) && !isPausedToday(job) && (!installerName(job)
                    ? <span className="text-sm text-muted-foreground">Add an installer to start</span>
                    : <Suspense fallback={null}><StartJobButton job={job} size="sm" onChanged={() => jobsQuery.refetch()} /></Suspense>)}
                  {job.status === 'in_progress' && <Button size="sm" onClick={() => setClosingJob(job)}>Mark as done</Button>}
                </li>
              );
            })}
          </ul>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => { markSitesChecked(); setTimeout(() => siteSearchRef.current?.focus(), 0); }}><Plus className="size-4" />Add a site</Button>
            <Button onClick={markSitesChecked}>All sites are up to date</Button>
          </DialogFooter>
          <button type="button" onClick={hideSitesCheckToday} className="self-center text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
            Don't show this again today
          </button>
        </DialogContent>
      </Dialog>

      {closingJob && (
        <Suspense fallback={null}>
          <CloseJobDialog job={closingJob} onClose={() => setClosingJob(null)} onSuccess={() => { void jobsQuery.refetch(); setClosingJob(null); }} />
        </Suspense>
      )}

      {jobForm && (
        <Suspense fallback={null}>
          <JobFormModal
            {...jobForm}
            isSuperadmin={isSuperadmin}
            onClose={() => setJobForm(null)}
            onSuccess={() => { void jobsQuery.refetch(); setJobForm(null); }}
          />
        </Suspense>
      )}
    </div>
  );
};

export default Dashboard;
