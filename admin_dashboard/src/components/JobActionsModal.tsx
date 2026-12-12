import React, { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { type Job, authAPI, jobAPI, checklistAPI, grnAPI } from '@/api/services';
import { useJobAction } from '@/hooks/useJobs';
import { useJobChecklists } from '@/hooks/useChecklists';
import { Play, Pause, CheckCircle, AlertCircle, ListChecks, FileText, CheckSquare, Square, Phone, Loader2, XCircle, Upload, Download, Trash2, Package } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { toast } from "sonner"
import { getApiErrorMessage } from "@/lib/apiError"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import CreateGRNModal from "@/components/CreateGRNModal"
import CloseJobDialog from "@/components/CloseJobDialog"

interface JobActionsModalProps {
  job: Job;
  onClose: () => void;
  onSuccess: () => void;
  initialTab?: 'actions' | 'checklists';
}

interface ChecklistItemStatus {
  id: number;
  checked: boolean;
  comment?: string;
  document_link?: string;
  is_approved?: boolean;
  review_status?: 'pending' | 'approved' | 'rejected';
  admin_comment?: string;
}

interface ChecklistItem {
  id: number;
  text: string;
  position: number;
  status?: ChecklistItemStatus;
}

interface ChecklistWithStatus {
  id: number;
  name: string;
  description?: string;
  document_link?: string | null;
  template_available?: boolean;
  completed_by_pdf?: boolean;
  items: ChecklistItem[];
}

// A note typed by a supervisor is stored in the IP's note field but stays attributed,
// so the checklist and its PDF never read as though the IP filed it.
const supervisorTag = (name: string) => `— added by ${name} (supervisor)`;
const stripSupervisorTag = (comment: string) =>
  comment.replace(/\s*— added by .*\(supervisor\)$/, '').trim();

const JobActionsModal: React.FC<JobActionsModalProps> = ({ job, onClose, onSuccess, initialTab = 'actions' }) => {
  const [activeTab, setActiveTab] = useState<string>(initialTab);
  const [notes, setNotes] = useState('');
  const [closeOpen, setCloseOpen] = useState(false);
  // One confirmation for everything here that cannot be undone.
  const [confirm, setConfirm] = useState<{ title: string; text: string; action: string; run: () => void } | null>(null);
  const [error, setError] = useState('');
  const [adminComments, setAdminComments] = useState<Record<number, string>>({});
  const [itemActionLoading, setItemActionLoading] = useState<Record<number, 'approve' | 'reject'>>({});
  const [itemUploadLoading, setItemUploadLoading] = useState<Record<number, boolean>>({});
  const [itemDocuments, setItemDocuments] = useState<Record<number, string>>({});;
  const [checklistBusy, setChecklistBusy] = useState<Record<number, 'download' | 'upload' | 'export'>>({});

  // Use React Query hook for checklists - enabled only when checklist tab is active
  const { data: checklistsData, isLoading: loadingChecklists, refetch: refetchChecklists } = useJobChecklists(
    activeTab === 'checklists' ? job.id : undefined
  );
  const checklists = (checklistsData as unknown as ChecklistWithStatus[]) || [];

  const { mutateAsync: performAction, isPending: isActionLoading } = useJobAction();

  // Receiving material is the grn job's own work, so that is the job the Site GRN gates.
  const isGrnJob = job.type === 'grn';
  // The SO, the repair orders Odoo links to it, and this job's GRNs in one call -
  // the same payload the assigned IP sees on their job.
  const { data: paperwork, isLoading: grnLoading, isError: grnError, refetch: refetchGrns } = useQuery({
    queryKey: ['site-grn', 'job', job.id],
    queryFn: () => grnAPI.jobPaperwork(job.id!),
    // Listed from the moment the job exists so the GRN can be created and assigned early.
    enabled: isGrnJob && !!job.id && ['created', 'paused', 'in_progress'].includes(job.status),
  });
  const jobGrns = paperwork?.grns ?? [];
  const [createGrnOpen, setCreateGrnOpen] = useState(false);
  const [siteNotes, setSiteNotes] = useState<Record<number, string>>({});
  const [siteNoteSaving, setSiteNoteSaving] = useState<Record<number, boolean>>({});

  // Who to credit when a supervisor fills the note in for the IP.
  const { data: currentUser } = useQuery({
    queryKey: ['auth', 'user'],
    queryFn: () => authAPI.getCurrentUser(),
    staleTime: 1000 * 60 * 5,
  });
  const supervisorName = currentUser?.name || currentUser?.email || 'supervisor';

  useEffect(() => {
    const data = (checklistsData as unknown as ChecklistWithStatus[]) || [];
    const nextComments: Record<number, string> = {};
    const nextSiteNotes: Record<number, string> = {};
    data.forEach((checklist) => {
      checklist.items.forEach((item) => {
        nextComments[item.id] = item.status?.admin_comment || '';
        nextSiteNotes[item.id] = stripSupervisorTag(item.status?.comment || '');
      });
    });
    setAdminComments(nextComments);
    setSiteNotes(nextSiteNotes);
  }, [checklistsData]); // checklists is derived from checklistsData — using it directly avoids new [] ref each render

  const handleAction = (action: 'start' | 'pause' | 'finish') => {
    if (action === 'finish') {
      setCloseOpen(true);
    } else if (action === 'pause') {
      setConfirm({ title: 'Pause this job?', text: 'Work stops until you resume it.', action: 'Pause job', run: () => void runAction(action) });
    } else {
      void runAction(action);
    }
  };

  const runAction = async (action: 'start' | 'pause' | 'finish') => {
    setError('');
    try {
      await performAction({ id: job.id!, action, notes });
      onSuccess();
    } catch (err: unknown) {
      setError(getApiErrorMessage(err, 'That did not work. Check your internet connection and try again.'));
    }
  };

  const handleReviewAction = async (item: ChecklistItem, action: 'approve' | 'reject') => {
    if (!job.id) return;

    const adminComment = (adminComments[item.id] ?? item.status?.admin_comment ?? '').trim();
    if (action === 'reject' && !adminComment) {
      toast.error('Add an admin comment before rejecting this item');
      return;
    }

    setItemActionLoading((prev) => ({ ...prev, [item.id]: action }));
    try {
      await checklistAPI.updateJobChecklistItemStatus(job.id, item.id, {
        checked: action === 'approve',
        is_approved: action === 'approve',
        review_status: action === 'approve' ? 'approved' : 'rejected',
        admin_comment: adminComment || null,
      });
      await refetchChecklists();
      toast.success(action === 'approve' ? 'Checklist item approved' : 'Checklist item rejected');
    } catch (err: unknown) {
      toast.error(getApiErrorMessage(err, 'Failed to update checklist item'));
    } finally {
      setItemActionLoading((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    }
  };

  const setChecklistTask = (checklistId: number, task: 'download' | 'upload' | 'export' | null) =>
    setChecklistBusy((prev) => {
      if (task) return { ...prev, [checklistId]: task };
      const next = { ...prev };
      delete next[checklistId];
      return next;
    });

  const handleChecklistTemplateDownload = async (checklist: ChecklistWithStatus) => {
    if (!job.id) return;

    setChecklistTask(checklist.id, 'download');
    try {
      await checklistAPI.downloadJobChecklistTemplate(job.id, checklist.id);
    } catch (err: unknown) {
      toast.error(getApiErrorMessage(err, 'Failed to download the checklist workbook'));
    } finally {
      setChecklistTask(checklist.id, null);
    }
  };

  const handleChecklistExport = async (checklist: ChecklistWithStatus) => {
    if (!job.id) return;

    setChecklistTask(checklist.id, 'export');
    try {
      await checklistAPI.exportJobChecklist(job.id, checklist.id, checklist.name);
    } catch (err: unknown) {
      toast.error(getApiErrorMessage(err, 'Failed to export the checklist'));
    } finally {
      setChecklistTask(checklist.id, null);
    }
  };

  const handleChecklistDocumentUpload = async (e: React.ChangeEvent<HTMLInputElement>, checklist: ChecklistWithStatus) => {
    if (!job.id || !e.target.files?.[0]) return;

    const file = e.target.files[0];
    setChecklistTask(checklist.id, 'upload');
    try {
      await checklistAPI.uploadJobChecklistDocument(job.id, checklist.id, file);
      await refetchChecklists();
      toast.success('Completed checklist uploaded');
    } catch (err: unknown) {
      toast.error(getApiErrorMessage(err, 'Failed to upload the completed checklist'));
    } finally {
      setChecklistTask(checklist.id, null);
      if (e.target) e.target.value = '';
    }
  };

  const handleDocumentUpload = async (e: React.ChangeEvent<HTMLInputElement>, item: ChecklistItem) => {
    if (!job.id || !e.target.files?.[0]) return;

    const file = e.target.files[0];
    setItemUploadLoading((prev) => ({ ...prev, [item.id]: true }));
    try {
      const response = await jobAPI.uploadFile(file);
      const documentUrl = response.url;

      // Update checklist item status with document link
      await checklistAPI.updateJobChecklistItemStatus(job.id, item.id, {
        document_link: documentUrl,
      });

      // Update local state
      setItemDocuments((prev) => ({ ...prev, [item.id]: documentUrl }));
      await refetchChecklists();
      toast.success('Document uploaded successfully');
    } catch (err: unknown) {
      toast.error(getApiErrorMessage(err, 'Failed to upload document'));
    } finally {
      setItemUploadLoading((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      // Reset file input
      if (e.target) e.target.value = '';
    }
  };

  const handleSaveSiteNote = async (item: ChecklistItem) => {
    if (!job.id) return;

    const note = (siteNotes[item.id] ?? '').trim();
    setSiteNoteSaving((prev) => ({ ...prev, [item.id]: true }));
    try {
      await checklistAPI.updateJobChecklistItemStatus(job.id, item.id, {
        comment: note ? `${note} ${supervisorTag(supervisorName)}` : null,
      });
      await refetchChecklists();
      toast.success('Site note saved');
    } catch (err: unknown) {
      toast.error(getApiErrorMessage(err, 'Failed to save the site note'));
    } finally {
      setSiteNoteSaving((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    }
  };

  const handleRemoveDocument = (item: ChecklistItem) => setConfirm({
    title: 'Remove this document?',
    text: 'The installer will need to upload it again.',
    action: 'Remove document',
    run: () => void removeDocument(item),
  });

  const removeDocument = async (item: ChecklistItem) => {
    if (!job.id) return;

    setItemUploadLoading((prev) => ({ ...prev, [item.id]: true }));
    try {
      await checklistAPI.updateJobChecklistItemStatus(job.id, item.id, {
        document_link: null,
      });
      setItemDocuments((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      await refetchChecklists();
      toast.success('Document removed');
    } catch (err: unknown) {
      toast.error(getApiErrorMessage(err, 'The document was not removed. Try again.'));
    } finally {
      setItemUploadLoading((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    }
  };

  const getItemStatusMeta = (item: ChecklistItem) => {
    if (item.status?.review_status === 'approved') {
      return {
        label: 'Approved',
        variant: 'secondary' as const,
        className: 'bg-success/10 text-success hover:bg-success/10 gap-1',
        icon: <CheckCircle size={10} />,
      };
    }

    if (item.status?.review_status === 'rejected') {
      return {
        label: 'Rejected',
        variant: 'destructive' as const,
        className: 'gap-1',
        icon: <XCircle size={10} />,
      };
    }

    if (item.status?.checked) {
      return {
        label: 'Under Review',
        variant: 'outline' as const,
        className: 'border-warning/30 text-warning bg-warning/10 gap-1',
        icon: null,
      };
    }

    return {
      label: 'Pending',
      variant: 'outline' as const,
      className: 'text-muted-foreground',
      icon: null,
    };
  };

  return (
    <Dialog open={true} onOpenChange={onClose}>
      <DialogContent className="flex max-h-[94dvh] w-[calc(100%-1rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="shrink-0 border-b p-4 sm:p-6">
          <DialogTitle className="flex justify-between items-center">
            <span>Manage job</span>
          </DialogTitle>
          <DialogDescription>
            Start, pause or mark {job.name} as done, and manage its checklists and documents.
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-hidden flex flex-col min-h-0">
          <div className="shrink-0 border-b bg-muted/30 p-4">
            <h3 className="font-semibold text-foreground mb-1">{job.name}</h3>
            <p className="text-sm text-muted-foreground">Customer: {job.customer_name}</p>
            {job.customer_phone && (
              <p className="text-sm text-muted-foreground flex items-center gap-1 mt-1">
                <Phone size={12} /> {job.customer_phone}
              </p>
            )}
            <div className="mt-2 flex flex-wrap gap-2">
              <Badge variant={job.status === 'completed' ? 'default' : 'secondary'}>
                {job.status?.replace('_', ' ').toUpperCase()}
              </Badge>
            </div>
          </div>

          <Tabs value={activeTab} onValueChange={setActiveTab} className="flex-1 flex flex-col overflow-hidden min-h-0">
            <div className="shrink-0 px-4 pt-4 sm:px-6">
              <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger value="actions" className="flex items-center gap-2">
                  <Play size={16} /> <span>Actions</span>
                </TabsTrigger>
                <TabsTrigger value="checklists" className="flex items-center gap-2">
                  <ListChecks size={16} /> <span className="hidden sm:inline">Checklists and status</span><span className="sm:hidden">Checklists</span>
                </TabsTrigger>
              </TabsList>
            </div>

            <TabsContent value="actions" className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-6 min-h-0">
              {error && (
                <Alert variant="destructive">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}

              {isGrnJob && (
                <div className="rounded-lg border bg-muted/30 p-4 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="flex items-center gap-1.5 font-medium">
                      <Package size={14} /> Materials received
                    </p>
                    <Button size="sm" variant="outline" onClick={() => setCreateGrnOpen(true)}>
                      <Package size={14} className="mr-1" /> Add materials received
                    </Button>
                  </div>
                  <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                    <dt className="text-muted-foreground">Sales order</dt>
                    <dd className="truncate font-medium">{paperwork?.sales_order || job.sales_order || 'Not set yet'}</dd>
                    <dt className="text-muted-foreground">Repair order</dt>
                    <dd className="truncate font-medium">
                      {paperwork?.repair_orders.length
                        ? paperwork.repair_orders.map((order) => order.name).join(', ')
                        : paperwork?.lookup_error
                          ? 'Could not reach Odoo'
                          : 'None linked'}
                    </dd>
                  </dl>
                  {grnLoading ? (
                    <p className="mt-2 text-xs text-muted-foreground">Loading materials received…</p>
                  ) : grnError ? (
                    <Button variant="outline" size="sm" className="mt-2" onClick={() => refetchGrns()}>Try again</Button>
                  ) : jobGrns.length === 0 ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Nothing received yet. Add materials received from the delivery order or sales order number
                      {job.sales_order ? ` (${job.sales_order})` : ''} and assign the receiver.
                    </p>
                  ) : (
                    <ul className="mt-2 space-y-1">
                      {jobGrns.map((grn) => (
                        <li key={grn.id} className="flex items-center justify-between gap-2 text-xs">
                          <span className="truncate">{grn.odoo_picking_name || grn.source_document}</span>
                          <Badge variant={grn.status === 'submitted' ? 'secondary' : 'outline'}>
                            {grn.status}
                          </Badge>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {/* Notes Section */}
              {(
                <div className="space-y-2">
                  <label htmlFor="action-notes" className="text-sm font-medium text-muted-foreground">Notes (Optional)</label>
                  <Textarea
                    id="action-notes"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Add notes for this action..."
                    className="min-h-[100px]"
                  />
                </div>
              )}

              {/* Action Buttons */}
              {(
                <div className="space-y-3 pt-2">
                  {(job.status === 'created' || job.status === 'paused') && (
                    <>
                    <Button
                      onClick={() => handleAction('start')}
                      disabled={isActionLoading}
                      className="w-full bg-info hover:bg-info/90"
                      size="lg"
                    >
                      {isActionLoading ? (
                        <Loader2 className="animate-spin mr-2" size={20} />
                      ) : (
                        <Play size={20} className="mr-2" />
                      )}
                      {job.status === 'paused' ? 'Resume job' : 'Start job'}
                    </Button>
                    </>
                  )}

                  {job.status === 'in_progress' && (
                    <>
                      <Button
                        onClick={() => handleAction('pause')}
                        disabled={isActionLoading}
                        variant="outline"
                        className="w-full border-warning/30 text-warning hover:bg-warning/10"
                        size="lg"
                      >
                        <Pause size={20} className="mr-2" />
                        Pause job
                      </Button>
                      <Button
                        onClick={() => handleAction('finish')}
                        disabled={isActionLoading}
                        className="w-full bg-success hover:bg-success/90"
                        size="lg"
                      >
                        {isActionLoading ? (
                          <Loader2 className="animate-spin mr-2" size={20} />
                        ) : (
                          <CheckCircle size={20} className="mr-2" />
                        )}
                        Mark as done
                      </Button>
                    </>
                  )}
                </div>
              )}
            </TabsContent>

            <TabsContent value="checklists" className="flex-1 p-0 overflow-hidden flex flex-col min-h-0">
              <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
                {loadingChecklists ? (
                  <div className="text-center py-8 text-muted-foreground">Loading checklists...</div>
                ) : checklists.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground">No checklists assigned to this job.</div>
                ) : (
                  <div className="space-y-6 pb-6">
                    {checklists.map((checklist) => (
                      <div key={checklist.id} className="border rounded-lg overflow-hidden bg-card shadow-sm">
                        <div className="bg-muted/40 px-4 py-3 border-b flex flex-col">
                          <h4 className="font-semibold text-foreground flex items-center gap-2">
                            <FileText size={16} className="text-info" />
                            {checklist.name}
                          </h4>
                          {checklist.description && (
                            <p className="text-xs text-muted-foreground mt-1 pl-6">{checklist.description}</p>
                          )}
                          {checklist.document_link && (
                            <a
                              href={checklist.document_link}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="mt-2 flex w-fit items-center gap-1 pl-6 text-xs font-semibold text-info hover:underline"
                            >
                              <FileText size={12} /> View completed checklist
                            </a>
                          )}
                          <div className="mt-2 flex flex-wrap items-center gap-2 pl-6">
                            {/* Export is for every checklist; the workbook controls are ISM-only. */}
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={!!checklistBusy[checklist.id]}
                              onClick={() => handleChecklistExport(checklist)}
                            >
                              {checklistBusy[checklist.id] === 'export' ? (
                                <Loader2 size={14} className="mr-1 animate-spin" />
                              ) : (
                                <Download size={14} className="mr-1" />
                              )}
                              Export PDF
                            </Button>
                            {checklist.template_available && (
                              <>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={!!checklistBusy[checklist.id]}
                                onClick={() => handleChecklistTemplateDownload(checklist)}
                              >
                                {checklistBusy[checklist.id] === 'download' ? (
                                  <Loader2 size={14} className="mr-1 animate-spin" />
                                ) : (
                                  <FileText size={14} className="mr-1" />
                                )}
                                Download blank workbook
                              </Button>
                              </>
                            )}
                              <label htmlFor={`checklist-upload-${checklist.id}`} className="inline-flex">
                                <input
                                  id={`checklist-upload-${checklist.id}`}
                                  type="file"
                                  accept=".xlsx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                                  className="sr-only"
                                  disabled={!!checklistBusy[checklist.id]}
                                  onChange={(e) => handleChecklistDocumentUpload(e, checklist)}
                                />
                                <span
                                  className={`inline-flex h-8 cursor-pointer items-center rounded-md border px-3 text-sm font-medium hover:bg-accent ${
                                    checklistBusy[checklist.id] ? 'pointer-events-none opacity-50' : ''
                                  }`}
                                >
                                  {checklistBusy[checklist.id] === 'upload' ? (
                                    <Loader2 size={14} className="mr-1 animate-spin" />
                                  ) : (
                                    <Upload size={14} className="mr-1" />
                                  )}
                                  Upload completed PDF
                                </span>
                              </label>
                            {checklist.completed_by_pdf && <span className="text-sm text-primary">Completed by uploaded PDF</span>}
                          </div>
                        </div>
                        <div className="divide-y">
                          {!checklist.completed_by_pdf && checklist.items.map((item) => {
                            const statusMeta = getItemStatusMeta(item);
                            const hasSubmission = Boolean(
                              item.status?.checked ||
                              item.status?.comment ||
                              item.status?.document_link ||
                              item.status?.admin_comment
                            );
                            const adminComment = adminComments[item.id] ?? item.status?.admin_comment ?? '';
                            const currentAction = itemActionLoading[item.id];

                            return (
                            <div key={item.id} className="px-4 py-3 hover:bg-muted/30 transition">
                              <div className="flex items-start gap-3">
                                <div className="mt-0.5 text-muted-foreground shrink-0">
                                  {item.status?.checked ? (
                                    <CheckSquare size={18} className="text-success" />
                                  ) : (
                                    <Square size={18} />
                                  )}
                                </div>
                                <div className="flex-1 space-y-2">
                                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                                    <p className={`text-sm ${item.status?.checked ? 'text-foreground font-medium' : 'text-foreground/80'}`}>
                                      {item.text}
                                    </p>

                                    <div className="flex shrink-0 items-center gap-2 sm:ml-2">
                                      <Badge variant={statusMeta.variant} className={statusMeta.className}>
                                        {statusMeta.icon}
                                        {statusMeta.label}
                                      </Badge>
                                    </div>
                                  </div>

                                  {item.status?.comment && (
                                    <div className="text-xs text-foreground/70 bg-warning/10 p-2 rounded border border-warning/30">
                                      <span className="font-medium text-warning">Installer note:</span> {item.status.comment}
                                    </div>
                                  )}
                                  {item.status?.document_link && (
                                    <div>
                                      <a
                                        href={item.status.document_link}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="text-xs text-info hover:underline flex items-center gap-1 w-fit"
                                      >
                                        <FileText size={12} /> View Attached Document
                                      </a>
                                    </div>
                                  )}

                                  {/* Site note — the installer's note field, fillable by the supervisor on site */}
                                  <div className="rounded-lg border bg-muted/30 p-4 space-y-2">
                                    <label
                                      htmlFor={`site-note-${item.id}`}
                                      className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
                                    >
                                      Site note
                                    </label>
                                    <Textarea
                                      id={`site-note-${item.id}`}
                                      value={siteNotes[item.id] ?? ''}
                                      onChange={(event) =>
                                        setSiteNotes((prev) => ({ ...prev, [item.id]: event.target.value }))
                                      }
                                      placeholder="What was observed or done on site. Required before the item can be marked complete."
                                      className="min-h-[64px]"
                                    />
                                    <div className="flex items-center gap-2">
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        disabled={!!siteNoteSaving[item.id]}
                                        onClick={() => handleSaveSiteNote(item)}
                                      >
                                        {siteNoteSaving[item.id] && <Loader2 className="mr-1 h-3 w-3 animate-spin" />}
                                        Save note
                                      </Button>
                                      <span className="text-xs text-muted-foreground">
                                        Saved as your note, signed “{supervisorName} (supervisor)”.
                                      </span>
                                    </div>
                                  </div>

                                  {/* Document Upload Section */}
                                  <div className="rounded-lg border border-dashed bg-muted/30 p-4 space-y-2">
                                    <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                      Upload Document
                                    </label>
                                    <div className="flex items-center gap-2">
                                      <label htmlFor={`doc-upload-${item.id}`} className="cursor-pointer">
                                        <Button
                                          type="button"
                                          variant="outline"
                                          size="sm"
                                          disabled={itemUploadLoading[item.id] || false}
                                          onClick={() => document.getElementById(`doc-upload-${item.id}`)?.click()}
                                          className="gap-2"
                                        >
                                          {itemUploadLoading[item.id] ? (
                                            <Loader2 className="h-3 w-3 animate-spin" />
                                          ) : (
                                            <Upload className="h-3 w-3" />
                                          )}
                                          Choose File
                                        </Button>
                                      </label>
                                      <input
                                        id={`doc-upload-${item.id}`}
                                        type="file"
                                        className="hidden"
                                        onChange={(e) => handleDocumentUpload(e, item)}
                                        disabled={itemUploadLoading[item.id] || false}
                                        accept=".pdf,.jpg,.jpeg,.png,.docx,.doc"
                                      />
                                      {(item.status?.document_link || itemDocuments[item.id]) && (
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          size="sm"
                                          onClick={() => handleRemoveDocument(item)}
                                          aria-label="Remove document"
                                          disabled={itemUploadLoading[item.id] || false}
                                          className="h-8 w-8 p-0"
                                        >
                                          <Trash2 className="h-3 w-3" />
                                        </Button>
                                      )}
                                    </div>
                                  </div>

                                  {hasSubmission && (
                                    <div className="space-y-3 rounded-lg border bg-muted/30 p-4">
                                      <div className="space-y-1">
                                        <label
                                          htmlFor={`admin-comment-${item.id}`}
                                          className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
                                        >
                                          Admin Comment
                                        </label>
                                        <Textarea
                                          id={`admin-comment-${item.id}`}
                                          value={adminComment}
                                          onChange={(event) =>
                                            setAdminComments((prev) => ({
                                              ...prev,
                                              [item.id]: event.target.value,
                                            }))
                                          }
                                          placeholder="Tell the installer what to fix before resubmitting."
                                          className="min-h-[84px]"
                                        />
                                      </div>

                                      <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap">
                                        <Button
                                          onClick={() => handleReviewAction(item, 'approve')}
                                          size="sm"
                                          className="bg-success hover:bg-success/90"
                                          disabled={!!currentAction}
                                        >
                                          {currentAction === 'approve' ? (
                                            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                                          ) : (
                                            <CheckCircle className="mr-2 h-4 w-4" />
                                          )}
                                          Approve
                                        </Button>
                                        <Button
                                          onClick={() => handleReviewAction(item, 'reject')}
                                          size="sm"
                                          variant="destructive"
                                          disabled={!!currentAction}
                                        >
                                          {currentAction === 'reject' ? (
                                            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                                          ) : (
                                            <XCircle className="mr-2 h-4 w-4" />
                                          )}
                                          Reject
                                        </Button>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              </div>
                            </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

              </div>
            </TabsContent>
          </Tabs>
        </div>
      </DialogContent>
      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.title}</AlertDialogTitle>
            <AlertDialogDescription>{confirm?.text}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Go back</AlertDialogCancel>
            <AlertDialogAction onClick={() => { confirm?.run(); setConfirm(null); }}>{confirm?.action}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {closeOpen && <CloseJobDialog job={job} onClose={() => setCloseOpen(false)} onSuccess={() => { setCloseOpen(false); onSuccess(); }} />}
      {createGrnOpen && (
        <CreateGRNModal
          open
          lockedJobId={job.id}
          defaultSourceDoc={job.sales_order || ''}
          onClose={() => {
            setCreateGrnOpen(false);
            refetchGrns();
          }}
        />
      )}
    </Dialog>
  );
};

export default JobActionsModal;
