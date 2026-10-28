import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useJobs } from '@/hooks/useJobs';
import { useIPUsers } from '@/hooks/useIPUsers';
import { authAPI, type Job } from '@/api/services';
import { useIPPerformance, useJobStages, usePayoutReport } from '@/hooks/useAnalytics';
import { Activity, ArrowRight, Briefcase, CheckCircle2, IndianRupee, Users } from 'lucide-react';
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { PageHeader } from "@/components/PageHeader";
import { StatCard } from "@/components/StatCard";
import { StatusBadge, type Status } from "@/components/StatusBadge";
import { JOB_STATUS, jobStatusMeta } from "@/lib/jobStatus";

const JOB_STATUS_ORDER = ['created', 'pending_approval', 'in_progress', 'paused', 'completed', 'creation_rejected'] as const;

const TONE_BAR: Record<Status, string> = {
  neutral: 'bg-muted-foreground',
  warning: 'bg-warning',
  info: 'bg-info',
  success: 'bg-success',
  danger: 'bg-destructive',
};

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

const formatShortDate = (value?: string | null) =>
  value ? new Date(value).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '—';

// Table cards carry their own header row, so they drop the Card's default padding and gap.
const TABLE_CARD = 'gap-0 overflow-hidden py-0 shadow-none sm:gap-0 sm:py-0';

