import React, { lazy, Suspense, useEffect, useState, useMemo } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { authAPI, jobAPI, type InvoiceRequest, type Job, type IPUser } from '@/api/services';
import {
  useApproveJobCreation,
  useDeleteJob,
  useJobs,
  usePendingApprovalJobs,
  useRejectJobCreation,
} from '@/hooks/useJobs';
import { useIPUsers } from '@/hooks/useIPUsers';
import { CheckCircle2, ChevronLeft, ChevronRight, Plus, Search, RefreshCw, History, User, MoreVertical, Pencil, XCircle, FileSpreadsheet } from 'lucide-react';
// Modals load on first open, so the jobs list does not ship the form (and its map) up front.
const JobFormModal = lazy(() => import('@/components/JobFormModal'));
const JobActionsModal = lazy(() => import('@/components/JobActionsModal'));
const CloseJobDialog = lazy(() => import('@/components/CloseJobDialog'));
import { StatusBadge } from '@/components/StatusBadge';
import { PageHeader } from '@/components/PageHeader';
import { jobStatusLabel } from '@/lib/jobStatus';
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
import { toast } from "sonner";
import { getApiErrorMessage } from '@/lib/apiError';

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
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [showCreateModal, setShowCreateModal] = useState(searchParams.get('new') === '1');
  const [editingJob, setEditingJob] = useState<Job | null>(null);
  const [actionJob, setActionJob] = useState<Job | null>(null);
  const [closingJob, setClosingJob] = useState<Job | null>(null);
  const [actionModalTab, setActionModalTab] = useState<'actions' | 'checklists'>('actions');
  // One confirmation for everything that cannot be undone.
  const [confirm, setConfirm] = useState<{ title: string; text: string; action: string; safe?: boolean; needsReason?: boolean; run: (reason: string) => Promise<unknown> | void } | null>(null);
  const [reason, setReason] = useState('');
  const [page, setPage] = useState(1);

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
  const invoicesQuery = useQuery({
    queryKey: ['jobs', 'invoice-requests', 'pending'],
    queryFn: () => jobAPI.getPendingInvoiceRequests(),
    staleTime: 60 * 1000,
  });
  const { data: pendingInvoiceData, isLoading: pendingInvoicesLoading, refetch: refetchPendingInvoices } = invoicesQuery;
  const pendingJobsQuery = usePendingApprovalJobs(isSuperadmin);
  const { data: pendingJobs = [], isLoading: pendingLoading, refetch: refetchPendingJobs } = pendingJobsQuery;
  const approvalsFailed = [
    { label: 'Jobs waiting for approval', query: pendingJobsQuery },
    { label: 'Invoice requests', query: invoicesQuery },
  ].filter(({ query }) => query.isError && (query !== invoicesQuery ? isSuperadmin : true));

  const deleteJobMutation = useDeleteJob();
  const approveJobMutation = useApproveJobCreation();
  const rejectJobMutation = useRejectJobCreation();

  const { data: workersData, isLoading: workersLoading } = useIPUsers();

  const jobs = jobsData || [];
  const workers = workersData || [];

  const getWorkerName = (ipId?: number | null) => {
    if (!ipId) return null;
    const worker = workers.find(w => w.id === ipId);
    return worker ? `${worker.first_name} ${worker.last_name}` : 'Unknown';
  };

  const handleReviewInvoice = async (request: InvoiceRequest) => {
    if (!request.job_id) {
      toast.error('This invoice request is not linked to a job. Ask the person who raised it to send it again.');
      return;
    }
    try {
      const job = jobs.find((item) => item.id === request.job_id)
        || await jobAPI.getById(request.job_id);
      setActionJob(job);
      setActionModalTab('actions');
    } catch (error) {
      toast.error(getApiErrorMessage(error, 'Could not open this invoice request. Check your internet and try again.'));
    }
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
  const approvalsReady = !pendingLoading && !pendingInvoicesLoading;
  useEffect(() => {
    if (hash !== '#job-approvals' || !approvalsReady) return;
    const section = document.getElementById('job-approvals');
    if (!section) return;
    section.scrollIntoView({ block: 'start' });
    section.focus({ preventScroll: true });
  }, [hash, approvalsReady]);

  const handleSuccess = () => {
    refetchJobs();
    if (isSuperadmin) {
      refetchPendingJobs();
    }
    setShowCreateModal(false);
    setEditingJob(null);
    setActionJob(null);
    refetchPendingInvoices();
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
        {isSuperadmin && (pendingLoading || pendingJobs.length > 0) && (
          <PendingApprovalSection
            jobs={pendingJobs}
            workers={workers}
            isLoading={pendingLoading || workersLoading}
            getWorkerName={getWorkerName}
            onEdit={(job) => setEditingJob(job)}
            onApprove={(id) => setConfirm({ title: 'Approve this job?', text: 'The installer can start work on it once you approve.', action: 'Yes, approve', safe: true, run: () => approveJobMutation.mutate(id) })}
            onReject={askRejectJob}
            isMutating={approveJobMutation.isPending || rejectJobMutation.isPending}
          />
        )}

        {(pendingInvoicesLoading || (pendingInvoiceData?.requests?.length ?? 0) > 0) && (
          <PendingInvoiceSection
            requests={pendingInvoiceData?.requests || []}
            isLoading={pendingInvoicesLoading}
            onReview={handleReviewInvoice}
            isManager={isSuperadmin}
          />
        )}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>All jobs</CardTitle>
          <CardDescription>Open a job to start it, check its checklists and read visit reports.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="mb-5 flex flex-col gap-3 lg:mb-6">
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
              <Input
                type="search"
                placeholder="Search by customer name, job number or city"
                className="pl-8"
                value={searchTerm}
                onChange={(e) => { setSearchTerm(e.target.value); setPage(1); }}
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
                    getWorkerName={getWorkerName}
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
                      getWorkerName={getWorkerName}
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

      {actionJob && (
        <JobActionsModal
          job={actionJob}
          initialTab={actionModalTab}
          onClose={() => setActionJob(null)}
          onSuccess={handleSuccess}
        />
      )}
      </Suspense>
    </div>
  );
};

