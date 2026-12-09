import { useState } from 'react';
import { toast } from 'sonner';
import { devAPI, type DevUser } from '@/api/services';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { getApiErrorMessage } from '@/lib/apiError';

export default function CityOpsMapping({ user, users }: { user: DevUser; users: DevUser[] }) {
  const [open, setOpen] = useState(false);
  const [ids, setIds] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    setBusy(true);
    try { setIds((await devAPI.getSupervisors(user.id)).supervisor_ids); setOpen(true); }
    catch (e) { toast.error(getApiErrorMessage(e, 'Could not load the supervisors. Check your connection and try again.')); }
    finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true);
    try { await devAPI.setSupervisors(user.id, ids); setOpen(false); toast.success(`Saved. ${user.name || user.email} now looks after ${ids.length} supervisor${ids.length === 1 ? '' : 's'}.`); }
    catch (e) { toast.error(getApiErrorMessage(e, 'Could not save. Check your connection and try again.')); }
    finally { setBusy(false); }
  };
  return <><Button size="sm" variant="outline" disabled={busy} onClick={load}>Choose supervisors</Button>
    <Dialog open={open} onOpenChange={setOpen}><DialogContent>
      <DialogHeader><DialogTitle>Supervisors for {user.name || user.email}</DialogTitle><DialogDescription>They can see and manage only the supervisors you tick, and those supervisors' work.</DialogDescription></DialogHeader>
      <div className="max-h-80 space-y-3 overflow-y-auto">{users.filter(u => !u.is_dev && !u.is_superadmin && !u.is_city_ops && u.isActive && u.isApproved).map(u =>
        <label key={u.id} className="flex items-center gap-2"><Checkbox checked={ids.includes(u.id)} onCheckedChange={checked => setIds(checked ? [...ids, u.id] : ids.filter(id => id !== u.id))} />{u.name || u.email}</label>)}</div>
      <DialogFooter><Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button><Button disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save supervisors'}</Button></DialogFooter>
    </DialogContent></Dialog></>;
}


