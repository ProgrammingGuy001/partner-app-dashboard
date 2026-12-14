import React, { lazy, Suspense, useEffect, useState, useMemo } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { SheetSyncCard } from '@/components/SheetSyncCard';
import { authAPI, type Job, type IPUser } from '@/api/services';
import {
  useDeleteJob,
  useJobs,
  useOwnJobsByStatus,
  usePendingApprovalJobs,
  useRejectJobCreation,
} from '@/hooks/useJobs';
import { useIPUsers } from '@/hooks/useIPUsers';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Plus, Search, RefreshCw, History, User, MoreVertical, Pencil, XCircle, FileSpreadsheet } from 'lucide-react';
// Modals load on first open, so the jobs list does not ship the form (and its map) up front.
const JobFormModal = lazy(() => import('@/components/JobFormModal'));
const ApproveJobDialog = lazy(() => import('@/components/ApproveJobDialog'));
const CloseJobDialog = lazy(() => import('@/components/CloseJobDialog'));
import { StatusBadge } from '@/components/StatusBadge';
import { PageHeader } from '@/components/PageHeader';
import { formatDate, installerLabel, jobStatusLabel, jobTypeLabel } from '@/lib/jobStatus';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

const STATUS_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'created', label: 'Not started' },
  { value: 'in_progress', label: 'Working' },
  { value: 'paused', label: 'Paused' },
  { value: 'completed', label: 'Done' },
];

