import React, { useEffect, useMemo, useState } from 'react';
import { formatDate } from '@/lib/jobStatus';
import { useQuery, useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Package, Plus, Search, AlertTriangle, CheckCircle2,
  Clock, ChevronDown, ChevronUp, RefreshCw
} from 'lucide-react';
import { toast } from 'sonner';
import { grnAPI, type GRN, type GRNState } from '@/api/services';
import CreateGRNModal from '@/components/CreateGRNModal';
import { PageHeader } from '@/components/PageHeader';
import { StatCard } from '@/components/StatCard';
import { StatusBadge as BaseStatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { getApiErrorMessage, sanitizeErrorText } from '@/lib/apiError';

// ─── Status badge ─────────────────────────────────────────────────────────────

const getErrorDetail = getApiErrorMessage;

const StatusBadge = ({ status, hasMissing }: { status: string; hasMissing: boolean }) => {
  if (status === 'submitted' && hasMissing) {
    return (
      <BaseStatusBadge status="danger" className="gap-1">
        <AlertTriangle className="h-3 w-3" /> Packages missing
      </BaseStatusBadge>
    );
  }
  if (status === 'submitted') {
    return (
      <BaseStatusBadge status="success" className="gap-1">
        <CheckCircle2 className="h-3 w-3" /> All received
      </BaseStatusBadge>
    );
  }
  return (
    <BaseStatusBadge status="warning" className="gap-1">
      <Clock className="h-3 w-3" /> Not checked yet
    </BaseStatusBadge>
  );
};

// ─── GRN row ──────────────────────────────────────────────────────────────────

const GRNRow = ({ grn }: { grn: GRN }) => {
  const [expanded, setExpanded] = useState(false);
  const [confirmMissing, setConfirmMissing] = useState(0);
  const [received, setReceived] = useState<Record<number, boolean>>({});
  const queryClient = useQueryClient();
  const assigneeName = getAssignee(grn).name;
  const retrySync = useMutation({
    mutationFn: () => grnAPI.retrySync(grn.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['site-grn'] });
      toast.success('Sent to the office system');
    },
    onError: (error) => toast.error(getErrorDetail(error, 'Still not sent. Try again in a few minutes.')),
  });
  const submit = useMutation({
    mutationFn: () => grnAPI.submit(
      grn.id,
      grn.packages.map(pkg => ({
        package_id: pkg.id,
        is_received: received[pkg.id] ?? pkg.is_received,
      })),
    ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['site-grn'] });
      toast.success('Delivery saved');
    },
    onError: (error) => toast.error(getErrorDetail(error, 'The delivery was not saved. Your ticks are still here, so press Save again.')),
  });

  const handleSubmit = () => {
    const missingCount = grn.packages.filter(pkg => !(received[pkg.id] ?? pkg.is_received)).length;
    if (missingCount) {
      setConfirmMissing(missingCount);
      return;
    }
    submit.mutate();
  };

  return (
    <div className={`border rounded-lg overflow-hidden ${grn.has_missing ? 'border-destructive/30' : 'border-border'}`}>
      <div
        className="flex items-center gap-3 p-4 cursor-pointer hover:bg-muted/40 transition-colors"
        onClick={() => setExpanded(e => !e)}
      >
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-mono font-semibold text-sm tabular-nums">{grn.source_document}</span>
            {grn.odoo_picking_name && grn.odoo_picking_name !== grn.source_document && (
              <span className="font-mono text-xs text-muted-foreground tabular-nums">{grn.odoo_picking_name}</span>
            )}
            <StatusBadge status={grn.status} hasMissing={grn.has_missing} />
            {grn.odoo_sync_error && (
              <BaseStatusBadge status="danger" className="gap-1">
                <RefreshCw className="h-3 w-3" /> Not sent
              </BaseStatusBadge>
            )}
          </div>
          <p className="text-xs text-muted-foreground mt-0.5">
            Receiver: <span className="font-medium">{assigneeName}</span>
            {' · '}
            {grn.packages.length} package{grn.packages.length !== 1 ? 's' : ''}
            {' · '}
            {formatDate(grn.created_at)}
          </p>
        </div>
        {expanded ? <ChevronUp className="h-4 w-4 text-muted-foreground" /> : <ChevronDown className="h-4 w-4 text-muted-foreground" />}
      </div>

      {expanded && (
        <div className="border-t bg-muted/20 p-4">
          <p className="text-sm font-medium mb-2">{grn.status === 'pending' ? 'Tick each package that arrived' : 'Packages on this delivery'}</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {grn.packages.map(pkg => {
              const isReceived = received[pkg.id] ?? pkg.is_received;
              return (
                <label key={pkg.id} className={`flex items-center gap-2 rounded-md px-3 py-2 text-sm ${isReceived ? 'bg-success/10 text-success' : 'bg-destructive/10 text-destructive'}`}>
                  {grn.status === 'pending' ? (
                    <Checkbox
                      checked={isReceived}
                      onCheckedChange={checked => setReceived(current => ({ ...current, [pkg.id]: checked === true }))}
                      aria-label={`${pkg.package_name} arrived`}
                    />
                  ) : isReceived ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                  )}
                  <span>{pkg.package_name}</span>
                </label>
              );
            })}
          </div>
          {grn.status === 'pending' && (
            <Button
              type="button"
              className="mt-3"
              disabled={submit.isPending}
              onClick={handleSubmit}
            >
              {submit.isPending ? 'Saving...' : 'Save delivery'}
            </Button>
          )}
          {grn.submitted_at && (
            <p className="text-xs text-muted-foreground mt-3">
              Saved on: {new Date(grn.submitted_at).toLocaleString()}
            </p>
          )}
          {grn.odoo_sync_error && (
            <div className="mt-3 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
              <p className="font-semibold">This delivery did not reach the office system</p>
              <p className="mt-1 break-words">{sanitizeErrorText(grn.odoo_sync_error)}</p>
              <p className="mt-1 font-mono tabular-nums">Record ID: GRN #{grn.id}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-2 gap-2"
                disabled={retrySync.isPending}
                onClick={(event) => {
                  event.stopPropagation();
                  retrySync.mutate();
                }}
              >
                <RefreshCw className={`h-3 w-3 ${retrySync.isPending ? 'animate-spin' : ''}`} />
                Send again
              </Button>
            </div>
          )}
        </div>
      )}
      <AlertDialog open={confirmMissing > 0} onOpenChange={(open) => !open && setConfirmMissing(0)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmMissing} package{confirmMissing === 1 ? '' : 's'} not ticked</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmMissing === 1 ? 'It will be reported as missing.' : 'They will be reported as missing.'} You cannot change this after saving.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Go back and check</AlertDialogCancel>
            <AlertDialogAction onClick={() => { setConfirmMissing(0); submit.mutate(); }}>Save as missing</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