// Sub-components
const PendingInvoiceSection: React.FC<{
  requests: InvoiceRequest[];
  isLoading: boolean;
  onReview: (request: InvoiceRequest) => void;
  isManager: boolean;
}> = ({ requests, isLoading, onReview, isManager }) => (
  <Card className="shadow-none">
    <CardHeader>
      <CardTitle className="flex items-center gap-2"><FileSpreadsheet className="size-4 text-warning" /> Invoices to check</CardTitle>
      <CardDescription>{isManager ? 'Open each one, check the work, then approve or reject it.' : 'Only a manager can approve payouts.'}</CardDescription>
    </CardHeader>
    <CardContent>
      {isLoading ? (
        <TableSkeleton />
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {requests.map((request) => (
            <Card key={request.id} className="gap-0 py-0 shadow-none sm:gap-0 sm:py-0"><CardContent className="p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-semibold">{request.job_name || `Job #${request.job_id}`}</h3>
                  <p className="mt-1 text-xs text-muted-foreground">Requested {new Date(request.requested_at).toLocaleDateString('en-IN')}</p>
                </div>
                <StatusBadge status="warning">Waiting</StatusBadge>
              </div>
              {request.completion_percentage != null && <p className="mt-3 text-sm">Completion: {request.completion_percentage}%</p>}
              {request.notes && <p className="mt-2 whitespace-pre-wrap rounded-md bg-muted/50 p-2 text-xs text-muted-foreground">{request.notes}</p>}
              <Button className="mt-4 w-full sm:w-auto" size="sm" onClick={() => onReview(request)}>Open invoice</Button>
            </CardContent></Card>
          ))}
        </div>
      )}
    </CardContent>
  </Card>
);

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
  <Card className="shadow-none">
    <CardHeader>
      <CardTitle className="flex items-center gap-2">
        <CheckCircle2 className="size-4 text-info" />
        New jobs waiting for your approval
      </CardTitle>
      <CardDescription>
        Work cannot start on these until you approve them.
      </CardDescription>
    </CardHeader>
    <CardContent>
      {isLoading ? (
        <TableSkeleton />
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {jobs.map((job) => {
            const workerName = getWorkerName(job.assigned_ip_id);
            const worker = workers.find(w => w.id === job.assigned_ip_id);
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
                  <div>
                    <p className="text-muted-foreground">Type</p>
                    <p className="mt-0.5 font-medium capitalize">{job.type?.replaceAll('_', ' ') || '-'}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">Rate</p>
                    <p className="mt-0.5 font-mono font-medium tabular-nums">{formatRate(job.rate)}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">Start</p>
                    <p className="mt-0.5 font-medium">{job.start_date || '-'}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">Delivery</p>
                    <p className="mt-0.5 font-medium">{job.delivery_date || '-'}</p>
                  </div>
                </div>

                <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  {job.assigned_ip_id ? (
                    <div className="flex min-w-0 items-center gap-2">
                      <Avatar className="h-8 w-8 shrink-0">
                        <AvatarFallback className="bg-muted text-xs text-muted-foreground">
                          {workerName?.split(' ').map(n => n[0]).join('') || '?'}
                        </AvatarFallback>
                      </Avatar>
                      <div className="min-w-0">
                        <p className="truncate text-xs font-medium">{workerName}</p>
                        <p className="text-xs text-muted-foreground">{worker?.is_assigned ? 'Busy' : 'Free'}</p>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <User className="h-4 w-4" />
                      No installer yet
                    </div>
                  )}

                  <div className="grid grid-cols-3 gap-2 sm:flex">
                    {/* CRM-created jobs land here with no supervisor, rate or size; this
                        is where a superadmin fills them in before approving. */}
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
                      disabled={isMutating || !job.id}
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
              </CardContent></Card>
            );
          })}
        </div>
      )}
    </CardContent>
  </Card>
);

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
      {job.status === 'in_progress' && <DropdownMenuItem onClick={onClose}><CheckCircle2 className="mr-2 size-4" />Mark as done</DropdownMenuItem>}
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
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={onDelete} className="text-destructive focus:text-destructive">Delete job</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
);