// The API serialises Decimal rates as strings ("150.00"), so coerce before formatting.
const formatRate = (rate?: number | string | null) =>
  rate == null || rate === '' ? '—' : `₹${Number(rate).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

const JOBS_PAGE_SIZE = 25;

const JobsEmptyState: React.FC<{
  isFiltered: boolean;
  page: number;
  onCreate: () => void;
}> = ({ isFiltered, page, onCreate }) => (
  <div className="flex flex-col items-center justify-center p-12 text-center">
    <div className="mb-4 rounded-full bg-muted p-4">
      <Search className="size-8 text-muted-foreground" />
    </div>
    <h3 className="text-lg font-semibold">{isFiltered ? 'No jobs match' : 'No jobs yet'}</h3>
    <p className="mb-4 max-w-sm text-sm text-muted-foreground">
      {page > 1
        ? "There are no more jobs. Press Previous to go back."
        : isFiltered
          ? "Try a different word, or choose All to see every job."
          : "Create the first job to get started."}
    </p>
    {!isFiltered && page === 1 && (
      <Button onClick={onCreate}>
        <Plus className="size-4" /> New job
      </Button>
    )}
  </div>
);

// ponytail: prev/next only — GET /jobs returns a bare array with no total, so
// there is no page count to render. Add numbered pages when the endpoint returns one.
const JobsPagination: React.FC<{
  page: number;
  count: number;
  isFetching: boolean;
  onPageChange: (page: number) => void;
}> = ({ page, count, isFetching, onPageChange }) => {
  const hasPrev = page > 1;
  const hasNext = count === JOBS_PAGE_SIZE;
  if (!hasPrev && !hasNext) return null;

  const start = count === 0 ? 0 : (page - 1) * JOBS_PAGE_SIZE + 1;
  const end = (page - 1) * JOBS_PAGE_SIZE + count;

  return (
    <nav
      aria-label="Jobs pagination"
      className="mt-4 flex flex-col items-center justify-between gap-3 sm:flex-row"
    >
      <p className="text-xs text-muted-foreground" aria-live="polite">
        {count === 0 ? `Page ${page} — no jobs here` : `Showing ${start}–${end} · page ${page}`}
      </p>
      <div className="flex w-full gap-2 sm:w-auto">
        <Button
          size="sm"
          variant="outline"
          className="flex-1 sm:flex-none"
          disabled={!hasPrev || isFetching}
          onClick={() => onPageChange(page - 1)}
        >
          <ChevronLeft className="mr-1 h-4 w-4" /> Previous
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="flex-1 sm:flex-none"
          disabled={!hasNext || isFetching}
          onClick={() => onPageChange(page + 1)}
        >
          Next <ChevronRight className="ml-1 h-4 w-4" />
        </Button>
      </div>
    </nav>
  );
};

const Jobs: React.FC = () => {
  const [searchParams] = useSearchParams();
  const [searchInput, setSearchInput] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [showCreateModal, setShowCreateModal] = useState(searchParams.get('new') === '1');
  const [editingJob, setEditingJob] = useState<Job | null>(null);
  const [closingJob, setClosingJob] = useState<Job | null>(null);
  const [approvingJob, setApprovingJob] = useState<Job | null>(null);
  // One confirmation for everything that cannot be undone.
  const [confirm, setConfirm] = useState<{ title: string; text: string; action: string; safe?: boolean; needsReason?: boolean; run: (reason: string) => Promise<unknown> | void } | null>(null);
  const [reason, setReason] = useState('');
  const [page, setPage] = useState(1);

  // Wait for a pause in typing before asking the server.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearchTerm(searchInput.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const filters = useMemo(() => ({
    status: statusFilter === 'all' ? undefined : statusFilter,
    search: searchTerm || undefined,
    page,
    limit: JOBS_PAGE_SIZE,
  }), [statusFilter, searchTerm, page]);

  const jobsQuery = useJobs(filters);
  const { data: jobsData, isLoading: jobsLoading, isFetching: jobsFetching, refetch: refetchJobs } = jobsQuery;
  const { data: currentUser } = useQuery({
    queryKey: ['auth', 'user'],
    queryFn: () => authAPI.getCurrentUser(),
    staleTime: 1000 * 60 * 5,
  });
  const isSuperadmin = Boolean(currentUser?.is_superadmin || currentUser?.is_dev || currentUser?.is_city_ops);
  const canSyncSheet = Boolean(currentUser?.is_superadmin || currentUser?.is_dev);
  // A supervisor's own jobs that a manager has not approved yet, or has rejected.
  const isSupervisor = Boolean(currentUser) && !isSuperadmin;
  const waitingOwnQuery = useOwnJobsByStatus('pending_approval', isSupervisor);
  const rejectedOwnQuery = useOwnJobsByStatus('creation_rejected', isSupervisor);
  const pendingJobsQuery = usePendingApprovalJobs(isSuperadmin);
  const { data: pendingJobs = [], isLoading: pendingLoading, refetch: refetchPendingJobs } = pendingJobsQuery;
  const approvalsFailed = [
    { label: 'Jobs waiting for approval', query: pendingJobsQuery, show: isSuperadmin },
    { label: 'Your jobs waiting for approval', query: waitingOwnQuery, show: isSupervisor },
    { label: 'Your rejected jobs', query: rejectedOwnQuery, show: isSupervisor },
  ].filter(({ query, show }) => show && query.isError);

  const deleteJobMutation = useDeleteJob();
  const rejectJobMutation = useRejectJobCreation();

  const { data: workersData, isLoading: workersLoading } = useIPUsers();

  const jobs = jobsData || [];
  const workers = workersData || [];

  const getWorkerName = (ipId?: number | null) => {
    if (!ipId) return null;
    const worker = workers.find(w => w.id === ipId);
    return worker ? `${worker.first_name} ${worker.last_name}` : 'Unknown';
  };

  const askDelete = (job: Job) => setConfirm({
    title: `Delete "${job.name || 'this job'}"?`,
    text: 'The job and its checklists and reports will be removed for good. This cannot be undone.',
    action: 'Delete job',
    // The hook shows the one success or error message.
    run: () => deleteJobMutation.mutate(job.id!),
  });

  const askRejectJob = (job: Job) => setConfirm({
    title: `Reject "${job.name || 'this job'}"?`,
    text: 'The job will not go ahead and the person who created it will see it as rejected.',
    action: 'Reject',
    needsReason: true,
    run: (why) => rejectJobMutation.mutate({ id: job.id!, reason: why.trim() }),
  });

  // Deep links like /dashboard/jobs#job-approvals: scroll once the sections exist.
  const { hash } = useLocation();
  const approvalsReady = !pendingLoading;
  useEffect(() => {
    if (hash !== '#job-approvals' || !approvalsReady) return;
    const section = document.getElementById('job-approvals');
    if (!section) return;
    const panel = section.querySelector('details');
    if (panel) panel.open = true;
    section.scrollIntoView({ block: 'start' });
    section.focus({ preventScroll: true });
  }, [hash, approvalsReady]);

  const queryClient = useQueryClient();
  const handleSuccess = () => {
    refetchJobs();
    if (isSuperadmin) {
      refetchPendingJobs();
    }
    void queryClient.invalidateQueries({ queryKey: ['jobs', 'own'] });
    setShowCreateModal(false);
    setEditingJob(null);
  };

  const isLoading = jobsLoading || workersLoading;
  const isFiltered = Boolean(searchTerm) || statusFilter !== 'all';
  const listError = jobsQuery.isError && !jobsData;
  const emptyState = (
    <JobsEmptyState isFiltered={isFiltered} page={page} onCreate={() => setShowCreateModal(true)} />
  );
  const errorState = (
    <div role="alert" className="flex flex-col items-center gap-3 p-12 text-center">
      <p className="font-semibold">Jobs could not be loaded.</p>
      <p className="text-sm text-muted-foreground">Check your internet connection, then try again.</p>
      <Button variant="outline" onClick={() => refetchJobs()}>Try again</Button>
    </div>
  );

  return (
    <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-6 lg:gap-7">
      <PageHeader
        title="Jobs"
        description="Find a job, or create a new one"
        actions={
          <>
            <Button
              variant="outline"
              size="icon"
              onClick={() => refetchJobs()}
              disabled={isLoading}
              aria-label="Refresh jobs"
            >
              <RefreshCw className={`size-4 ${isLoading ? 'animate-spin' : ''}`} />
            </Button>
            <Button onClick={() => setShowCreateModal(true)}>
              <Plus className="size-4" /> New job
            </Button>
          </>
        }
      />

      {approvalsFailed.length > 0 && (
        <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm">
          <span className="font-semibold">Could not load: {approvalsFailed.map(({ label }) => label).join(', ')}.</span>{' '}
          The jobs list below still works.{' '}
          <button type="button" className="font-medium underline" onClick={() => approvalsFailed.forEach(({ query }) => void query.refetch())}>Try again</button>
        </p>
      )}

      <div id="job-approvals" tabIndex={-1} aria-label="Approvals" className="flex scroll-mt-4 flex-col gap-6 outline-none">
        {isSupervisor && (
          <OwnJobsSection
            waiting={waitingOwnQuery.data ?? []}
            rejected={rejectedOwnQuery.data ?? []}
            loading={waitingOwnQuery.isLoading || rejectedOwnQuery.isLoading}
            onEdit={(job) => setEditingJob(job)}
          />
        )}
        {isSuperadmin && (pendingLoading || pendingJobs.length > 0) && (
          <PendingApprovalSection
            jobs={pendingJobs}
            workers={workers}
            isLoading={pendingLoading || workersLoading}
            getWorkerName={getWorkerName}
            onEdit={(job) => setEditingJob(job)}
            onApprove={(id) => setApprovingJob(pendingJobs.find((job) => job.id === id) ?? null)}
            onReject={askRejectJob}
            isMutating={rejectJobMutation.isPending}
          />
        )}

      </div>

      <Card>
        <CardHeader>
          <CardTitle>All jobs</CardTitle>
          <CardDescription>Open a job to start it, check its checklists and read its daily reports.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="mb-5 flex flex-col gap-3 lg:mb-6">
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
              <Input
                type="search"
                placeholder="Search by customer name, job number or city"
                className="pl-8"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                aria-label="Search jobs"
              />
            </div>
            <div role="group" aria-label="Show jobs that are" className="flex flex-wrap gap-2">
              {STATUS_FILTERS.map((filter) => (
                <Button
                  key={filter.value}
                  size="sm"
                  variant={statusFilter === filter.value ? 'default' : 'outline'}
                  aria-pressed={statusFilter === filter.value}
                  className="rounded-full"
                  onClick={() => { setStatusFilter(filter.value); setPage(1); }}
                >
                  {filter.label}
                </Button>
              ))}
            </div>
          </div>

          <div className="rounded-md border md:hidden">
            {isLoading ? (
              <TableSkeleton />
            ) : listError ? errorState : jobs.length === 0 ? emptyState : (
              <div className="divide-y">
                {jobs.map((job) => (
                  <JobMobileCard
                    key={job.id}
                    job={job}
                    onEdit={() => setEditingJob(job)}
                    onClose={() => setClosingJob(job)}
                    onDelete={() => askDelete(job)}
                  />
                ))}
              </div>
            )}
          </div>

          <div className="hidden rounded-md border md:block md:overflow-x-auto">
            {isLoading ? (
              <TableSkeleton />
            ) : listError ? errorState : jobs.length === 0 ? emptyState : (
              <Table>
                <TableHeader className="bg-muted/60">
                  <TableRow>
                    <TableHead>Job</TableHead>
                    <TableHead>City</TableHead>
                    <TableHead>Start date</TableHead>
                    <TableHead>Installer</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="w-[150px] text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {jobs.map((job) => (
                    <JobRow
                      key={job.id}
                      job={job}
                      onEdit={() => setEditingJob(job)}
                      onClose={() => setClosingJob(job)}
                      onDelete={() => askDelete(job)}
                    />
                  ))}
                </TableBody>
              </Table>
            )}
          </div>

          {!isLoading && !listError && (
            <JobsPagination
              page={page}
              count={jobs.length}
              isFetching={jobsFetching}
              onPageChange={setPage}
            />
          )}
        </CardContent>
      </Card>

      {canSyncSheet && (
        <details className="group rounded-xl border bg-card">
          <summary className="flex min-h-12 cursor-pointer items-center justify-between px-5 text-sm font-medium">
            More
            <ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180" />
          </summary>
          <div className="px-5 pb-5">
            <SheetSyncCard refreshKeys={['jobs']} />
          </div>
        </details>
      )}

      <AlertDialog open={confirm !== null} onOpenChange={(open) => { if (!open) { setConfirm(null); setReason(''); } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.title}</AlertDialogTitle>
            <AlertDialogDescription>{confirm?.text}</AlertDialogDescription>
          </AlertDialogHeader>
          {confirm?.needsReason && (
            <div className="space-y-1.5">
              <Label htmlFor="reject-reason">Why?</Label>
              <Textarea id="reject-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} placeholder="Tell the creator why this job was rejected" />
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              disabled={Boolean(confirm?.needsReason) && !reason.trim()}
              onClick={() => { void confirm?.run(reason); setConfirm(null); setReason(''); }}
              className={confirm?.safe ? undefined : "bg-destructive text-destructive-foreground hover:bg-destructive/90"}
            >
              {confirm?.action}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Suspense fallback={null}>
      {approvingJob && <ApproveJobDialog job={approvingJob} onClose={() => setApprovingJob(null)} />}
      {showCreateModal && (
        <JobFormModal
          onClose={() => setShowCreateModal(false)}
          onSuccess={handleSuccess}
          isSuperadmin={isSuperadmin}
        />
      )}

      {editingJob && (
        <JobFormModal
          job={editingJob}
          onClose={() => setEditingJob(null)}
          onSuccess={handleSuccess}
          isSuperadmin={isSuperadmin}
        />
      )}

      {closingJob && (
        <CloseJobDialog job={closingJob} onClose={() => setClosingJob(null)} onSuccess={() => { setClosingJob(null); handleSuccess(); }} />
      )}

      </Suspense>
    </div>
  );
};

// Sub-components
const MISSING = 'font-medium text-destructive';

// What a manager checks before approving: the price, the dates and who will do it. Missing ones are marked.
const PendingApprovalSection: React.FC<{
  jobs: Job[];
  workers: IPUser[];
  isLoading: boolean;
  getWorkerName: (id?: number | null) => string | null;
  onEdit: (job: Job) => void;
  onApprove: (id: number) => void;
  onReject: (job: Job) => void;
  isMutating: boolean;
}> = ({ jobs, workers, isLoading, getWorkerName, onEdit, onApprove, onReject, isMutating }) => (
  <details className="group rounded-xl border bg-card text-card-foreground" open>
    <summary className="flex cursor-pointer items-center gap-2 px-4 py-3 font-semibold sm:px-6">
      <CheckCircle2 className="size-4 shrink-0 text-info" />
      <span>New jobs waiting for your approval</span>
      {jobs.length > 0 && <span className="tabular-nums">({jobs.length})</span>}
      <ChevronDown className="ml-auto size-5 shrink-0 transition-transform group-open:rotate-180" />
    </summary>
    <CardContent className="pb-4 sm:pb-6">
      <CardDescription className="mb-3">Approve a job and its supervisor starts it on the first working day.</CardDescription>
      {isLoading ? (
        <TableSkeleton />
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {jobs.map((job) => {
            const workerName = getWorkerName(job.assigned_ip_id);
            const worker = workers.find(w => w.id === job.assigned_ip_id);
            const noRate = job.rate == null && !job.job_rate_id;
            const noInstaller = !job.assigned_ip_id && !job.assigned_ip;
            const field = (label: string, value: string | null, missing: boolean) => (
              <div>
                <p className="text-muted-foreground">{label}</p>
                <p className={`mt-0.5 ${missing ? MISSING : 'font-medium'}`}>{missing ? 'Missing' : value}</p>
              </div>
            );
            return (
              <Card key={job.id} className="gap-0 py-0 shadow-none sm:gap-0 sm:py-0"><CardContent className="p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-semibold">{job.name || 'Untitled job'}</h3>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {job.customer_name || 'No customer name'} · {job.city || 'No city'}
                    </p>
                  </div>
                  <StatusBadge status="warning" className="w-fit">
                    Waiting
                  </StatusBadge>
                </div>

                <div className="mt-4 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                  {field('Type', jobTypeLabel(job.type), false)}
                  {field('Rate', formatRate(job.rate), noRate)}
                  {field('Start', formatDate(job.start_date), !job.start_date)}
                  {field('Delivery', formatDate(job.delivery_date), !job.delivery_date)}
                </div>

                <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  {!noInstaller ? (
                    <div className="flex min-w-0 items-center gap-2">
                      <Avatar className="h-8 w-8 shrink-0">
                        <AvatarFallback className="bg-muted text-xs text-muted-foreground">
                          {(workerName ?? installerLabel(job)).split(' ').map(n => n[0]).join('') || '?'}
                        </AvatarFallback>
                      </Avatar>
                      <div className="min-w-0">
                        <p className="truncate text-xs font-medium">{workerName ?? installerLabel(job)}</p>
                        <p className="text-xs text-muted-foreground">{worker?.is_assigned ? 'Busy' : 'Free'}</p>
                      </div>
                    </div>
                  ) : (
                    <div className={`flex items-center gap-2 text-xs ${MISSING}`}>
                      <User className="h-4 w-4" />
                      Installer missing
                    </div>
                  )}

                  <div className="grid grid-cols-3 gap-2 sm:flex">
                    {/* CRM-created jobs land here with no supervisor, rate or size; this
                        is where a manager fills them in before approving. */}
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => onEdit(job)}
                      disabled={isMutating}
                    >
                      <Pencil className="mr-2 h-4 w-4" />
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => job.id && onApprove(job.id)}
                      disabled={isMutating || !job.id || noRate}
                      aria-describedby={noRate ? `no-rate-${job.id}` : undefined}
                    >
                      <CheckCircle2 className="mr-2 h-4 w-4" />
                      Approve
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      onClick={() => onReject(job)}
                      disabled={isMutating}
                    >
                      <XCircle className="mr-2 h-4 w-4" />
                      Reject
                    </Button>
                  </div>
                </div>
                {noRate && (
                  <p id={`no-rate-${job.id}`} className="mt-3 text-xs text-destructive">
                    Add a rate before approving this job.{' '}
                    <button type="button" className="font-medium underline" onClick={() => onEdit(job)}>Edit</button>
                  </p>
                )}
              </CardContent></Card>
            );
          })}
        </div>
      )}
    </CardContent>
  </details>
);

// The supervisor's own jobs that a manager has not approved, or has sent back.
const OwnJobsSection: React.FC<{
  waiting: Job[]; rejected: Job[]; loading: boolean; onEdit: (job: Job) => void;
}> = ({ waiting, rejected, loading, onEdit }) => {
  if (loading) return <TableSkeleton />;
  if (!waiting.length && !rejected.length) return null;
  return (
    <Card id="my-jobs">
      <CardHeader>
        <CardTitle>Your jobs a manager has not approved</CardTitle>
        <CardDescription>A manager has to approve a job before work can start.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {waiting.length > 0 && (
          <section aria-label="Waiting for approval" className="space-y-2">
            <h3 className="text-sm font-semibold">Waiting for approval ({waiting.length})</h3>
            <ul className="divide-y rounded-lg border">
              {waiting.map((job) => (
                <li key={job.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{job.name || job.customer_name || `Job #${job.id}`}</p>
                    <p className="text-xs text-muted-foreground">{[job.city, jobTypeLabel(job.type), formatDate(job.start_date)].filter(Boolean).join(' · ')}</p>
                  </div>
                  <StatusBadge status="warning">Waiting for approval</StatusBadge>
                </li>
              ))}
            </ul>
          </section>
        )}
        {rejected.length > 0 && (
          <section aria-label="Rejected" className="space-y-2">
            <h3 className="text-sm font-semibold">Rejected ({rejected.length})</h3>
            <ul className="divide-y rounded-lg border">
              {rejected.map((job) => (
                <li key={job.id} className="space-y-2 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="min-w-0 truncate text-sm font-medium">{job.name || job.customer_name || `Job #${job.id}`}</p>
                    <StatusBadge status="danger">Rejected</StatusBadge>
                  </div>
                  <p className="flex items-start gap-2 text-sm">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" />
                    <span>{job.rejection_reason ? `Reason: ${job.rejection_reason}` : 'The manager gave no reason.'}</span>
                  </p>
                  <Button size="sm" variant="outline" onClick={() => onEdit(job)}><Pencil className="mr-2 size-4" />Edit and send again</Button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </CardContent>
    </Card>
  );
};

const TableSkeleton: React.FC = () => (
  <div className="p-4 space-y-4">
    {Array.from({ length: 5 }).map((_, i) => (
      <div key={i} className="flex flex-col gap-2 rounded-lg border p-3 md:flex-row md:items-center md:justify-between md:border-0 md:p-0">
        <Skeleton className="h-4 w-3/4 md:w-1/4" />
        <Skeleton className="h-4 w-1/2 md:w-1/6" />
        <Skeleton className="h-4 w-2/3 md:w-1/6" />
        <Skeleton className="h-4 w-20 md:w-1/6" />
      </div>
    ))}
  </div>
);

const JobActionsMenu: React.FC<{ job: Job; onEdit: () => void; onClose: () => void; onDelete: () => void }> = ({ job, onEdit, onClose, onDelete }) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button variant="ghost" size="icon" className="size-9" onClick={(e) => e.stopPropagation()} aria-label={`More actions for ${job.name || 'this job'}`}>
        <MoreVertical className="size-4" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="w-48" onClick={(e) => e.stopPropagation()}>
      {['in_progress', 'paused'].includes(job.status) && <DropdownMenuItem onClick={onClose}><CheckCircle2 className="mr-2 size-4" />Mark as done</DropdownMenuItem>}
      {!job.assigned_ip_id && !['completed', 'creation_rejected'].includes(job.status ?? '') && (
        <DropdownMenuItem asChild><Link to={`/dashboard/jobs/${job.id}?choose=installer`}><User className="mr-2 size-4" />Choose installer</Link></DropdownMenuItem>
      )}
      <DropdownMenuItem onClick={onEdit}><Pencil className="mr-2 size-4" />Change details</DropdownMenuItem>
      <DropdownMenuItem asChild>
        <Link to={`/dashboard/document-automation?job=${job.id}`}><FileSpreadsheet className="mr-2 size-4" />Create report</Link>
      </DropdownMenuItem>
      <DropdownMenuItem asChild>
        <Link to={`/dashboard/jobs/${job.id}/history`}><History className="mr-2 size-4" />See history</Link>
      </DropdownMenuItem>
      {/* The server refuses a job that has started; those are closed with Mark as done. */}
      {['pending_approval', 'created', 'creation_rejected'].includes(job.status) && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={onDelete} className="text-destructive focus:text-destructive">Delete job</DropdownMenuItem>
        </>
      )}
    </DropdownMenuContent>
  </DropdownMenu>
);

const InstallerCell: React.FC<{ job: Job }> = ({ job }) => {
  const name = installerLabel(job);
  // "Installer scheduled" and "No installer yet" are descriptions, not people.
  const isPerson = Boolean(job.assigned_ip);
  if (!isPerson) {
    return <span className="flex items-center gap-2 text-xs text-muted-foreground"><User className="size-4" />{name}</span>;
  }
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Avatar className="size-8 shrink-0">
        <AvatarFallback className="bg-muted text-xs text-muted-foreground">{name.split(' ').map(n => n[0]).join('') || '?'}</AvatarFallback>
      </Avatar>
      <span className="truncate text-sm font-medium">{name}</span>
    </span>
  );
};