type GRNGroup = {
  key: string;
  title: string;
  grns: GRN[];
};

const getAssignee = (grn: GRN) => grn.ip_user ? {
  name: `${grn.ip_user.first_name ?? ''} ${grn.ip_user.last_name ?? ''}`.trim() || grn.ip_user.phone_number,
} : {
  name: grn.created_by?.name || grn.created_by?.email || `Supervisor #${grn.created_by_admin_id}`,
};

// List order is newest first, so each job's group appears where its newest delivery is.
const groupGRNsByJob = (grns: GRN[]) => {
  const groups = new Map<string, GRNGroup>();
  for (const grn of grns) {
    const key = grn.job_id ? `job:${grn.job_id}` : 'none';
    const group = groups.get(key) ?? {
      key,
      title: grn.job_id ? `${grn.job?.name || 'Job'} · #${grn.job_id}` : 'Not linked to a job',
      grns: [],
    };
    group.grns.push(grn);
    groups.set(key, group);
  }
  return [...groups.values()];
};

const GRNJobGroup = ({ group }: { group: GRNGroup }) => {
  const pendingCount = group.grns.filter(g => g.status === 'pending').length;
  const missingCount = group.grns.filter(g => g.has_missing).length;
  const unsentCount = group.grns.filter(g => g.odoo_sync_error).length;

  return (
    <div className="rounded-lg border border-border overflow-hidden">
      <div className="flex items-center justify-between gap-3 flex-wrap bg-muted/30 px-4 py-3">
        <p className="font-semibold text-sm truncate">{group.title}</p>
        <div className="flex items-center gap-2 flex-wrap">
          <Badge variant="outline">{group.grns.length} deliver{group.grns.length !== 1 ? 'ies' : 'y'}</Badge>
          {pendingCount > 0 && <Badge variant="secondary">{pendingCount} not checked yet</Badge>}
          {missingCount > 0 && <Badge variant="destructive">{missingCount} with missing packages</Badge>}
          {unsentCount > 0 && <Badge variant="destructive">{unsentCount} not sent</Badge>}
        </div>
      </div>
      <div className="space-y-3 p-3 bg-background">
        {group.grns.map(g => <GRNRow key={g.id} grn={g} />)}
      </div>
    </div>
  );
};