const InstallerCell: React.FC<{ job: Job; getWorkerName: (id?: number | null) => string | null }> = ({ job, getWorkerName }) => {
  if (!job.assigned_ip_id) {
    return <span className="flex items-center gap-2 text-xs text-muted-foreground"><User className="size-4" />No installer yet</span>;
  }
  const name = getWorkerName(job.assigned_ip_id);
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Avatar className="size-8 shrink-0">
        <AvatarFallback className="bg-muted text-xs text-muted-foreground">{name?.split(' ').map(n => n[0]).join('') || '?'}</AvatarFallback>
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
  getWorkerName: (id?: number | null) => string | null;
  onEdit: () => void;
  onClose: () => void;
  onDelete: () => void;
}> = ({ job, getWorkerName, onEdit, onClose, onDelete }) => (
  <article className="space-y-3 p-4">
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <Link to={`/dashboard/jobs/${job.id}`} className="line-clamp-2 break-words text-sm font-semibold hover:underline">{job.name || 'Untitled job'}</Link>
        <p className="mt-1 text-xs text-muted-foreground">{job.customer_name || 'No customer name'} · {job.city || 'No city'}</p>
        <p className="text-xs text-muted-foreground">Starts {job.start_date || 'not set'}</p>
      </div>
      <JobActionsMenu job={job} onEdit={onEdit} onClose={onClose} onDelete={onDelete} />
    </div>
    <div className="flex items-center justify-between gap-3">
      <InstallerCell job={job} getWorkerName={getWorkerName} />
      <JobStatusCell job={job} />
    </div>
    <Button asChild className="w-full" variant="outline">
      <Link to={`/dashboard/jobs/${job.id}`}>Open job</Link>
    </Button>
  </article>
);

const JobRow: React.FC<{
  job: Job;
  getWorkerName: (id?: number | null) => string | null;
  onEdit: () => void;
  onClose: () => void;
  onDelete: () => void;
}> = ({ job, getWorkerName, onEdit, onClose, onDelete }) => {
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
      <TableCell>{job.start_date || '—'}</TableCell>
      <TableCell><InstallerCell job={job} getWorkerName={getWorkerName} /></TableCell>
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
