import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { sundayWorkRequestAPI, type SundayWorkRequest } from '@/api/services';
import { StatusBadge, type Status } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { getApiErrorMessage } from '@/lib/apiError';

const STATUS: Record<string, { tone: Status; label: string }> = {
  pending: { tone: 'warning', label: 'Waiting for approval' },
  approved: { tone: 'success', label: 'Approved' },
  rejected: { tone: 'danger', label: 'Rejected' },
};

const longDate = (iso: string) =>
  new Date(iso).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });

function requesterName(req: SundayWorkRequest) {
  if (req.requester_type === 'supervisor') {
    return req.admin?.name || req.admin?.email || `Supervisor #${req.admin_id}`;
  }
  if (req.ip_user) {
    return `${req.ip_user.first_name ?? ''} ${req.ip_user.last_name ?? ''}`.trim() || req.ip_user.phone_number;
  }
  return `Installer #${req.ip_user_id}`;
}

/** One Sunday request. Reviewers get Approve and Reject while it is pending. */
export function SundayRequestRow({ req, canReview }: Readonly<{ req: SundayWorkRequest; canReview: boolean }>) {
  const qc = useQueryClient();
  const [confirmReject, setConfirmReject] = useState(false);
  const name = requesterName(req);
  const meta = STATUS[req.status] ?? { tone: 'neutral' as Status, label: req.status };

  const review = useMutation({
    mutationFn: (approve: boolean) => (approve ? sundayWorkRequestAPI.approve(req.id) : sundayWorkRequestAPI.reject(req.id)),
    onSuccess: (_, approve) => {
      qc.invalidateQueries({ queryKey: ['sunday-work-requests'] });
      qc.invalidateQueries({ queryKey: ['admin', 'waiting-counts'] });
      qc.invalidateQueries({ queryKey: ['admin-attendance'] });
      qc.invalidateQueries({ queryKey: ['ip-attendance'] });
      toast.success(approve ? `Approved. ${name}'s Sunday work on ${longDate(req.request_date)} is approved.` : `Rejected. The Sunday work stays recorded and is marked as not approved.`);
      setConfirmReject(false);
    },
    onError: (err) => toast.error(getApiErrorMessage(err, 'That did not go through. Check your connection and try again.')),
  });

  return (
    <div className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-sm font-medium">{name} asked about Sunday work on {longDate(req.request_date)}</p>
        {req.reason ? <p className="text-sm text-muted-foreground">Reason: {req.reason}</p> : null}
      </div>
      {req.status === 'pending' && canReview ? (
        <div className="flex shrink-0 gap-2">
          <Button size="sm" disabled={review.isPending} onClick={() => review.mutate(true)}>Approve</Button>
          <Button size="sm" variant="outline" disabled={review.isPending} onClick={() => setConfirmReject(true)}>Reject</Button>
        </div>
      ) : req.status === 'pending' ? (
        <p className="text-sm text-muted-foreground">Waiting for a manager to review</p>
      ) : (
        <StatusBadge status={meta.tone} className="w-fit">{meta.label}</StatusBadge>
      )}
      <AlertDialog open={confirmReject} onOpenChange={setConfirmReject}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reject this Sunday request?</AlertDialogTitle>
            <AlertDialogDescription>
              The work on {longDate(req.request_date)} stays recorded. {name}'s day is marked as not approved for payroll.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Go back</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => { event.preventDefault(); review.mutate(false); }}
              disabled={review.isPending}
            >
              {review.isPending ? 'Saving…' : 'Reject'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** Next Sunday as YYYY-MM-DD, so the date field starts on something the API accepts. */
function nextSundayISO(): string {
  const d = new Date();
  d.setDate(d.getDate() + ((7 - d.getDay()) % 7 || 7));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function RequestSundayDialog({ open, onOpenChange }: Readonly<{ open: boolean; onOpenChange: (open: boolean) => void }>) {
  const qc = useQueryClient();
  const [date, setDate] = useState(nextSundayISO);
  const [reason, setReason] = useState('');
  const isSunday = Boolean(date) && new Date(`${date}T00:00:00`).getDay() === 0;
  const create = useMutation({
    mutationFn: () => sundayWorkRequestAPI.create({ request_date: date, reason: reason.trim() || undefined }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sunday-work-requests'] });
      toast.success('Request sent. A manager will review it.');
      onOpenChange(false);
      setReason('');
    },
    onError: (err) => toast.error(getApiErrorMessage(err, 'The request was not sent. Check your connection and try again.')),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Tell us about Sunday work</DialogTitle>
          <DialogDescription>Sunday work is always recorded. Send this so a manager can review it.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="sunday-date">Which Sunday?</Label>
            <Input id="sunday-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            {date && !isSunday ? <p className="text-xs text-destructive">That day is not a Sunday. Pick a Sunday.</p> : null}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sunday-reason">Why is it needed? (optional)</Label>
            <Textarea id="sunday-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!isSunday || create.isPending} onClick={() => create.mutate()}>
            {create.isPending ? 'Sending…' : 'Send request'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
