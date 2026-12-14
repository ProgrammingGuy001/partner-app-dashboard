import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Loader2, UserPlus } from 'lucide-react';
import { authAPI, teamAPI, type TeamMember, type TeamRole } from '@/api/services';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { PageHeader } from '@/components/PageHeader';
import { getApiErrorMessage } from '@/lib/apiError';

const TEAM_KEY = ['team', 'members'];
const ROLE_LABEL: Record<TeamRole, string> = {
  dev: 'Dev', superadmin: 'Superadmin', city_ops: 'City ops', supervisor: 'Supervisor',
};

const Team: React.FC = () => {
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [disableTarget, setDisableTarget] = useState<TeamMember | null>(null);
  const [resetTarget, setResetTarget] = useState<TeamMember | null>(null);

  const { data: me } = useQuery({ queryKey: ['auth', 'user'], queryFn: () => authAPI.getCurrentUser() });
  const { data: members, isLoading, isError, error, refetch } = useQuery({
    queryKey: TEAM_KEY,
    queryFn: () => teamAPI.list(),
  });

  const isGlobal = Boolean(me?.is_dev || me?.is_superadmin);
  const isManager = isGlobal || Boolean(me?.is_city_ops);
  // Mirrors the server rules; the server is the real gate.
  const canManage = (m: TeamMember) =>
    isGlobal ? Boolean(me?.is_dev) || m.role !== 'dev' : m.role === 'supervisor';

  const activeMutation = useMutation({
    mutationFn: ({ id, active }: { id: number; active: boolean }) => teamAPI.setActive(id, active),
    onSuccess: (m) => {
      toast.success(m.is_active ? `${m.name || m.email} can sign in again` : `${m.name || m.email} is disabled`);
      queryClient.invalidateQueries({ queryKey: TEAM_KEY });
    },
    onError: (e) => toast.error(getApiErrorMessage(e, 'Could not change the account. Try again.')),
  });

  if (me && !isManager) {
    return (
      <div className="mx-auto max-w-md py-16 text-center">
        <h1 className="text-xl font-semibold">Not authorized</h1>
        <p className="mt-2 text-sm text-muted-foreground">Only managers can manage the team.</p>
      </div>
    );
  }

  return (
    <div className="flex w-full flex-col gap-5 sm:gap-6">
      <PageHeader
        title="Team"
        description="Supervisors and managers who sign in to this dashboard."
        actions={
          <Button onClick={() => setCreateOpen(true)}>
            <UserPlus className="mr-2 h-4 w-4" /> Add a team member
          </Button>
        }
      />
      <Card>
        <CardContent className="pt-6">
          {isLoading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading the team...
            </div>
          ) : isError ? (
            <div className="flex flex-col items-start gap-3">
              <p className="text-sm text-destructive">
                {getApiErrorMessage(error, 'Could not load the team.')}
              </p>
              <Button variant="outline" onClick={() => refetch()}>Try again</Button>
            </div>
          ) : !members?.length ? (
            <p className="text-sm text-muted-foreground">
              No team members yet. Add a team member to get started.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader className="bg-muted/60">
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Email</TableHead>
                    <TableHead>Phone</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {members.map((m) => {
                    const isSelf = m.id === me?.id;
                    const manageable = canManage(m);
                    return (
                      <TableRow key={m.id}>
                        <TableCell className="font-medium">{m.name || '—'}</TableCell>
                        <TableCell>{m.email || '—'}</TableCell>
                        <TableCell>{m.phone_number || '—'}</TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            <Badge variant="secondary">{ROLE_LABEL[m.role]}</Badge>
                            {!m.is_active && <Badge variant="destructive">Disabled</Badge>}
                            {m.sso_linked && <span className="text-xs text-muted-foreground">Role is set in your Google account settings</span>}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap justify-end gap-2">
                            {manageable && (
                              <Button size="sm" variant="outline" onClick={() => setResetTarget(m)}>
                                Reset password
                              </Button>
                            )}
                            {manageable && !isSelf && (
                              <Button
                                size="sm" variant="outline" disabled={activeMutation.isPending}
                                onClick={() => (m.is_active
                                  ? setDisableTarget(m)
                                  : activeMutation.mutate({ id: m.id, active: true }))}
                              >
                                {m.is_active ? 'Disable' : 'Enable'}
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <AlertDialog open={disableTarget !== null} onOpenChange={(open) => !open && setDisableTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disable this account?</AlertDialogTitle>
            <AlertDialogDescription>
              {disableTarget?.name || disableTarget?.email} will be signed out everywhere and cannot sign in until you enable the account again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Go back</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (disableTarget) activeMutation.mutate({ id: disableTarget.id, active: false });
                setDisableTarget(null);
              }}
            >
              Disable
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <CreateDialog open={createOpen} onClose={() => setCreateOpen(false)} isGlobal={isGlobal} />
      <ResetDialog target={resetTarget} onClose={() => setResetTarget(null)} />
    </div>
  );
};

const CreateDialog: React.FC<{ open: boolean; onClose: () => void; isGlobal: boolean }> = ({ open, onClose, isGlobal }) => {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ name: '', email: '', phone: '', password: '' });
  const [role, setRole] = useState<TeamRole>('supervisor');
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm({ ...form, [k]: e.target.value });

  const mutation = useMutation({
    mutationFn: () => teamAPI.create({
      name: form.name.trim(), email: form.email.trim().toLowerCase(),
      phone_number: form.phone.trim() || undefined, password: form.password, role,
    }),
    onSuccess: (m) => {
      toast.success(`${m.name || m.email} was added`);
      setForm({ name: '', email: '', phone: '', password: '' });
      setRole('supervisor');
      queryClient.invalidateQueries({ queryKey: TEAM_KEY });
      onClose();
    },
    onError: (e) => toast.error(getApiErrorMessage(e, 'Could not add this person. Try again.')),
  });
  const valid = form.name.trim() && form.email.trim() && form.password.length >= 8;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add a team member</DialogTitle>
          <DialogDescription>They can sign in right away with this email and password.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="team-name">Name</Label>
            <Input id="team-name" value={form.name} maxLength={255} onChange={set('name')} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="team-email">Email</Label>
            <Input id="team-email" type="email" value={form.email} onChange={set('email')} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="team-phone">Phone (optional)</Label>
            <Input id="team-phone" type="tel" value={form.phone} maxLength={20} onChange={set('phone')} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="team-password">Password</Label>
            <Input
              id="team-password" type="password" value={form.password} autoComplete="new-password"
              placeholder="At least 8 characters" onChange={set('password')}
            />
          </div>
          {isGlobal && (
            <div className="grid gap-2">
              <Label>Role</Label>
              <Select value={role} onValueChange={(v) => setRole(v as TeamRole)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="supervisor">Supervisor</SelectItem>
                  <SelectItem value="city_ops">City ops</SelectItem>
                  <SelectItem value="superadmin">Superadmin</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!valid || mutation.isPending} onClick={() => mutation.mutate()}>
            {mutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Add
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

const ResetDialog: React.FC<{ target: TeamMember | null; onClose: () => void }> = ({ target, onClose }) => {
  const [password, setPassword] = useState('');
  const close = () => { setPassword(''); onClose(); };
  const mutation = useMutation({
    mutationFn: () => teamAPI.resetPassword(target!.id, password),
    onSuccess: () => { toast.success(`Password reset for ${target?.name || target?.email}`); close(); },
    onError: (e) => toast.error(getApiErrorMessage(e, 'The password was not changed. Try again.')),
  });
  return (
    <Dialog open={target !== null} onOpenChange={(o) => !o && close()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Reset password for {target?.name || target?.email}</DialogTitle>
          <DialogDescription>They will be signed out everywhere and must use the new password.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          <Label htmlFor="team-reset">New password</Label>
          <Input
            id="team-reset" type="password" value={password} autoComplete="new-password"
            placeholder="At least 8 characters" onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>Cancel</Button>
          <Button disabled={password.length < 8 || mutation.isPending} onClick={() => mutation.mutate()}>
            {mutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Reset password
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default Team;
