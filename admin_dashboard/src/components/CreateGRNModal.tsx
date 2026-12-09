import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { toast } from 'sonner';
import { grnAPI, adminAPI, type OdooPickingInfo } from '@/api/services';
import { useJobs } from '@/hooks/useJobs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { getApiErrorMessage as getErrorDetail } from '@/lib/apiError';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription
} from '@/components/ui/dialog';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue
} from '@/components/ui/select';

/** Shared by the Site GRN page and the job actions modal. Passing lockedJobId pins the
 *  GRN to that job and hides the job picker. */
const CreateGRNModal = ({
  open, onClose, lockedJobId, defaultSourceDoc = '',
}: {
  open: boolean;
  onClose: () => void;
  lockedJobId?: number;
  defaultSourceDoc?: string;
}) => {
  const qc = useQueryClient();
  const [sourceDoc, setSourceDoc] = useState(defaultSourceDoc);
  const [ipUserId, setIpUserId] = useState('');
  const [jobId, setJobId] = useState(lockedJobId ? String(lockedJobId) : '');
  const [pickings, setPickings] = useState<OdooPickingInfo[]>([]);
  const [selectedPickingIds, setSelectedPickingIds] = useState<number[]>([]);
  const [lookupError, setLookupError] = useState('');
  const [lookingUp, setLookingUp] = useState(false);

  // The server already limits this list to installers the signed-in admin may use.
  const { data: approvedInstallers = [] } = useQuery({
    queryKey: ['ip-users', 'approved'],
    queryFn: () => adminAPI.getApprovedIPUsers(),
    staleTime: 1000 * 60 * 5,
  });
  const ipUsers = approvedInstallers.filter((u, i, all) => all.findIndex(x => x.id === u.id) === i);
  // Only the free-standing picker needs the job list. The server limits it to the
  // admin's own jobs, or their supervisors' jobs for city ops.
  const { data: jobs = [], isLoading: jobsLoading, isError: jobsError, refetch: refetchJobs } = useJobs({ limit: 1000 }, { enabled: !lockedJobId });
  const liveJobs = jobs.filter(job => job.status !== 'completed' && job.status !== 'creation_rejected');

  const pickJob = (value: string) => {
    setJobId(value);
    // Default the receiver to the job's installer, when this admin may use them.
    const installerId = liveJobs.find(j => String(j.id) === value)?.assigned_ip_id;
    if (installerId && ipUsers.some(u => u.id === installerId)) setIpUserId(String(installerId));
  };

  const createMutation = useMutation({
    mutationFn: () => grnAPI.create({
      source_document: sourceDoc.trim(),
      ip_user_id: ipUserId === 'self' ? null : Number(ipUserId),
      assign_to_self: ipUserId === 'self',
      job_id: Number(jobId),
      picking_ids: selectedPickingIds,
    }),
    onSuccess: (created) => {
      toast.success(created.length === 1 ? 'Delivery added. The receiver can now tick off the packages.' : `${created.length} deliveries added. The receiver can now tick off the packages.`);
      qc.invalidateQueries({ queryKey: ['site-grn'] });
      handleClose();
    },
    onError: (err: unknown) => {
      toast.error(getErrorDetail(err, 'The delivery was not added. Check the details and press the button again.'));
    },
  });

  const handleLookup = async () => {
    if (!sourceDoc.trim()) return;
    setLookingUp(true);
    setLookupError('');
    setPickings([]);
    setSelectedPickingIds([]);
    try {
      const info = await grnAPI.lookup(sourceDoc.trim());
      setPickings(info);
      setSelectedPickingIds(info.filter(picking => picking.packages.length > 0).map(picking => picking.picking_id));
    } catch (err: unknown) {
      setLookupError(getErrorDetail(err, 'We could not find that number. Check it for typos and search again.'));
    } finally {
      setLookingUp(false);
    }
  };

  const handleClose = () => {
    setSourceDoc(defaultSourceDoc);
    setIpUserId('');
    setJobId(lockedJobId ? String(lockedJobId) : '');
    setPickings([]);
    setSelectedPickingIds([]);
    setLookupError('');
    onClose();
  };

  const togglePicking = (pickingId: number, checked: boolean) => {
    setSelectedPickingIds(prev => {
      if (checked) return prev.includes(pickingId) ? prev : [...prev, pickingId];
      return prev.filter(id => id !== pickingId);
    });
  };

  const selectablePickings = pickings.filter(picking => picking.packages.length > 0);
  const canCreate = selectedPickingIds.length > 0 && jobId && ipUserId && !createMutation.isPending;

  return (
    <Dialog open={open} onOpenChange={v => !v && handleClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Add a delivery to receive</DialogTitle>
          <DialogDescription>
            Choose the job, find the delivery, then choose who will check the packages when they arrive.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 pt-2">
          {!lockedJobId && (
            <div className="space-y-1.5">
              <Label htmlFor="grn-job">Job</Label>
              <Select value={jobId} onValueChange={pickJob}>
                <SelectTrigger id="grn-job">
                  <SelectValue placeholder={jobsLoading ? 'Loading jobs...' : 'Choose the job this delivery is for'} />
                </SelectTrigger>
                <SelectContent>
                  {liveJobs.map(j => (
                    <SelectItem key={j.id} value={String(j.id)}>
                      {j.name || `Job ${j.id}`} · #{j.id}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {jobsError ? (
                <p role="alert" className="text-xs text-destructive">
                  Jobs could not be loaded.{' '}
                  <button type="button" className="underline" onClick={() => void refetchJobs()}>Try again</button>
                </p>
              ) : !jobsLoading && liveJobs.length === 0 ? (
                <p className="text-xs text-muted-foreground">You have no open jobs to add a delivery to.</p>
              ) : null}
            </div>
          )}

          {/* Source document lookup */}
          <div className="space-y-1.5">
            <Label htmlFor="grn-source">Delivery number or sales order (SO) number</Label>
            <div className="flex gap-2">
              <Input
                id="grn-source"
                placeholder="For example WH/OUT/00001 or the SO number"
                value={sourceDoc}
                onChange={e => {
                  setSourceDoc(e.target.value);
                  setPickings([]);
                  setSelectedPickingIds([]);
                  setLookupError('');
                }}
                onKeyDown={e => e.key === 'Enter' && handleLookup()}
              />
              <Button variant="outline" onClick={handleLookup} disabled={!sourceDoc.trim() || lookingUp}>
                <Search className="h-4 w-4" />
                {lookingUp ? 'Searching...' : 'Find'}
              </Button>
            </div>
            {lookupError && <p role="alert" className="text-xs text-destructive">{lookupError}</p>}
          </div>

          {/* Picking previews — only selected delivery orders will become assigned GRNs */}
          {pickings.length > 0 && (
            <div className="space-y-2 max-h-64 overflow-y-auto">
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs text-muted-foreground">
                  Tick the deliveries to add.
                </p>
                {selectablePickings.length > 1 && (
                  <div className="flex gap-2 text-xs">
                    <button
                      type="button"
                      className="text-primary hover:underline"
                      onClick={() => setSelectedPickingIds(selectablePickings.map(p => p.picking_id))}
                    >
                      Select all
                    </button>
                    <button
                      type="button"
                      className="text-muted-foreground hover:text-foreground hover:underline"
                      onClick={() => setSelectedPickingIds([])}
                    >
                      Clear
                    </button>
                  </div>
                )}
              </div>
              {pickings.map(picking => (
                <div
                  key={picking.picking_id}
                  className={`rounded-lg border p-3 space-y-2 ${
                    selectedPickingIds.includes(picking.picking_id) ? 'border-primary bg-primary/5' : 'bg-muted/40'
                  } ${picking.packages.length === 0 ? 'opacity-70' : ''}`}
                >
                  <label className="flex min-h-11 cursor-pointer items-start gap-3">
                    <Checkbox
                      checked={selectedPickingIds.includes(picking.picking_id)}
                      disabled={picking.packages.length === 0}
                      onCheckedChange={checked => togglePicking(picking.picking_id, checked === true)}
                      className="mt-0.5"
                      aria-label={`Select ${picking.picking_name}`}
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold">{picking.picking_name}</span>
                        <span className="text-xs text-muted-foreground">{picking.origin}</span>
                      </div>
                      {picking.partner_name && (
                        <p className="text-xs text-muted-foreground">Customer: {picking.partner_name}</p>
                      )}
                    </div>
                  </label>
                  <div>
                    <p className="text-xs font-medium mb-1">{picking.packages.length} package{picking.packages.length === 1 ? '' : 's'}:</p>
                    <div className="flex flex-wrap gap-1">
                      {picking.packages.length === 0 && (
                        <span className="text-xs text-warning">No packages listed, so this delivery cannot be added</span>
                      )}
                      {picking.packages.map((p, i) => (
                        <Badge key={i} variant="secondary" className="text-xs">{p.package_name}</Badge>
                      ))}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Receiver selection */}
          <div className="space-y-1.5">
            <Label>Who will check the packages?</Label>
            <Select value={ipUserId} onValueChange={setIpUserId}>
              <SelectTrigger>
                <SelectValue placeholder="Choose a person..." />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="self">Me</SelectItem>
                {ipUsers.map(u => (
                  <SelectItem key={u.id} value={String(u.id)}>
                    {u.first_name} {u.last_name} · {u.phone_number}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={handleClose}>Cancel</Button>
            <Button onClick={() => createMutation.mutate()} disabled={!canCreate}>
              {createMutation.isPending ? 'Adding...' : 'Add delivery'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default CreateGRNModal;
