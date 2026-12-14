import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Circle, Loader2, Package } from 'lucide-react';
import { Link } from 'react-router-dom';

import { grnAPI, jobAPI, type CompletionDocumentLinks, type CompletionDocumentSlot, type Job } from '@/api/services';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useJobAction } from '@/hooks/useJobs';
import { useJobChecklists } from '@/hooks/useChecklists';
import { getApiErrorMessage } from '@/lib/apiError';
import { CREATE_ATTACH, closureDocuments, DOCUMENT_LABELS, siteReportSlot } from '@/lib/jobDocuments';

// A site-report job files one report; every other type files <slot>_document_link.
const linkField = (job: Job, slot: string) =>
  (siteReportSlot(job.type) ? 'site_report_document_link' : `${slot}_document_link`) as keyof CompletionDocumentLinks;

const existingLink = (job: Job, slot: string) =>
  (job as unknown as Record<string, string | null | undefined>)[linkField(job, slot)] || null;

/** What a job still needs before it can be marked as done. Shared by the dialog and the Manage job window. */
export function CloseJobDialog({ job, onClose, onSuccess }: { job: Job; onClose: () => void; onSuccess: () => void }) {
  const slots = closureDocuments(job.type);
  const isGrnJob = job.type === 'grn';
  const [files, setFiles] = useState<Record<string, File | null>>({});
  const [uploaded, setUploaded] = useState<Record<string, string>>({}); // slot -> url, kept across retries
  const [failed, setFailed] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { mutateAsync: performAction } = useJobAction();

  const grn = useQuery({
    queryKey: ['site-grn', 'job', job.id],
    queryFn: () => grnAPI.jobPaperwork(job.id!),
    enabled: isGrnJob && !!job.id,
  });
  // One created GRN (any status) is enough; the server checks the same.
  const grnDone = (grn.data?.grns ?? []).length > 0;

  // Unapproved checklist items do not block closing; the supervisor is warned.
  const checklists = useJobChecklists(job.id);
  const unapproved = (checklists.data ?? []).reduce(
    (count, c) => count + c.items.filter((item) => item.status?.review_status !== 'approved').length, 0);

  const have = (slot: string) => Boolean(files[slot] || uploaded[slot] || existingLink(job, slot));
  const ready = slots.every(have) && (!isGrnJob || grnDone);

  const submit = async () => {
    setBusy(true);
    setError('');
    setFailed({});
    try {
      const pending = slots.filter((slot) => files[slot] && !uploaded[slot]);
      const results = await Promise.allSettled(
        pending.map((slot) => jobAPI.uploadFile(files[slot]!, { jobId: job.id!, documentType: slot as CompletionDocumentSlot })),
      );
      const urls = { ...uploaded };
      const problems: Record<string, string> = {};
      results.forEach((result, i) => {
        if (result.status === 'fulfilled') urls[pending[i]] = result.value.url;
        else problems[pending[i]] = getApiErrorMessage(result.reason, 'Upload failed');
      });
      setUploaded(urls);
      if (Object.keys(problems).length) {
        setFailed(problems);
        setError('Some files did not upload. The other files are kept. Choose the file again or press Mark as done to retry.');
        return;
      }
      const documents: CompletionDocumentLinks = {};
      slots.forEach((slot) => {
        documents[linkField(job, slot)] = urls[slot] || existingLink(job, slot)!;
      });
      await performAction({ id: job.id!, action: 'finish', notes: notes.trim() || undefined, documents });
      onSuccess();
    } catch (err: unknown) {
      setError(getApiErrorMessage(err, 'That did not work. Check your internet connection and try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="max-h-[94dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Mark as done</DialogTitle>
          <DialogDescription>
            {slots.length || isGrnJob ? `${job.name || 'This job'} needs these before it can be closed. Files can be PDF, JPG, PNG, DOC or DOCX, up to 10 MB each.` : `${job.name || 'This job'} needs nothing else before it can be closed.`}
          </DialogDescription>
        </DialogHeader>

        {checklists.isError && (
          <p role="alert" className="text-sm text-destructive">
            The checklists could not be checked.{' '}
            <button type="button" className="font-medium underline" onClick={() => void checklists.refetch()}>Try again</button>
          </p>
        )}
        {unapproved > 0 && (
          <p role="status" className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
            {unapproved === 1 ? '1 checklist item is not approved yet.' : `${unapproved} checklist items are not approved yet.`} You can still mark the job as done.
          </p>
        )}

        <ul className="space-y-3">
          {slots.map((slot) => {
            const link = existingLink(job, slot);
            const done = have(slot);
            return (
              <li key={slot} className="rounded-lg border p-3">
                <p className="flex items-center gap-2 text-sm font-medium">
                  {done ? <CheckCircle2 className="size-4 text-success" aria-label="Done" /> : <Circle className="size-4 text-muted-foreground" aria-label="Needed" />}
                  {DOCUMENT_LABELS[slot]}
                  {link && !files[slot] && <a href={link} target="_blank" rel="noreferrer" className="ml-auto text-xs font-normal text-primary underline">View</a>}
                  {!done && CREATE_ATTACH[slot] && (
                    <Button asChild size="sm" variant="outline" className="ml-auto">
                      <Link to={`/dashboard/document-automation?job=${job.id}&attach=${CREATE_ATTACH[slot]}`}>Create now</Link>
                    </Button>
                  )}
                </p>
                <Input
                  className="mt-2"
                  type="file"
                  aria-label={`${link ? 'Replace' : 'Upload'} ${DOCUMENT_LABELS[slot]}`}
                  accept={slot === 'project_report' ? '.jpg,.jpeg,.png,.pdf,.doc,.docx,.xlsx' : '.jpg,.jpeg,.png,.pdf,.doc,.docx'}
                  disabled={busy}
                  onChange={(e) => {
                    setFiles((f) => ({ ...f, [slot]: e.target.files?.[0] || null }));
                    setUploaded((u) => ({ ...u, [slot]: '' }));
                    setFailed((f) => ({ ...f, [slot]: '' }));
                  }}
                />
                {failed[slot] && <p role="alert" className="mt-1 text-xs text-destructive">{failed[slot]}</p>}
                {uploaded[slot] && <p className="mt-1 text-xs text-success">Uploaded</p>}
              </li>
            );
          })}
          {isGrnJob && (
            <li className="rounded-lg border p-3">
              <p className="flex items-center gap-2 text-sm font-medium">
                {grnDone ? <CheckCircle2 className="size-4 text-success" aria-label="Done" /> : <Package className="size-4 text-muted-foreground" />}
                Materials received
              </p>
              {grn.isLoading ? <p className="mt-1 text-xs text-muted-foreground">Checking…</p>
                : grn.isError ? <Button variant="outline" size="sm" className="mt-2" onClick={() => grn.refetch()}>Try again</Button>
                : !grnDone && <p className="mt-1 text-xs text-destructive">No materials received have been added yet. Add them from the job page first.</p>}
            </li>
          )}
        </ul>

        <div className="space-y-1.5">
          <Label htmlFor="close-notes">Notes (optional)</Label>
          <Textarea id="close-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} disabled={busy} />
        </div>

        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <p className="text-sm text-muted-foreground">The job will show as Done and the installer can no longer check in.</p>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Not now</Button>
          <Button onClick={() => void submit()} disabled={!ready || busy}>
            {busy && <Loader2 className="mr-2 size-4 animate-spin" />}Mark as done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default CloseJobDialog;
