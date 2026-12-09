import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Phone, MapPin, RefreshCw, Search, Users } from 'lucide-react';
import { toast } from 'sonner';
import { adminAPI, type IPUser } from '@/api/services';
import { useIPUsers, IP_USERS_QUERY_KEY } from '@/hooks/useIPUsers';
import { getApiErrorMessage } from '@/lib/apiError';
import { PageHeader } from '@/components/PageHeader';
import { StatusBadge } from '@/components/StatusBadge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

type Filter = 'all' | 'check' | 'verified' | 'free';

const fullName = (w: IPUser) => `${w.first_name} ${w.last_name}`.trim();

// is_id_verified is the one the supervisor acts on; the others are shown for information.
const CHECKS = (w: IPUser) => [
  { label: 'ID document', ok: w.is_id_verified },
  { label: 'Account', ok: w.is_verified },
  { label: 'PAN card', ok: w.is_pan_verified },
  { label: 'Bank account', ok: w.is_bank_details_verified },
];

const Workers: React.FC = () => {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [openId, setOpenId] = useState<number | null>(null);
  const [verifyId, setVerifyId] = useState<number | null>(null);

  const { data, isLoading, isError, error, refetch, isFetching } = useIPUsers();
  const workers = data ?? [];
  const opened = workers.find((w) => w.id === openId) ?? null;
  const verifying = workers.find((w) => w.id === verifyId) ?? null;

  const verify = useMutation({
    mutationFn: (w: IPUser) => adminAPI.verifyIPUser(w.phone_number),
    onSuccess: (_, w) => {
      queryClient.invalidateQueries({ queryKey: IP_USERS_QUERY_KEY });
      toast.success(`${fullName(w)}'s identity is approved. They can now be given jobs.`);
      setVerifyId(null);
      setOpenId(null);
    },
    onError: (err) => toast.error(getApiErrorMessage(err, 'The approval did not go through. Check your connection and try again.')),
  });

  const documents = useQuery({
    queryKey: ['ip-identity-documents', verifying?.id],
    queryFn: () => adminAPI.getIdentityDocuments(verifying!.id),
    enabled: Boolean(verifying),
  });

  const counts = {
    all: workers.length,
    check: workers.filter((w) => !w.is_id_verified).length,
    verified: workers.filter((w) => w.is_id_verified).length,
    free: workers.filter((w) => !w.is_assigned).length,
  };
  const q = search.trim().toLowerCase();
  const shown = workers.filter((w) => {
    const matches = !q || fullName(w).toLowerCase().includes(q) || w.phone_number.includes(q) || w.city.toLowerCase().includes(q);
    const inFilter = filter === 'all' || (filter === 'check' && !w.is_id_verified) || (filter === 'verified' && w.is_id_verified) || (filter === 'free' && !w.is_assigned);
    return matches && inFilter;
  });

  return (
    <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-5 sm:gap-6">
      <PageHeader
        title="Installers"
        description="Check new installers and see who is free for a job."
        actions={
          <Button variant="outline" onClick={() => refetch()} disabled={isFetching} aria-label="Refresh installers">
            <RefreshCw className={`size-4 ${isFetching ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        }
      />

      {isError ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-3">
            {workers.length ? 'The list could not be refreshed, so it may be out of date. ' : 'The installer list could not be loaded. '}
            {getApiErrorMessage(error, 'Check your connection and try again.')}
            <Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardContent className="space-y-4">
          <div className="flex flex-col gap-3 md:flex-row">
            <div className="relative flex-1">
              <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
              <Input placeholder="Search by name, phone or city" className="pl-8" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search installers" />
            </div>
            <div className="flex flex-wrap gap-2">
              {([['all', 'Everyone'], ['check', 'Needs checking'], ['verified', 'Verified'], ['free', 'Without a job']] as const).map(([key, label]) => (
                <Button key={key} variant={filter === key ? 'default' : 'outline'} aria-pressed={filter === key} onClick={() => setFilter(key)} disabled={isLoading}>
                  {label} ({counts[key]})
                </Button>
              ))}
            </div>
          </div>

          {isLoading ? (
            <div className="space-y-3">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-14 w-full" />)}</div>
          ) : shown.length === 0 ? (
            <div className="py-8 text-center text-muted-foreground">
              <Users className="mx-auto mb-3 size-10 opacity-30" />
              <p>{workers.length ? 'No installer matches. Clear the search or pick "Everyone".' : isError ? '' : 'No installers have signed up yet.'}</p>
            </div>
          ) : (
            <ul className="divide-y rounded-md border">
              {shown.map((w) => (
                <li key={w.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{fullName(w)}</p>
                    <p className="text-sm text-muted-foreground">{w.phone_number}, {w.city}</p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <StatusBadge status={w.is_id_verified ? 'success' : 'warning'}>{w.is_id_verified ? 'Verified' : 'Needs checking'}</StatusBadge>
                    <StatusBadge status={w.is_assigned ? 'info' : 'neutral'}>{w.is_assigned ? 'Has a job' : 'No job'}</StatusBadge>
                    <Button variant="outline" size="sm" onClick={() => setOpenId(w.id)}>Open</Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {opened ? (
        <Dialog open onOpenChange={(open) => !open && setOpenId(null)}>
          <DialogContent className="flex max-h-[calc(100svh-1rem)] flex-col sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>{fullName(opened)}</DialogTitle>
              <DialogDescription>{opened.is_internal ? 'Company employee' : 'Outside partner'}. Signed up on {new Date(opened.registered_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}.</DialogDescription>
            </DialogHeader>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
              <div className="space-y-1 text-sm">
                <p className="flex items-center gap-2"><Phone className="size-4 text-muted-foreground" /><a className="text-primary underline underline-offset-4" href={`tel:${opened.phone_number}`}>{opened.phone_number}</a></p>
                <p className="flex items-center gap-2"><MapPin className="size-4 text-muted-foreground" />{opened.city}, {opened.pincode}</p>
                <p>{opened.is_assigned ? 'Has a job right now.' : 'No job right now.'}</p>
              </div>
              <ul className="divide-y rounded-md border">
                {CHECKS(opened).map((c) => (
                  <li key={c.label} className="flex items-center justify-between p-3 text-sm">
                    <span>{c.label}</span>
                    <StatusBadge status={c.ok ? 'success' : 'neutral'}>{c.ok ? 'Checked' : 'Not checked'}</StatusBadge>
                  </li>
                ))}
              </ul>
              {opened.pan_number || opened.account_number ? (
                <dl className="space-y-1 text-sm">
                  {opened.pan_number ? <div className="flex justify-between gap-3"><dt className="text-muted-foreground">PAN number</dt><dd className="font-mono">{opened.pan_number}</dd></div> : null}
                  {opened.account_number ? <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Bank account</dt><dd className="font-mono">{opened.account_number}{opened.ifsc_code ? `, ${opened.ifsc_code}` : ''}</dd></div> : null}
                </dl>
              ) : null}
            </div>
            <DialogFooter>
              {opened.is_id_verified
                ? <p className="text-sm text-muted-foreground">Identity already approved.</p>
                : <Button onClick={() => setVerifyId(opened.id)}>Review identity</Button>}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}

      <Dialog open={verifying !== null} onOpenChange={(open) => !open && setVerifyId(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Approve {verifying ? fullName(verifying) : 'this installer'}?</DialogTitle>
            <DialogDescription>Once approved, they can be given jobs. Open the document first and make sure it is really them.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            {documents.isFetching ? <p role="status">Loading identity documents…</p> : documents.isError ? (
              <div className="space-y-2">
                <p role="alert" className="text-destructive">The identity documents could not be loaded. Check your connection and try again.</p>
                <Button variant="outline" onClick={() => documents.refetch()}>Try again</Button>
              </div>
            ) : documents.data?.length ? (
              documents.data.map((d, i) => (
                <a className="block font-semibold text-primary underline" key={d.id} href={d.url} target="_blank" rel="noreferrer">Open identity document {i + 1}{i === 0 ? ' (newest)' : ''}</a>
              ))
            ) : (
              <p className="text-muted-foreground">No document has been uploaded. Only approve if you have already confirmed who they are another way.</p>
            )}
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setVerifyId(null)}>Not now</Button>
            <Button onClick={() => verifying && verify.mutate(verifying)} disabled={verify.isPending || documents.isFetching || documents.isError || !verifying}>
              {verify.isPending ? 'Approving…' : 'Approve identity'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default Workers;
