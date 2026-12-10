import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { adminAPI, attendanceAPI, jobAPI, teamAPI, type Job } from '@/api/services';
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
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';
import { getApiErrorMessage } from '@/lib/apiError';

type Kind = 'check_in' | 'check_out';

// Superadmin only: marks today's attendance at a site for an installer or a supervisor.
// No photo; the record sits on the site's map pin and keeps the reason given here.
export default function MarkForSomeoneDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [jobId, setJobId] = useState('');
  const [person, setPerson] = useState(''); // "ip:12" or "admin:3"
  const [kind, setKind] = useState<Kind>('check_in');
  const [notes, setNotes] = useState('');

  const jobs = useQuery({
    queryKey: ['jobs', 'mark-for'],
    queryFn: () => jobAPI.getAll({ limit: 500 }),
    enabled: open,
    select: (data): Job[] => (Array.isArray(data) ? data : data.jobs ?? data.data ?? [])
      .filter((j) => j.status !== 'completed' && j.status !== 'creation_rejected'),
  });
  const ips = useQuery({ queryKey: ['ips', 'approved'], queryFn: adminAPI.getApprovedIPUsers, enabled: open });
  const team = useQuery({ queryKey: ['team'], queryFn: teamAPI.list, enabled: open });
  const supervisors = (team.data ?? []).filter((m) => m.role === 'supervisor' && m.is_active);

  const isSupervisor = person.startsWith('admin:');
  const id = Number(person.split(':')[1]);

  const mark = useMutation({
    mutationFn: () => attendanceAPI.markFor({
      job_id: Number(jobId),
      ...(isSupervisor ? { admin_id: id } : { ip_user_id: id }),
      attendance_type: isSupervisor ? 'check_in' : kind,
      notes: notes.trim(),
    }),
    onSuccess: (res) => {
      toast.success(res.message);
      qc.invalidateQueries({ queryKey: ['ip-attendance'] });
      qc.invalidateQueries({ queryKey: ['admin-attendance'] });
      setPerson('');
      setNotes('');
      onClose();
    },
    onError: (err) => toast.error(getApiErrorMessage(err, 'Attendance was not marked. Try again.')),
  });

  const loadFailed = jobs.isError || ips.isError || team.isError;
  const ready = jobId && person && notes.trim() && !mark.isPending;

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Mark attendance for someone</DialogTitle>
          <DialogDescription>
            For today only. It is placed at the site's map pin, with no photo, and shows that you marked it.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {loadFailed ? (
            <p role="alert" className="text-sm text-destructive">
              Some lists did not load.{' '}
              <button type="button" className="underline" onClick={() => { void jobs.refetch(); void ips.refetch(); void team.refetch(); }}>Try again</button>
            </p>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="mark-for-site">Site</Label>
            <Select value={jobId} onValueChange={setJobId}>
              <SelectTrigger id="mark-for-site">
                <SelectValue placeholder={jobs.isLoading ? 'Loading sites…' : 'Choose the site'} />
              </SelectTrigger>
              <SelectContent>
                {(jobs.data ?? []).map((j) => (
                  <SelectItem key={j.id} value={String(j.id)}>{j.name || `Job ${j.id}`} · #{j.id}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {!jobs.isLoading && !jobs.isError && !jobs.data?.length ? (
              <p className="text-xs text-muted-foreground">There are no open sites.</p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="mark-for-person">Person</Label>
            <Select value={person} onValueChange={setPerson}>
              <SelectTrigger id="mark-for-person">
                <SelectValue placeholder={ips.isLoading || team.isLoading ? 'Loading people…' : 'Choose a supervisor or installer'} />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectLabel>Supervisors</SelectLabel>
                  {supervisors.map((m) => (
                    <SelectItem key={`admin:${m.id}`} value={`admin:${m.id}`}>{m.name || m.email}</SelectItem>
                  ))}
                </SelectGroup>
                <SelectGroup>
                  <SelectLabel>Installers</SelectLabel>
                  {(ips.data ?? []).map((u) => (
                    <SelectItem key={`ip:${u.id}`} value={`ip:${u.id}`}>
                      {[u.first_name, u.last_name].filter(Boolean).join(' ') || u.phone_number} · {u.phone_number}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>

          {person && !isSupervisor ? (
            <div className="space-y-1.5">
              <Label htmlFor="mark-for-kind">What to mark</Label>
              <Select value={kind} onValueChange={(v) => setKind(v as Kind)}>
                <SelectTrigger id="mark-for-kind"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="check_in">Check in</SelectItem>
                  <SelectItem value="check_out">Check out</SelectItem>
                </SelectContent>
              </Select>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="mark-for-notes">Why are you marking it?</Label>
            <Textarea
              id="mark-for-notes"
              placeholder="For example: phone was not working"
              value={notes}
              maxLength={500}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => mark.mutate()} disabled={!ready}>
            {mark.isPending ? 'Marking…' : 'Mark attendance'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
