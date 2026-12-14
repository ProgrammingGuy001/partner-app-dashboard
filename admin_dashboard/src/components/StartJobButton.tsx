import { lazy, Suspense, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, Play, XCircle } from "lucide-react";
import { authAPI, checklistAPI, type Job } from "@/api/services";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useJobChecklists } from "@/hooks/useChecklists";
import { useJobAction } from "@/hooks/useJobs";
import type { JobFormStep } from "@/components/JobFormModal";

const JobFormModal = lazy(() => import("@/components/JobFormModal"));

type Need = { label: string; met: boolean; fix: { text: string; step?: JobFormStep; to?: string } };

// What a job needs before it can start. Mirrors the checks the job page has always shown.
function startNeeds(job: Job, checklistCount: number): Need[] {
  return [
    { label: "A supervisor is assigned", met: Boolean(job.user_id || job.admin_assigned), fix: { text: "Choose supervisor", step: "people" } },
    { label: "An installer is assigned", met: Boolean(job.assigned_ip_id || job.installer_rostered || job.supervisor_rostered), fix: { text: "Choose installer", step: "people" } },
    { label: "A rate is set", met: job.rate != null || Boolean(job.job_rate_id), fix: { text: "Add rate", step: "work" } },
    { label: "A checklist is attached", met: checklistCount > 0, fix: { text: "Set checklists", to: "/dashboard/mappings" } },
  ];
}

/**
 * "Start job" (or "Resume job") that is always offered. If something is missing it asks
 * only for that, lets the admin fix it in place, then starts the job from the same dialog.
 */
export default function StartJobButton({ job, onChanged, size = "default", className }: {
  job: Job;
  onChanged?: () => void | Promise<unknown>;
  size?: "sm" | "default" | "lg";
  className?: string;
}) {
  const queryClient = useQueryClient();
  const action = useJobAction();
  const [checking, setChecking] = useState(false);
  const [open, setOpen] = useState(false);
  const [editStep, setEditStep] = useState<JobFormStep | null>(null);
  const checklists = useJobChecklists(open ? job.id : undefined);
  const { data: user } = useQuery({ queryKey: ["auth", "user"], queryFn: authAPI.getCurrentUser, staleTime: 5 * 60 * 1000 });
  const verb = job.status === "in_progress" ? "Start today" : job.status === "paused" ? "Resume job" : "Start job";

  const start = async () => {
    await action.mutateAsync({ id: job.id!, action: "start" });
    setOpen(false);
    await onChanged?.();
  };

  const onClick = async () => {
    if (job.status === "in_progress") return start().catch(() => {});
    setChecking(true);
    let ready = false;
    try {
      const list = await queryClient.fetchQuery({
        queryKey: ["checklists", "job", job.id],
        queryFn: () => checklistAPI.getJobChecklistsStatus(job.id!),
      });
      ready = startNeeds(job, list.length).every((need) => need.met);
    } catch {
      // The check failed: the dialog shows it with Try again.
    } finally {
      setChecking(false);
    }
    // A failed start shows its own toast from useJobAction.
    if (ready) await start().catch(() => {});
    else setOpen(true);
  };

  const needs = startNeeds(job, checklists.data?.length ?? 0);
  const ready = !checklists.isLoading && !checklists.isError && needs.every((need) => need.met);

  // Dialogs render in a portal, but React still bubbles their clicks to this element's
  // parents (for example a clickable table row), so stop them here.
  return (
    <span className="contents" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <Button size={size} className={className} disabled={checking || action.isPending} onClick={() => void onClick()}>
        {checking || action.isPending ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}{verb}
      </Button>

      <Dialog open={open && !editStep} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Before {job.name || "this job"} can start</DialogTitle>
            <DialogDescription>Fix what is missing below, then start the job from here.</DialogDescription>
          </DialogHeader>
          {checklists.isLoading ? (
            <p className="text-sm text-muted-foreground">Checking what is needed…</p>
          ) : checklists.isError ? (
            <div className="space-y-2">
              <p role="alert" className="text-sm text-destructive">We could not check what is needed to start.</p>
              <Button variant="outline" onClick={() => void checklists.refetch()}>Try again</Button>
            </div>
          ) : (
            <ul className="space-y-2">
              {needs.map((need) => (
                <li key={need.label} className="flex items-center gap-2 text-sm">
                  {need.met ? <CheckCircle2 className="size-4 text-success" /> : <XCircle className="size-4 text-destructive" />}
                  <span className="flex-1">{need.label}</span>
                  {!need.met && (need.fix.to
                    ? <Button asChild size="sm" variant="outline"><Link to={need.fix.to}>{need.fix.text}</Link></Button>
                    : <Button size="sm" variant="outline" onClick={() => setEditStep(need.fix.step!)}>{need.fix.text}</Button>)}
                </li>
              ))}
            </ul>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Not now</Button>
            <Button disabled={!ready || action.isPending} onClick={() => void start().catch(() => {})}>
              <Play className="size-4" />{verb}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {editStep && (
        <Suspense fallback={null}>
          <JobFormModal
            job={job}
            initialStep={editStep}
            isSuperadmin={Boolean(user?.is_superadmin || user?.is_dev || user?.is_city_ops)}
            onClose={() => setEditStep(null)}
            onSuccess={async () => { setEditStep(null); await Promise.all([onChanged?.(), checklists.refetch()]); }}
          />
        </Suspense>
      )}
    </span>
  );
}
