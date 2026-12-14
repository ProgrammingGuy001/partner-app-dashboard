import React, { lazy, Suspense, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useJobs, useJobSummaryCounts, useOwnJobsByStatus, usePendingApprovalJobs } from '@/hooks/useJobs';
import { formatDate, installerLabel, isPausedToday, jobStatusLabel, jobTypeLabel, needsDailyStart, notStartedToday } from '@/lib/jobStatus';
import { chosenLang, switchLanguage } from '@/lib/i18n';
import { getApiErrorMessage } from '@/lib/apiError';
import { toast } from 'sonner';
import { useIPUsers } from '@/hooks/useIPUsers';
import { adminAPI, authAPI, jobAPI, type Job, type StartTodayResult } from '@/api/services';
import { useIPPerformance, usePayoutReport } from '@/hooks/useAnalytics';
import { Activity, Briefcase, CalendarCheck, Loader2, Package, Play, CheckCircle2, ChevronDown, ChevronRight, IndianRupee, Plus, Search, Users } from 'lucide-react';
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
const canStart = (job: Job) => job.status === 'created' || job.status === 'paused' || needsDailyStart(job);
type JobFormProps = React.ComponentProps<typeof JobFormModal>;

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

// Why a job needs a look today, or null when it is on track. Dates are YYYY-MM-DD, so string compare orders them.
const lateReason = (job: Job, today: string) => {
  if (job.status === 'completed' || job.status === 'creation_rejected') return null;
  if (job.delivery_date && job.delivery_date < today) return 'Past its delivery date';
  if (job.status === 'created' && job.start_date && job.start_date < today) return 'Start date has passed and work has not started';
  return null;
};

// Only a real person's name, for searching; the label for display comes from installerLabel.
const installerName = (job: Job) => (job.assigned_ip ? installerLabel(job) : '');

