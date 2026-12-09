import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useJobs, usePendingApprovalJobs } from '@/hooks/useJobs';
import { useIPUsers } from '@/hooks/useIPUsers';
import { useAttendance } from '@/hooks/useAttendance';
import { authAPI, type Job } from '@/api/services';
import { useIPPerformance, usePayoutReport } from '@/hooks/useAnalytics';
import { Activity, Briefcase, CheckCircle2, ChevronDown, IndianRupee, Plus, Users } from 'lucide-react';
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { PageHeader } from "@/components/PageHeader";
import { StatCard } from "@/components/StatCard";
import { StatusBadge } from "@/components/StatusBadge";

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
  const jobsQuery = useJobs();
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
  const inProgress = useMemo(() => jobs.filter((job) => job.status === 'in_progress'), [jobs]);
  const approvalCount = isSuperadmin ? pendingJobsQuery.data?.length : undefined;
  const missingReports = attendanceQuery.data?.missing_reports?.length;
  const unverifiedInstallers = ipsMissing ? undefined : ips.filter((ip) => !ip.is_id_verified).length;

  // Only things that need someone are listed; an empty list is the good news.
  const attention = [
    { count: approvalCount, text: (n: number) => `${n} new job${n === 1 ? ' is' : 's are'} waiting for your approval`, to: '/dashboard/jobs#job-approvals', action: (n: number) => `Review ${n} job${n === 1 ? '' : 's'}` },
    { count: missingReports, text: (n: number) => `${n} visit report${n === 1 ? ' is' : 's are'} missing from the last 7 days`, to: '/dashboard/attendance?filter=report_missing', action: (n: number) => `See ${n} missing report${n === 1 ? '' : 's'}` },
    { count: unverifiedInstallers, text: (n: number) => `${n} installer${n === 1 ? ' needs' : 's need'} an ID check`, to: '/dashboard/workers', action: (n: number) => `Check ${n} installer ID${n === 1 ? '' : 's'}` },
  ].filter((item) => item.count);
  const attentionLoading = jobsLoading || ipsLoading || attendanceQuery.isLoading
    || (isSuperadmin && pendingJobsQuery.isLoading);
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

      <Card className={TABLE_CARD}>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-4">
          <h2 className="font-semibold">Jobs on site now</h2>
          <Link to="/dashboard/jobs" className="text-sm font-medium text-primary hover:text-primary-hover">All jobs</Link>
        </div>
        {jobsLoading ? (
          <div className="space-y-3 p-5">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-6 w-full" />)}</div>
        ) : jobsMissing ? (
          <p className="p-5 text-sm text-muted-foreground">Jobs could not be loaded. Press Try again at the top of the page.</p>
        ) : inProgress.length === 0 ? (
          <p className="p-8 text-center text-sm text-muted-foreground">No job is being worked on right now.</p>
        ) : (
          <Table>
            <TableHeader className="bg-muted/60">
              <TableRow>
                <TableHead className="px-5">Job</TableHead>
                <TableHead>City</TableHead>
                <TableHead>Installer</TableHead>
                <TableHead className="px-5 text-right">Due</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {inProgress.slice(0, 6).map((job) => (
                <TableRow key={job.id}>
                  <TableCell className="px-5 font-medium">
                    <Link to={`/dashboard/jobs/${job.id}`} className="hover:underline">{job.name || job.customer_name || 'Untitled job'}</Link>
                  </TableCell>
                  <TableCell>{job.city || '—'}</TableCell>
                  <TableCell>{installerName(job) || (job.supervisor_rostered ? 'Supervisor visit' : <StatusBadge status="warning">Not assigned</StatusBadge>)}</TableCell>
                  <TableCell className="px-5 text-right tabular-nums">{job.delivery_date ? new Date(job.delivery_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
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

    </div>
  );
};

export default Dashboard;
