import { lazy, Suspense, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  ExternalLink,
  FileText,
  MapPin,
  UserRound,
  XCircle,
} from "lucide-react";

import { attendanceAPI, authAPI } from "@/api/services";
import JobActionsModal from "@/components/JobActionsModal";
import CloseJobDialog from "@/components/CloseJobDialog";
import StartJobButton from "@/components/StartJobButton";
import { StatusBadge } from "@/components/StatusBadge";
import { formatDate, installerLabel, jobStatusLabel, jobTypeLabel, needsDailyStart } from "@/lib/jobStatus";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { useJobChecklists } from "@/hooks/useChecklists";
import { useJob, useJobAction } from "@/hooks/useJobs";

const JobFormModal = lazy(() => import("@/components/JobFormModal"));

function ReopenJobDialog({ jobId, onClose }: { jobId: number; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const { mutate, isPending } = useJobAction();
  const tooShort = reason.trim().length < 3;
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !isPending) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reopen this job?</DialogTitle>
          <DialogDescription>The job goes back to in progress and the installer can work on it again. The reason is saved in its history.</DialogDescription>
        </DialogHeader>
        <Label htmlFor="reopen-reason">Why is it being reopened?</Label>
        <Textarea id="reopen-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={isPending}>Cancel</Button>
          <Button disabled={tooShort || isPending} onClick={() => mutate({ id: jobId, action: "reopen", notes: reason.trim() }, { onSuccess: onClose })}>
            {isPending ? "Reopening…" : "Reopen job"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function JobWorkspace() {
  const [editing, setEditing] = useState(useSearchParams()[0].get("choose") === "installer");
  const [editStep, setEditStep] = useState<"people" | undefined>(editing ? "people" : undefined);
  const [closing, setClosing] = useState(false);
  const [reopening, setReopening] = useState(false);
  const jobId = Number(useParams().jobId);
  const [modalTab, setModalTab] = useState<"actions" | "checklists" | null>(null);
  const { data: job, isLoading, isError, refetch: refetchJob } = useJob(jobId);
  const { data: checklists = [], isLoading: checklistsLoading, isError: checklistsError, refetch: refetchChecklists } = useJobChecklists(jobId);
  const { data: attendance, isLoading: attendanceLoading, isError: attendanceError, refetch: refetchAttendance } = useQuery({
    queryKey: ["attendance", "job", jobId],
    queryFn: () => attendanceAPI.getAll({ job_id: jobId, limit: 100 }),
    enabled: Number.isInteger(jobId) && jobId > 0,
  });
  const { data: user } = useQuery({
    queryKey: ["auth", "user"],
    queryFn: authAPI.getCurrentUser,
    staleTime: 5 * 60 * 1000,
  });

  if (isLoading) return <Skeleton className="mx-auto h-[520px] w-full max-w-6xl" />;
  if (isError || !job) {
    return (
      <Card className="mx-auto max-w-xl"><CardContent className="space-y-4 py-12 text-center" role="alert">
        <p className="font-semibold">This job could not be loaded.</p>
        <p className="text-sm text-muted-foreground">Check your internet connection, then try again. If it keeps failing, the job may have been deleted.</p>
        <div className="flex justify-center gap-2">
          <Button onClick={() => refetchJob()}>Try again</Button>
          <Button asChild variant="outline"><Link to="/dashboard/jobs">Back to jobs</Link></Button>
        </div>
      </CardContent></Card>
    );
  }

  const reports = (attendance?.records || []).filter(
    (record) => record.attendance_type === "check_out" && record.report_document_url,
  );
  const missingReports = attendance?.missing_reports || [];
  const allChecklistsApproved = checklists.length > 0 && checklists.every((c) => c.items.length > 0 && c.items.every((item) => item.status?.review_status === "approved"));
  const isManager = Boolean(user?.is_superadmin || user?.is_dev || user?.is_city_ops);
  const startRequirements = [
    { label: "A supervisor is assigned", met: Boolean(job.user_id || job.admin_assigned) },
    { label: "An installer is assigned", met: Boolean(job.assigned_ip_id || job.installer_rostered || job.supervisor_rostered) },
    { label: "A rate is set", met: job.rate != null || Boolean(job.job_rate_id) },
    { label: "A checklist is attached", met: checklists.length > 0 },
  ];
  const canOpenStart = ["created", "paused"].includes(job.status);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const scheduleDate = job.start_date && today < job.start_date ? job.start_date
    : job.delivery_date && today > job.delivery_date ? job.delivery_date : today;
  const scheduleParams = new URLSearchParams({ job: String(job.id), date_from: scheduleDate });
  const supervisorId = job.admin_assigned || job.user_id;
  if (supervisorId) scheduleParams.set("admin_id", String(supervisorId));
  const documents = [
    { label: "Handover document", url: job.handover_document_link },
    { label: "Quality issues report (NCR)", url: job.ncr_document_link },
    { label: "Project report", url: job.project_report_document_link },
  ];
  const handleSuccess = async () => {
    setModalTab(null);
    setEditing(false);
    await Promise.all([refetchJob(), refetchChecklists(), refetchAttendance()]);
  };

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <Button asChild variant="ghost" className="w-fit px-0 hover:bg-transparent">
        <Link to="/dashboard/jobs"><ArrowLeft className="mr-2 size-4" />Back to jobs</Link>
      </Button>

      <section className="grid overflow-hidden rounded-xl border bg-card lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="p-5 sm:p-7">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={jobStatusLabel(job).tone}>{jobStatusLabel(job).label}</StatusBadge>
            <Badge variant="outline" className="font-mono tabular-nums">#{job.id}</Badge>
          </div>
          <h1 className="mt-4 text-3xl font-semibold tracking-tight sm:text-4xl">{job.name || "Untitled job"}</h1>
          <p className="mt-2 text-sm text-muted-foreground">{job.type ? jobTypeLabel(job.type) : "Kind of job not set"}</p>
          <div className="mt-5 flex flex-wrap gap-x-5 gap-y-2 text-sm text-muted-foreground">
            <span className="inline-flex items-center gap-1.5"><MapPin className="size-4" />{job.city || "No city yet"}</span>
            <span className="inline-flex items-center gap-1.5"><UserRound className="size-4" />{installerLabel(job)}</span>
            <span className="inline-flex items-center gap-1.5"><CalendarDays className="size-4" />{job.start_date ? formatDate(job.start_date) : "No start date yet"}{job.delivery_date && ` → ${formatDate(job.delivery_date)}`}</span>
            {job.man_days != null && <span>Worker days: {job.man_days}</span>}
          </div>
          {job.drawing_document_link ? (
            <Button asChild variant="outline" className="mt-5 w-fit">
              <a href={job.drawing_document_link} target="_blank" rel="noreferrer">
                <FileText className="mr-2 size-4" />Open the drawing<ExternalLink className="ml-2 size-3.5" />
              </a>
            </Button>
          ) : null}
        </div>
        <div className="border-t bg-muted/25 p-5 lg:border-l lg:border-t-0">
          <h2 className="text-lg font-semibold">{canOpenStart ? (job.status === "paused" ? "Ready to resume?" : "Ready to start?") : job.status === "in_progress" ? "Work is going on" : job.status === "pending_approval" ? "Waiting for approval" : job.status === "creation_rejected" ? "This job was rejected" : "This job is done"}</h2>
          {canOpenStart ? (
            <>
              {checklistsLoading ? <p className="mt-4 text-sm text-muted-foreground">Checking start requirements…</p> : checklistsError ? (
                <div className="mt-4 space-y-2"><p role="alert" className="text-sm text-destructive">We could not check what is needed to start. Press Try again.</p><Button variant="outline" onClick={() => refetchChecklists()}>Try again</Button></div>
              ) : (
                <div className="mt-4 space-y-2">
                  {startRequirements.map((item) => (
                    <p key={item.label} className="flex items-center gap-2 text-sm">
                      {item.met ? <CheckCircle2 className="size-4 text-success" /> : <XCircle className="size-4 text-destructive" />}
                      <span>{item.label}</span>
                    </p>
                  ))}
                </div>
              )}
              {/* Always offered; if something is missing it asks for just that. */}
              <StartJobButton job={job} size="lg" className="mt-5 w-full" onChanged={handleSuccess} />
              {/* D4: a paused job can still be closed. */}
              {job.status === "paused" && <Button className="mt-2 w-full" variant="outline" onClick={() => setClosing(true)}><CheckCircle2 className="mr-2 size-4" />Mark as done</Button>}
              {job.type === "grn" && <Button className="mt-2 w-full" variant="outline" onClick={() => setModalTab("actions")}>Materials received</Button>}
            </>
          ) : job.status === "in_progress" ? (
            <>
              {needsDailyStart(job) && <StartJobButton job={job} size="lg" className="mt-5 w-full" onChanged={handleSuccess} />}
              <p className="mt-3 text-sm text-muted-foreground">Check the installer's checklist photos. When everything is approved, mark the job as done.</p>
              {/* The main button follows the stage: checking checklists first, closing once they are approved. */}
              <Button className="mt-5 w-full" size="lg" variant={allChecklistsApproved ? "default" : "outline"} onClick={() => setClosing(true)}><CheckCircle2 className="mr-2 size-4" />Mark as done</Button>
              <Button className="mt-2 w-full" size="lg" variant={allChecklistsApproved ? "outline" : "default"} onClick={() => setModalTab("checklists")}>Check the checklists</Button>
              <Button className="mt-2 w-full" variant="outline" onClick={() => setModalTab("actions")}>{job.type === "grn" ? "Pause or add materials received" : "Pause this job"}</Button>
            </>
          ) : job.status === "pending_approval" ? (
            <>
              <p className="mt-3 text-sm text-muted-foreground">A manager has to approve this job before work can start.</p>
              {isManager && <Button asChild className="mt-5 w-full"><Link to="/dashboard/jobs#job-approvals">Go to approvals</Link></Button>}
            </>
          ) : job.status === "creation_rejected" ? (
            <>
              <p className="mt-3 text-sm text-muted-foreground">{job.rejection_reason ? `Reason: ${job.rejection_reason}` : "The manager gave no reason."}</p>
              {!isManager && <Button className="mt-5 w-full" onClick={() => setEditing(true)}>Edit and send again</Button>}
              <Button asChild className="mt-2 w-full" variant="outline"><Link to={`/dashboard/jobs/${job.id}/history`}>See history</Link></Button>
            </>
          ) : (
            <>
              <p className="mt-3 text-sm text-muted-foreground">This job is done. You can open its reports and documents below.</p>
              {job.type === "grn" && <Button className="mt-5 w-full" variant="outline" onClick={() => setModalTab("actions")}>Materials received</Button>}
              {(user?.is_superadmin || user?.is_dev) && job.status === "completed" && <Button className="mt-2 w-full" variant="outline" onClick={() => setReopening(true)}>Reopen job</Button>}
            </>
          )}
        </div>
      </section>

      <Card>
        <CardContent className="space-y-1 divide-y">
          <details className="group py-2" open={checklistsError || undefined}>
            <summary className="flex cursor-pointer items-center justify-between gap-3 py-2 font-semibold">
              <span className="flex items-center gap-2"><ClipboardCheck className="size-5 text-primary" />Checklists</span>
              <span className="text-sm font-normal text-muted-foreground">{checklistsLoading ? "Loading…" : checklistsError ? "Could not load" : checklists.length ? `${checklists.filter((c) => c.items.length && c.items.every((item) => item.status?.review_status === "approved")).length} of ${checklists.length} fully approved` : "None attached"}</span>
            </summary>
            <div className="space-y-3 pt-2">
              {checklistsLoading ? <Skeleton className="h-24 w-full" /> : checklistsError ? (
                <div role="alert" className="space-y-2"><p className="text-sm text-destructive">The checklists could not be loaded.</p><Button variant="outline" onClick={() => refetchChecklists()}>Try again</Button></div>
              ) : checklists.length ? (
                <>
                  <div className="divide-y rounded-lg border">
                    {checklists.map((checklist) => {
                      const approved = checklist.items.filter((item) => item.status?.review_status === "approved").length;
                      return (
                        <div key={checklist.id} className="flex items-center justify-between gap-4 p-4">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold">{checklist.name}</p>
                            <p className="mt-1 text-xs text-muted-foreground">{approved} of {checklist.items.length} items approved</p>
                          </div>
                          <Badge variant={approved === checklist.items.length && checklist.items.length ? "secondary" : "outline"}>{approved}/{checklist.items.length}</Badge>
                        </div>
                      );
                    })}
                  </div>
                  <Button size="sm" variant="outline" onClick={() => setModalTab("checklists")}>Check the checklists</Button>
                </>
              ) : <p className="rounded-lg border border-dashed p-6 text-center text-sm text-destructive">No checklist is attached to this job. Attach one before starting.</p>}
            </div>
          </details>

          <details className="group py-2" open={attendanceError || undefined}>
            <summary className="flex cursor-pointer items-center justify-between gap-3 py-2 font-semibold">
              <span className="flex items-center gap-2"><FileText className="size-5 text-primary" />Daily reports</span>
              <span className="text-sm font-normal text-muted-foreground">{attendanceLoading ? "Loading…" : attendanceError ? "Could not load" : `${reports.length} filed${missingReports.length ? `, ${missingReports.length} without a report` : ""}`}</span>
            </summary>
            <div className="space-y-3 pt-2">
              {attendanceLoading ? <Skeleton className="h-24 w-full" /> : attendanceError ? (
                <div role="alert" className="space-y-2"><p className="text-sm text-destructive">The daily reports could not be loaded.</p><Button variant="outline" onClick={() => refetchAttendance()}>Try again</Button></div>
              ) : reports.length ? (
                <div className="divide-y rounded-lg border">
                  {reports.map((report) => (
                    <a key={report.id} href={report.report_document_url!} target="_blank" rel="noreferrer" className="flex items-center justify-between gap-3 p-4 text-sm transition-colors hover:bg-muted/40">
                      <span><span className="block font-semibold">{formatDate(report.recorded_at)}</span><span className="text-xs text-muted-foreground">Filed by {report.phone}</span></span>
                      <ExternalLink className="size-4 text-primary" />
                    </a>
                  ))}
                </div>
              ) : <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">No daily report has been filed yet. The installer can file one when checking out.</p>}
              {missingReports.length ? <p className="text-sm text-muted-foreground">{missingReports.length === 1 ? "1 work day has no report." : `${missingReports.length} work days have no report.`} Reports are optional.</p> : null}
            </div>
          </details>

          <details className="group py-2">
            <summary className="flex cursor-pointer items-center py-2 font-semibold">More: work plan, history, documents</summary>
            <div className="flex flex-wrap gap-2 pt-2">
              <Button variant="outline" onClick={() => setEditing(true)}>Change details</Button>
              <Button asChild variant="outline"><Link to={`/dashboard/roster?${scheduleParams}`}>See work plan</Link></Button>
              <Button asChild variant="outline"><Link to={`/dashboard/jobs/${job.id}/history`}>See history</Link></Button>
              <Button asChild variant="outline"><Link to={`/dashboard/document-automation?job=${job.id}`}>Create a report</Link></Button>
              {documents.filter((document) => document.url).map((document) => <Button key={document.label} asChild variant="outline">
                <a href={document.url!} download target="_blank" rel="noreferrer"><FileText className="mr-2 size-4" />Download {document.label}</a>
              </Button>)}
            </div>
          </details>
        </CardContent>
      </Card>

      {editing && <Suspense fallback={<p role="status">Opening job form…</p>}><JobFormModal job={job} initialStep={editStep} onClose={() => { setEditing(false); setEditStep(undefined); }} onSuccess={handleSuccess} isSuperadmin={Boolean((user?.is_superadmin || user?.is_dev || user?.is_city_ops))} /></Suspense>}

      {reopening && <ReopenJobDialog jobId={job.id!} onClose={() => setReopening(false)} />}
      {closing && <CloseJobDialog job={job} onClose={() => setClosing(false)} onSuccess={() => { setClosing(false); void handleSuccess(); }} />}

      {modalTab ? (
        <JobActionsModal
          job={job}
          initialTab={modalTab}
          onClose={() => setModalTab(null)}
          onSuccess={handleSuccess}
        />
      ) : null}
    </div>
  );
}