const PAGE_SIZE = 50;

// ─── Main page ────────────────────────────────────────────────────────────────

const SiteGRN: React.FC = () => {
  const [createOpen, setCreateOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [state, setState] = useState<GRNState | undefined>();

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const summary = useQuery({
    queryKey: ['site-grn', 'summary'],
    queryFn: () => grnAPI.summary(),
    refetchInterval: 30000,
  });
  const list = useInfiniteQuery({
    queryKey: ['site-grn', 'list', state ?? 'all', query],
    queryFn: ({ pageParam }) => grnAPI.list(PAGE_SIZE, pageParam, undefined, state, query),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => (last.length === PAGE_SIZE ? pages.length * PAGE_SIZE : undefined),
    refetchInterval: 30000,
  });
  const { isLoading, isError, refetch } = list;
  const grns = useMemo(() => list.data?.pages.flat() ?? [], [list.data]);
  const grouped = useMemo(() => groupGRNsByJob(grns), [grns]);
  const counts = summary.data;

  const tiles: { label: string; key: GRNState | undefined; value: number | undefined }[] = [
    { label: 'All deliveries', key: undefined, value: counts?.total },
    { label: 'Not checked yet', key: 'pending', value: counts?.pending },
    { label: 'Checked', key: 'checked', value: counts?.checked },
    { label: 'With missing packages', key: 'missing', value: counts?.missing },
    { label: 'Not sent to the office system', key: 'not_sent', value: counts?.not_sent },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Materials received"
        description="Check that each delivery arrived complete."
        actions={
          <Button onClick={() => setCreateOpen(true)} className="gap-2">
            <Plus className="size-4" /> Add a delivery
          </Button>
        }
      />

      {/* Stats: each tile filters the list below */}
      {summary.isError && (
        <div role="alert" className="flex flex-col gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive sm:flex-row sm:items-center sm:justify-between">
          <span>The totals could not be loaded. The list below is still shown.</span>
          <Button variant="outline" size="sm" onClick={() => void summary.refetch()}>Try again</Button>
        </div>
      )}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {tiles.map(t => (
          <button
            key={t.label}
            type="button"
            aria-pressed={state === t.key}
            onClick={() => setState(state === t.key ? undefined : t.key)}
            className={`rounded-xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${state === t.key ? 'ring-2 ring-primary' : ''}`}
          >
            <StatCard title={t.label} value={t.value ?? '-'} loading={summary.isLoading} />
          </button>
        ))}
      </div>

      {/* Search */}
      <div className="relative max-w-sm">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input
          placeholder="Search by delivery number, job or person"
          aria-label="Search deliveries"
          value={search}
          onChange={e => setSearch(e.target.value)}
          className="pl-9"
        />
      </div>

      {/* List */}
      {isError && (
        <div role="alert" className="flex flex-col gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive sm:flex-row sm:items-center sm:justify-between">
          <span>{grns.length ? 'The list could not be updated. You are seeing the last list that loaded.' : 'Deliveries could not be loaded. Check your connection, then try again.'}</span>
          <Button variant="outline" size="sm" onClick={() => void refetch()}>Try again</Button>
        </div>
      )}
      {isLoading ? (
        <div className="flex justify-center py-12 text-muted-foreground">Loading deliveries...</div>
      ) : grns.length === 0 ? (
        <div className="flex flex-col items-center py-16 text-muted-foreground gap-2">
          <Package className="h-12 w-12 opacity-30" />
          <p>{search || state ? 'No deliveries match. Check the spelling, or clear the search and the tile you chose.' : 'No deliveries yet. Press "Add a delivery" to start.'}</p>
        </div>
      ) : (
        <div className="space-y-3">
          {grouped.map(group => <GRNJobGroup key={group.key} group={group} />)}
          {list.hasNextPage && (
            <div className="flex justify-center">
              <Button variant="outline" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
                {list.isFetchingNextPage ? 'Loading...' : 'Load more'}
              </Button>
            </div>
          )}
        </div>
      )}

      <CreateGRNModal open={createOpen} onClose={() => setCreateOpen(false)} />
    </div>
  );
};

export default SiteGRN;