const Dashboard: React.FC = () => {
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
  const stagesQuery = useJobStages(isSuperadmin);
  const performanceQuery = useIPPerformance(isSuperadmin);
  const { data: payout, isLoading: payoutLoading } = payoutQuery;
  const { data: jobStages = [], isLoading: stagesLoading } = stagesQuery;
  const { data: ipPerformance = [], isLoading: performanceLoading } = performanceQuery;
  const failedQueries = [
    { label: 'Jobs', query: jobsQuery },
    { label: 'Personnel', query: ipsQuery },
    ...(isSuperadmin ? [
      { label: 'Job totals', query: stagesQuery },
      { label: 'Payouts', query: payoutQuery },
      { label: 'Personnel performance', query: performanceQuery },
    ] : []),
  ].filter(({ query }) => query.isError);
  const jobsMissing = jobsQuery.isError && !jobsData;
  const ipsMissing = ipsQuery.isError && !ipsData;

  const stats = useMemo(() => {
    const jobs = Array.isArray(jobsData) ? jobsData : [];
    const ips = Array.isArray(ipsData) ? ipsData : [];
    return {
      totalJobs: jobs.length,
      activeJobs: jobs.filter((job) => job.status === 'in_progress').length,
      completedJobs: jobs.filter((job) => job.status === 'completed').length,
      totalIPs: ips.length,
      pendingIPs: ips.filter((ip) => !ip.is_id_verified).length,
      availableIPs: ips.filter((ip) => !ip.is_assigned).length,
    };
  }, [jobsData, ipsData]);

  const statusCounts = useMemo<Record<string, number>>(() => (
    isSuperadmin && jobStages.length > 0
      ? Object.fromEntries(jobStages.map((stage) => [stage.status, stage.count]))
      : (Array.isArray(jobsData) ? jobsData : []).reduce<Record<string, number>>((result, job) => {
          const key = job.status || 'created';
          result[key] = (result[key] || 0) + 1;
          return result;
        }, {})
  ), [isSuperadmin, jobStages, jobsData]);

  const statusBars = useMemo(() => {
    const rows = JOB_STATUS_ORDER
      .map((status) => ({ status, ...JOB_STATUS[status], count: statusCounts[status] || 0 }))
      .filter((row) => row.count > 0);
    const max = Math.max(1, ...rows.map((row) => row.count));
    return rows.map((row) => ({ ...row, width: `${Math.max(2, Math.round((row.count / max) * 100))}%` }));
  }, [statusCounts]);

  const recentJobs = useMemo(() => {
    const jobs = (jobsData as Job[]) || [];
    return [...jobs]
      .sort((a, b) => {
        if (a.id && b.id) return b.id - a.id;
        return new Date(b.delivery_date ?? 0).getTime() - new Date(a.delivery_date ?? 0).getTime();
      })
      .slice(0, 6);
  }, [jobsData]);

  return (
    <div className="mx-auto flex w-full max-w-[1320px] flex-col gap-6 lg:gap-7">
      <PageHeader
        title="Dashboard"
        description="Operations overview"
        actions={
          <nav aria-label="Common tasks" className="flex flex-wrap gap-2">
            <Button asChild variant="outline"><Link to="/dashboard/roster">View roster</Link></Button>
            <Button asChild variant="outline"><Link to="/dashboard/attendance">Mark attendance</Link></Button>
            <Button asChild><Link to="/dashboard/jobs">Manage jobs<ArrowRight className="size-4" /></Link></Button>
          </nav>
        }
      />

      {failedQueries.length > 0 && (
        <Card className="border-destructive/30 bg-destructive/5 py-0 shadow-none sm:py-0">
          <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <p role="alert" className="text-sm">
              <span className="font-semibold">Could not update: {failedQueries.map(({ label }) => label).join(', ')}.</span>{' '}
              Available data is still shown and may be out of date.
            </p>
            <Button variant="outline" size="sm" disabled={failedQueries.some(({ query }) => query.isFetching)} onClick={() => { failedQueries.forEach(({ query }) => void query.refetch()); }}>Try again</Button>
          </CardContent>
        </Card>
      )}

      <section aria-label="Key figures" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          title="Jobs in overview"
          value={jobsMissing ? 'Unavailable' : stats.totalJobs}
          description="Up to 100 recent jobs"
          icon={<Briefcase />}
          loading={jobsLoading}
        />
        <StatCard
          title="In progress"
          value={jobsMissing ? 'Unavailable' : stats.activeJobs}
          description="Work happening on site"
          icon={<Activity />}
          loading={jobsLoading}
        />
        <StatCard
          title="Completed"
          value={jobsMissing ? 'Unavailable' : stats.completedJobs}
          description={stats.totalJobs ? `${Math.round((stats.completedJobs / stats.totalJobs) * 100)}% of jobs in overview` : 'No jobs loaded'}
          icon={<CheckCircle2 />}
          loading={jobsLoading}
        />
        <StatCard
          title="IP personnel"
          value={ipsMissing ? 'Unavailable' : stats.totalIPs}
          description={ipsMissing ? 'Try again to load personnel' : `${stats.availableIPs} available`}
          icon={<Users />}
          loading={ipsLoading}
        />
      </section>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card className="shadow-none">
          <CardContent className="space-y-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold tracking-tight">Jobs by status</h2>
                <p className="text-sm text-muted-foreground">{isSuperadmin && jobStages.length > 0 ? 'Status across all jobs' : 'Status of up to 100 recently loaded jobs'}</p>
              </div>
              <Link to="/dashboard/jobs" className="text-sm font-medium text-primary hover:text-primary-hover">Open jobs</Link>
            </div>
            {jobsLoading || (isSuperadmin && stagesLoading) ? (
              <div className="space-y-4">{JOB_STATUS_ORDER.map((status) => <Skeleton key={status} className="h-4 w-full" />)}</div>
            ) : jobsMissing && jobStages.length === 0 ? (
              <p className="py-8 text-sm text-muted-foreground">Job data is unavailable. Use Try again above to reload it.</p>
            ) : statusBars.length === 0 ? (
              <div className="rounded-lg border border-dashed py-12 text-center text-sm text-muted-foreground">
                No jobs yet. This fills in once jobs are created.
              </div>
            ) : (
              <ul className="space-y-3.5">
                {statusBars.map((row) => (
                  <li key={row.status} className="grid grid-cols-[8.5rem_minmax(0,1fr)_3rem] items-center gap-3.5 text-sm">
                    <span>{row.label}</span>
                    <span className="h-2.5 overflow-hidden rounded-full bg-muted">
                      <span className={`block h-full rounded-full ${TONE_BAR[row.tone]}`} style={{ width: row.width }} />
                    </span>
                    <span className="text-right font-mono font-medium tabular-nums">{row.count}</span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card className="shadow-none">
          <CardContent className="space-y-3">
            <div>
              <h2 className="text-lg font-semibold tracking-tight">Needs attention</h2>
              <p className="text-sm text-muted-foreground">Items waiting on an admin</p>
            </div>
            {ipsLoading || jobsLoading ? (
              <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
            ) : (
              <ul className="divide-y">
                <AttentionItem count={ipsMissing ? null : stats.pendingIPs} label="Personnel awaiting ID verification" to="/dashboard/workers" action="Review" />
                <AttentionItem count={jobsMissing && jobStages.length === 0 ? null : statusCounts.pending_approval || 0} label="Jobs pending approval" to="/dashboard/jobs" action="Approve" />
                <AttentionItem count={jobsMissing && jobStages.length === 0 ? null : statusCounts.paused || 0} label="Jobs paused on site" to="/dashboard/jobs" action="View" />
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {isSuperadmin && (
        <section className="space-y-4" aria-labelledby="payout-analytics-title">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 id="payout-analytics-title" className="text-xl font-semibold tracking-tight">Payout analytics</h2>
              <p className="text-sm text-muted-foreground">
                {payout?.start_date && payout?.end_date ? `${payout.start_date} to ${payout.end_date} · ` : ''}Visible to superadmins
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
            <p className="text-sm text-muted-foreground">Payout figures are unavailable. Use Try again above to reload them.</p>
          ) : (
            <div className="grid gap-4 sm:grid-cols-3">
              <StatCard title="Jobs in period" value={payout?.total_jobs ?? 0} icon={<Briefcase />} loading={payoutLoading} />
              <StatCard title="Total payout" value={formatCurrency(payout?.total_payout)} icon={<IndianRupee />} loading={payoutLoading} />
              <StatCard title="Additional expense" value={formatCurrency(payout?.total_additional_expense)} icon={<Activity />} loading={payoutLoading} />
            </div>
          )}

          <Card className={TABLE_CARD}>
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b px-5 py-4">
              <h3 className="font-semibold">IP performance</h3>
              <p className="text-xs text-muted-foreground">All-time jobs and payouts</p>
            </div>
            {performanceLoading ? (
              <div className="space-y-3 p-5">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-6 w-full" />)}</div>
            ) : performanceQuery.isError && !performanceQuery.data ? (
              <p className="p-5 text-sm text-muted-foreground">Personnel performance is unavailable. Use Try again above to reload it.</p>
            ) : ipPerformance.length === 0 ? (
              <p className="p-8 text-center text-sm text-muted-foreground">No IP performance data yet.</p>
            ) : (
              <Table>
                <TableHeader className="bg-muted/60">
                  <TableRow>
                    <TableHead className="px-5">Personnel</TableHead>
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
        </section>
      )}

      <Card className={TABLE_CARD}>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-4">
          <div>
            <h2 className="font-semibold">Recent jobs</h2>
            <p className="text-xs text-muted-foreground">Latest 6 by job number</p>
          </div>
          <Link to="/dashboard/jobs" className="text-sm font-medium text-primary hover:text-primary-hover">View all jobs</Link>
        </div>
        {jobsLoading ? (
          <div className="space-y-3 p-5">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-6 w-full" />)}</div>
        ) : jobsMissing ? (
          <p className="p-5 text-sm text-muted-foreground">Recent jobs are unavailable. Use Try again above to reload them.</p>
        ) : recentJobs.length === 0 ? (
          <p className="p-8 text-center text-sm text-muted-foreground">No jobs yet.</p>
        ) : (
          <Table>
            <TableHeader className="bg-muted/60">
              <TableRow>
                <TableHead className="px-5">Job</TableHead>
                <TableHead>Customer</TableHead>
                <TableHead>City</TableHead>
                <TableHead>Assigned to</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="px-5 text-right">Delivery</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {recentJobs.map((job) => {
                const status = jobStatusMeta(job.status);
                return (
                  <TableRow key={job.id}>
                    <TableCell className="px-5 font-mono text-muted-foreground tabular-nums">
                      <Link to={`/dashboard/jobs/${job.id}`} className="hover:text-foreground hover:underline">#{job.id}</Link>
                    </TableCell>
                    <TableCell className="font-medium">{job.name || job.customer_name || 'Untitled job'}</TableCell>
                    <TableCell>{job.city || '—'}</TableCell>
                    <TableCell>{job.assigned_ip_name || (job.supervisor_rostered ? 'Supervisor visit' : 'Unassigned')}</TableCell>
                    <TableCell><StatusBadge status={status.tone}>{status.label}</StatusBadge></TableCell>
                    <TableCell className="px-5 text-right font-mono tabular-nums">{formatShortDate(job.delivery_date)}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>
    </div>
  );
};

const AttentionItem: React.FC<{ count: number | null; label: string; to: string; action: string }> = ({ count, label, to, action }) => (
  <li className="flex items-center gap-3 py-3">
    <span className={`min-w-9 font-mono text-xl font-semibold tabular-nums ${count ? 'text-warning' : 'text-muted-foreground'}`}>
      {count ?? '—'}
    </span>
    <p className="flex-1 text-sm">{count === null ? `${label} (unavailable)` : label}</p>
    <Button asChild variant="outline" size="sm"><Link to={to}>{action}</Link></Button>
  </li>
);

export default Dashboard;
