import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { devAPI } from '@/api/services';
import { timeOf, type Entry } from './entries';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { getApiErrorMessage } from '@/lib/apiError';

function DeleteEntry({ entry, who }: Readonly<{ entry: Entry; who: string }>) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const del = useMutation({
    mutationFn: () => devAPI.deleteAttendance(entry.subject, entry.id, reason.trim()),
    onSuccess: () => {
      toast.success(`Deleted ${who}'s ${entry.title.toLowerCase()} record`);
      setOpen(false);
      setReason('');
      qc.invalidateQueries({ queryKey: ['admin-attendance'] });
      qc.invalidateQueries({ queryKey: ['ip-attendance'] });
      qc.invalidateQueries({ queryKey: ['dev', 'audit-log'] });
    },
    onError: (error) => toast.error(getApiErrorMessage(error, 'The record was not deleted. Check your connection and try again.')),
  });
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>Delete this record</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete this record?</DialogTitle>
            <DialogDescription>
              {who} will no longer show as "{entry.title.toLowerCase()}" at {timeOf(entry.at)}. This cannot be undone. Your reason is saved in the audit log.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor={`delete-reason-${entry.subject}-${entry.id}`}>Why are you deleting it? (required)</Label>
            <Textarea id={`delete-reason-${entry.subject}-${entry.id}`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={del.isPending}>Keep it</Button>
            <Button variant="destructive" onClick={() => del.mutate()} disabled={reason.trim().length < 3 || del.isPending}>
              {del.isPending ? 'Deleting…' : 'Delete record'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function AttendanceDetails({ who, dayLabel, entries, canDelete, onClose }: Readonly<{
  who: string;
  dayLabel: string;
  entries: Entry[];
  canDelete: boolean;
  onClose: () => void;
}>) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[calc(100svh-1rem)] flex-col sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{who}</DialogTitle>
          <DialogDescription>{dayLabel}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 divide-y overflow-y-auto">
          {entries.map((e) => (
            <div key={`${e.subject}-${e.id}`} className="space-y-2 py-3 first:pt-0">
              <p className="font-medium">{e.title} at {timeOf(e.at)}</p>
              {e.job ? <p className="text-sm text-muted-foreground">{e.job}</p> : null}
              <p className="text-sm">
                {e.place ? `${e.place}. ` : ''}{e.fence}.{' '}
                {e.mapUrl ? <a className="font-medium text-primary underline underline-offset-4" href={e.mapUrl} target="_blank" rel="noreferrer">Open in Maps</a> : null}
              </p>
              {e.notes ? <p className="text-sm text-muted-foreground">Note: {e.notes}</p> : null}
              {e.reportNote ? <p className="text-sm text-warning">{e.reportNote}</p> : null}
              <div className="flex flex-wrap items-center gap-3">
                {e.photo ? (
                  <a href={e.photo} target="_blank" rel="noreferrer">
                    <img src={e.photo} alt={`${who} ${e.title.toLowerCase()} photo`} className="h-16 w-20 rounded-md border object-cover" />
                  </a>
                ) : <span className="text-sm text-muted-foreground">No photo</span>}
                {e.reportUrl ? <a className="text-sm font-medium text-primary underline underline-offset-4" href={e.reportUrl} target="_blank" rel="noreferrer" download>Download daily report</a> : null}
                {canDelete ? <DeleteEntry entry={e} who={who} /> : null}
              </div>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