const Dashboard: React.FC = () => {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const hindi = typeof window !== 'undefined' && chosenLang() === 'hi';
  const navigate = useNavigate();
  const jobsQuery = useJobs();
  const [siteSearch, setSiteSearch] = useState('');
  // Props for the job form while it is open from this page; null when closed.
  const [jobForm, setJobForm] = useState<Pick<JobFormProps, 'job' | 'initialStep'> | null>(null);
  const [closingJob, setClosingJob] = useState<Job | null>(null);
  const [pausingId, setPausingId] = useState<number | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [checkedOn, setCheckedOn] = useState('');
  const [showAllLate, setShowAllLate] = useState(false);
  const queryClient = useQueryClient();
  const [startOpen, setStartOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startResult, setStartResult] = useState<StartTodayResult | null>(null);
  const [startError, setStartError] = useState('');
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
  const countsQuery = useJobSummaryCounts();
  const counts = countsQuery.data;
  // A supervisor's own jobs that a manager has not approved or has rejected.
  const isSupervisor = Boolean(currentUser) && !isSuperadmin;
  const waitingOwnQuery = useOwnJobsByStatus('pending_approval', isSupervisor);
  const rejectedOwnQuery = useOwnJobsByStatus('creation_rejected', isSupervisor);
  const reviewKey = `sitesChecked:${currentUser?.id}`;
  const reviewed = (checkedOn || (typeof window !== 'undefined' && localStorage.getItem(reviewKey))) === today;
  const { data: payout, isLoading: payoutLoading } = payoutQuery;
  const { data: ipPerformance = [], isLoading: performanceLoading } = performanceQuery;
  const failedQueries = [
    { label: 'Jobs', query: jobsQuery },
    { label: 'Installers', query: ipsQuery },
    { label: 'Job totals', query: countsQuery },
    ...(isSupervisor ? [
      { label: 'Your jobs waiting for approval', query: waitingOwnQuery },
      { label: 'Your rejected jobs', query: rejectedOwnQuery },
    ] : []),
    ...(isSuperadmin ? [
      { label: 'Jobs waiting for approval', query: pendingJobsQuery },
      { label: 'Purchase orders and bills waiting', query: waitingQuery },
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
  const query = siteSearch.trim().toLowerCase();
  // D2: a job that has never started needs its start today just like one paused overnight.
  const toStart = useMemo(() => jobs.filter(notStartedToday), [jobs]);
  const runStartToday = async () => {
    setStarting(true);
    setStartError('');
    try {
      const result = await jobAPI.startToday(toStart.map((job) => job.id!));
      setStartResult(result);
      toast.success(result.started.length === 1 ? 'Started 1 job' : `Started ${result.started.length} jobs`);
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
    } catch (err) {
      setStartError(getApiErrorMessage(err, 'The jobs were not started. Try again.'));
    } finally {
      setStarting(false);
    }
  };
  const closeStart = () => { setStartOpen(false); setStartResult(null); setStartError(''); };
  const visibleJobs = liveJobs.filter((job) => !query ||
    [job.name, job.customer_name, job.customer_phone, job.city, installerName(job), job.sales_order]
      .some((value) => value?.toLowerCase().includes(query)));
  const siteAction = (job: Job) => {
    if (canStart(job) && !isPausedToday(job)) {
      if (!job.assigned_ip_id && !job.assigned_ip && !job.installer_rostered && !job.supervisor_rostered) {
        return <Button size="sm" onClick={(event) => {
          event.stopPropagation();
          setJobForm({ job, initialStep: 'people' });
        }}>Choose installer</Button>;
      }
      return <Suspense fallback={null}><StartJobButton job={job} size="sm" onChanged={() => jobsQuery.refetch()} /></Suspense>;
    }
    return <Button asChild size="sm" variant="outline"><Link onClick={(e) => e.stopPropagation()} to={`/dashboard/jobs/${job.id}`}>Open job</Link></Button>;
  };
  const togglePauseToday = async (job: Job) => {
    const paused = isPausedToday(job);
    setPausingId(job.id!);
    try {
      await (paused ? jobAPI.resumeToday(job.id!) : jobAPI.pauseToday(job.id!));
      toast.success(paused ? 'Site is back on today' : 'Site paused for today. It is back on tomorrow.');
      await jobsQuery.refetch();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'That did not work. Check your internet connection and try again.'));
    } finally {
      setPausingId(null);
    }
  };
  const approvalCount = isSuperadmin ? pendingJobsQuery.data?.length : undefined;
  const waiting = waitingQuery.data;
  const orderCount = isSuperadmin ? waiting?.purchase_orders ?? undefined : undefined;
  const billCount = isSuperadmin ? waiting?.vendor_bills ?? undefined : undefined;
  const ownWaitingCount = isSupervisor ? waitingOwnQuery.data?.length : undefined;
  const ownRejectedCount = isSupervisor ? rejectedOwnQuery.data?.length : undefined;
  const unverifiedInstallers = ipsMissing ? undefined : ips.filter((ip) => !ip.is_id_verified).length;

  // Only things that need someone are listed; an empty list is the good news.
  const attention = [
    { count: approvalCount, label: 'Jobs to approve', to: '/dashboard/jobs#job-approvals' },
    { count: ownRejectedCount, label: 'Your rejected jobs to fix', to: '/dashboard/jobs#my-jobs' },
    { count: ownWaitingCount, label: 'Your jobs waiting for approval', to: '/dashboard/jobs#my-jobs' },
    { count: unverifiedInstallers, label: 'Installer IDs to check', to: '/dashboard/workers?filter=check' },
    { count: orderCount, label: 'Purchase orders to approve', to: '/dashboard/purchase-orders#orders' },
    { count: billCount, label: 'Vendor bills to approve', to: '/dashboard/purchase-orders#bills' },
  ].filter((item) => item.count);
  const attentionLoading = jobsLoading || ipsLoading || (isSupervisor && (waitingOwnQuery.isLoading || rejectedOwnQuery.isLoading))
    || (isSuperadmin && (pendingJobsQuery.isLoading || waitingQuery.isLoading));
  const allClear = !attentionLoading && attention.length === 0 && lateJobs.length === 0 && failedQueries.length === 0;

  return (
    <div className="mx-auto flex w-full max-w-[1320px] flex-col gap-6 lg:gap-7">
      <div className="flex items-center justify-between gap-2">
        <PageHeader
          title="Today"
          description={new Date().toLocaleDateString(hindi ? 'hi-IN' : 'en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'long' })}
        />
        <Button variant="outline" translate="no" onClick={() => switchLanguage(hindi ? 'en' : 'hi')}>{hindi ? 'English' : 'हिन्दी'}</Button>
      </div>

      {failedQueries.length > 0 && (
        <Card className="border-destructive/30 bg-destructive/5 py-0 shadow-none sm:py-0">
          <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <p role="alert" className="text-sm">
              <span className="font-semibold">Could not load: {failedQueries.map(({ label }) => label).join(', ')}.</span>{' '}
              Check your internet connection, then press Try again.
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
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <CheckCircle2 className="size-5 text-success" />Nothing needs your attention right now.
            </p>
          ) : !attention.length && !lateJobs.length ? (
            <p className="text-sm text-muted-foreground">Some tasks could not be checked.</p>
          ) : (
            <ul className="divide-y">
              {attention.map((item) => (
                <li key={item.label}>
                  <Link to={item.to} className="flex min-h-13 items-center gap-3 py-2 text-sm font-medium hover:text-primary sm:text-base">
                    <span className="min-w-8 rounded-md bg-primary/10 px-2 py-1 text-center font-semibold tabular-nums text-primary">{item.count}</span>
                    <span>{item.label}</span>
                    <ChevronRight aria-hidden="true" className="ml-auto size-5 shrink-0 text-muted-foreground" />
                  </Link>
                </li>
              ))}
              {lateJobs.slice(0, showAllLate ? undefined : 5).map(({ job, reason }) => (
                <li key={job.id} className="flex flex-col items-start gap-2 py-3 sm:flex-row sm:items-center sm:gap-3">
                  <p className="min-w-0 flex-1 text-sm">
                    <span className="font-medium">{job.name || job.customer_name || `Job #${job.id}`}</span>
                    <span className="text-muted-foreground"> · {reason}</span>
                  </p>
                  <Button asChild size="sm" variant="outline"><Link to={`/dashboard/jobs/${job.id}`}>Open job</Link></Button>
                </li>
              ))}
              {!showAllLate && lateJobs.length > 5 && (
                <li className="py-3 text-sm"><Button variant="outline" onClick={() => setShowAllLate(true)}>Show all late jobs</Button></li>
              )}
            </ul>
          )}
        </CardContent>
      </Card>

      <nav aria-label="Common tasks" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Button className="min-h-12" onClick={() => setJobForm({})}><Plus />New job</Button>
        <Button className="min-h-12" asChild variant="outline"><Link to="/dashboard/attendance"><CalendarCheck />Attendance</Link></Button>
        <Button className="min-h-12" asChild variant="outline"><Link to="/dashboard/site-requisite"><Package />Materials</Link></Button>
        <Button className="min-h-12" asChild variant="outline"><Link to={isSuperadmin ? '/dashboard/team' : '/dashboard/workers'}><Users />{isSuperadmin ? 'Team' : 'Installers'}</Link></Button>
      </nav>

      <Card className={TABLE_CARD}>
        <div className="space-y-3 border-b px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xl font-semibold tracking-tight">Active sites</h2>
            <Link to="/dashboard/jobs" className="text-sm font-medium text-primary hover:text-primary-hover">All jobs</Link>
          </div>
          {toStart.length > 0 && (
            <Button onClick={() => setStartOpen(true)}><Play />Start today's jobs ({toStart.length})</Button>
          )}
          {liveJobs.length > 0 && (
            <Button variant="outline" onClick={() => setReviewOpen(true)}>
              {reviewed && <CheckCircle2 className="text-success" />}
              {reviewed ? 'Sites reviewed today' : "Review today's sites"}
            </Button>
          )}
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              type="search"
              aria-label="Search active sites"
              placeholder="Name, phone or city"
              value={siteSearch}
              onChange={(e) => setSiteSearch(e.target.value)}
              className="min-h-11 pl-9"
              autoComplete="off"
            />
          </div>
        </div>
        {jobsLoading ? (
          <div className="space-y-3 p-5">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-6 w-full" />)}</div>
        ) : jobsMissing ? (
          <div className="flex flex-wrap items-center gap-3 p-5 text-sm">
            <p role="alert" className="text-muted-foreground">Active sites could not be loaded. Check your internet connection.</p>
            <Button size="sm" variant="outline" disabled={jobsQuery.isFetching} onClick={() => void jobsQuery.refetch()}>Try again</Button>
          </div>
        ) : liveJobs.length === 0 ? (
          <p className="p-8 text-center text-sm text-muted-foreground">No active sites yet. Choose New job to add one.</p>
        ) : !visibleJobs.length ? (
          <div className="space-y-3 p-5">
            <p role="status">No active sites match your search.</p>
            <Button variant="outline" onClick={() => setSiteSearch('')}>Clear search</Button>
          </div>
        ) : (
          <>
          <ul className="divide-y md:hidden">
            {visibleJobs.map((job) => {
              const status = jobStatusLabel(job);
              return (
                <li key={job.id} className="space-y-2 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <Link to={`/dashboard/jobs/${job.id}`} className="line-clamp-2 min-w-0 break-words text-sm font-semibold hover:underline">{job.name || job.customer_name || `Job #${job.id}`}</Link>
                    <StatusBadge status={status.tone}>{status.label}</StatusBadge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {job.city && <>{job.city} · </>}<span>{jobTypeLabel(job.type)}</span>
                    {job.start_date && <> · <span>Starts</span> {formatDate(job.start_date)}</>}
                  </p>
                  <p className="text-sm">{installerLabel(job)}</p>
                  {siteAction(job)}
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
              {visibleJobs.map((job) => {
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
                      {installerLabel(job)}
                    </TableCell>
                    <TableCell><StatusBadge status={status.tone}>{status.label}</StatusBadge></TableCell>
                    <TableCell className="text-right tabular-nums">{formatDate(job.start_date)}</TableCell>
                    <TableCell className="px-5 text-right">
                      {siteAction(job)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          </>
        )}
      </Card>

      <section aria-label="Totals" className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatCard title="Jobs working" value={counts ? counts.working : 'Unavailable'} icon={<Activity />} loading={countsQuery.isLoading} />
        <StatCard title="Jobs done" value={counts ? counts.done : 'Unavailable'} icon={<CheckCircle2 />} loading={countsQuery.isLoading} />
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

      <Dialog open={reviewOpen && !jobForm && !closingJob} onOpenChange={setReviewOpen}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Review today's sites</DialogTitle>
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
                      {[job.city, jobTypeLabel(job.type), installerLabel(job)].filter(Boolean).join(' · ')}
                    </p>
                    {reason && <p className="text-sm text-warning">{reason}</p>}
                  </div>
                  <StatusBadge status={status.tone}>{status.label}</StatusBadge>
                  <Button size="sm" variant="outline" onClick={() => setJobForm({ job, initialStep: 'work' })}>Update</Button>
                  <Button size="sm" variant="outline" disabled={pausingId === job.id} onClick={() => void togglePauseToday(job)}>
                    {isPausedToday(job) ? 'Undo pause' : 'Pause today'}
                  </Button>
                  {canStart(job) && !isPausedToday(job) && siteAction(job)}
                  {['in_progress', 'paused'].includes(job.status) && <Button size="sm" onClick={() => setClosingJob(job)}>Mark as done</Button>}
                </li>
              );
            })}
          </ul>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setJobForm({})}><Plus />New job</Button>
            <Button onClick={() => {
              localStorage.setItem(reviewKey, today);
              setCheckedOn(today);
              setReviewOpen(false);
            }}>All sites are up to date</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={startOpen} onOpenChange={(open) => { if (!open && !starting) closeStart(); }}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{startResult ? 'Jobs started' : "Start today's jobs?"}</DialogTitle>
            <DialogDescription>
              {startResult
                ? 'Installers can check in to the jobs that started.'
                : 'Installers can check in to a job once you start it today. These jobs will start:'}
            </DialogDescription>
          </DialogHeader>
          {startResult ? (
            <div className="space-y-3 text-sm">
              <p role="status" className="font-medium">{startResult.started.length === 1 ? 'Started 1 job' : `Started ${startResult.started.length} jobs`}</p>
              {startResult.skipped.length > 0 && (
                <div>
                  <p className="font-medium text-destructive">{startResult.skipped.length === 1 ? '1 job was not started' : `${startResult.skipped.length} jobs were not started`}</p>
                  <ul className="mt-1 list-disc space-y-1 pl-5">
                    {startResult.skipped.map((job) => <li key={job.id}><span className="font-medium">{job.name}</span>: {job.reason}</li>)}
                  </ul>
                </div>
              )}
            </div>
          ) : (
            <>
              <ul className="max-h-72 divide-y overflow-y-auto rounded-lg border text-sm">
                {toStart.map((job) => (
                  <li key={job.id} className="px-3 py-2">
                    <span className="font-medium">{job.name || job.customer_name || `Job #${job.id}`}</span>
                    <span className="text-muted-foreground"> · {[job.city, installerLabel(job)].filter(Boolean).join(' · ')}</span>
                  </li>
                ))}
              </ul>
              {startError && <p role="alert" className="text-sm text-destructive">{startError}</p>}
            </>
          )}
          <DialogFooter>
            {startResult ? (
              <Button onClick={closeStart}>Close</Button>
            ) : (
              <>
                <Button variant="outline" onClick={closeStart} disabled={starting}>Not now</Button>
                <Button onClick={() => void runStartToday()} disabled={starting}>
                  {starting ? <Loader2 className="animate-spin" /> : <Play />}{startError ? 'Try again' : 'Start jobs'}
                </Button>
              </>
            )}
          </DialogFooter>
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