const JobStatusCell: React.FC<{ job: Job }> = ({ job }) => {
  const { label, tone } = jobStatusLabel(job);
  return <StatusBadge status={tone}>{label}</StatusBadge>;
};

const JobMobileCard: React.FC<{
  job: Job;
  onEdit: () => void;
  onClose: () => void;
  onDelete: () => void;
}> = ({ job, onEdit, onClose, onDelete }) => (
  <article className="space-y-3 p-4">
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <Link to={`/dashboard/jobs/${job.id}`} className="line-clamp-2 break-words text-sm font-semibold hover:underline">{job.name || 'Untitled job'}</Link>
        <p className="mt-1 text-xs text-muted-foreground">{job.customer_name || 'No customer name'} · {job.city || 'No city'}</p>
        <p className="text-xs text-muted-foreground">Starts {job.start_date ? formatDate(job.start_date) : 'not set'}</p>
      </div>
      <JobActionsMenu job={job} onEdit={onEdit} onClose={onClose} onDelete={onDelete} />
    </div>
    <div className="flex items-center justify-between gap-3">
      <InstallerCell job={job} />
      <JobStatusCell job={job} />
    </div>
    <Button asChild className="w-full" variant="outline">
      <Link to={`/dashboard/jobs/${job.id}`}>Open job</Link>
    </Button>
  </article>
);

