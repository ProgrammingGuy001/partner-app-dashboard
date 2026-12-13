import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';

import { adminAPI, type Job } from '@/api/services';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useApproveJobCreation } from '@/hooks/useJobs';

/** Approve a pending job. A job parked on a manager (CRM jobs) needs a real supervisor first. */
export default function ApproveJobDialog({ job, onClose }: { job: Job; onClose: () => void }) {
  const approve = useApproveJobCreation();
  const admins = useQuery({ queryKey: ['admin-users'], queryFn: () => adminAPI.getAdminUsers(), staleTime: 1000 * 60 * 5 });
  const [supervisor, setSupervisor] = useState('');

  const supervisors = (admins.data ?? []).filter((a) => !a.is_superadmin && !a.is_city_ops && !a.is_dev);
  const owner = (admins.data ?? []).find((a) => a.id === job.user_id);
  const needsSupervisor = admins.isSuccess && (!owner || owner.is_superadmin || owner.is_city_ops || owner.is_dev);
  const blocked = admins.isLoading || admins.isError || (needsSupervisor && !supervisor);

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Approve this job?</DialogTitle>
          <DialogDescription>The installer can start work on it once you approve.</DialogDescription>
        </DialogHeader>
        {admins.isError && (
          <p className="text-sm text-destructive">
            The supervisor list did not load.{' '}
            <button type="button" className="font-medium underline" onClick={() => void admins.refetch()}>Try again</button>
          </p>
        )}
        {needsSupervisor && (
          <div className="space-y-1.5">
            <Label htmlFor="approve-supervisor">Supervisor for this job</Label>
            <Select value={supervisor} onValueChange={setSupervisor}>
              <SelectTrigger id="approve-supervisor"><SelectValue placeholder="Choose a supervisor" /></SelectTrigger>
              <SelectContent>
                {supervisors.map((a) => (
                  <SelectItem key={a.id} value={String(a.id)}>{a.name || a.email}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Keep it</Button>
          <Button
            disabled={blocked || approve.isPending || !job.id}
            onClick={() => job.id && approve.mutate(
              { id: job.id, adminAssigned: needsSupervisor ? Number(supervisor) : undefined },
              { onSuccess: onClose },
            )}
          >
            Yes, approve
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