const JobRow: React.FC<{
  job: Job;
  onEdit: () => void;
  onClose: () => void;
  onDelete: () => void;
}> = ({ job, onEdit, onClose, onDelete }) => {
  const navigate = useNavigate();
  const open = () => navigate(`/dashboard/jobs/${job.id}`);
  return (
    <TableRow
      className="cursor-pointer"
      tabIndex={0}
      onClick={open}
      onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(); } }}
    >
      <TableCell className="font-medium">
        {job.customer_name || job.name || 'Untitled job'}
        <span className="block font-mono text-xs font-normal text-muted-foreground tabular-nums">#{job.id}</span>
      </TableCell>
      <TableCell>{job.city || '—'}</TableCell>
      <TableCell>{formatDate(job.start_date)}</TableCell>
      <TableCell><InstallerCell job={job} /></TableCell>
      <TableCell><JobStatusCell job={job} /></TableCell>
      <TableCell className="text-right">
        <div className="flex items-center justify-end gap-1">
          <Button asChild size="sm" variant="outline" onClick={(e) => e.stopPropagation()}>
            <Link to={`/dashboard/jobs/${job.id}`}>Open</Link>
          </Button>
          <JobActionsMenu job={job} onEdit={onEdit} onClose={onClose} onDelete={onDelete} />
        </div>
      </TableCell>
    </TableRow>
  );
};

export default Jobs;
