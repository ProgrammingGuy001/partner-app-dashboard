import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { closestCenter, DndContext, DragOverlay, type DragEndEvent, useDraggable, useDroppable } from "@dnd-kit/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight, ChevronLeft, ChevronRight, Clock3, Download, GripVertical, Trash2, Users } from "lucide-react";
import { toast } from "sonner";

import { authAPI, rosterAPI, type RosterEntry, type RosterJob, type RosterSlot } from "@/api/services";
import { Badge } from "@/components/ui/badge";
import { StatusBadge, type Status } from "@/components/StatusBadge";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getApiErrorMessage } from "@/lib/apiError";

const toIso = (value: Date) => {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};
const fromIso = (value: string) => new Date(`${value}T00:00:00`);
// The roster's day boundary is the API's, not the browser's. en-CA renders YYYY-MM-DD.
const todayIst = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const addDays = (value: string, days: number) => {
  const date = fromIso(value);
  date.setDate(date.getDate() + days);
  return toIso(date);
};
const formatDay = (value: string) => fromIso(value).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
// Roster day states share the app's status tones (see StatusBadge), and the same
// wording the partner apps show, so a supervisor and an installer describe a day identically.
const ROSTER_STATUS_TONE: Record<string, Status> = {
  scheduled: "info",
  blocked: "neutral",
  check_in_open: "warning",
  checked_in: "info",
  report_due: "warning",
  completed: "success",
  missed: "danger",
  auto_closed: "neutral",
};

const ROSTER_STATUS_LABEL: Record<string, string> = {
  scheduled: "Scheduled",
  blocked: "Not started",
  check_in_open: "Check-in open",
  checked_in: "On site",
  report_due: "Report due",
  completed: "Done",
  missed: "Missed",
  auto_closed: "Auto closed",
};
const activeJobStatuses = new Set(["created", "in_progress", "paused"]);
type DragItem = { kind: "ip" | "supervisor"; id: number; name: string; sub: string };

function DraggablePerson({ item }: { item: DragItem }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: `${item.kind}-${item.id}`, data: item });
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      {...attributes}
      aria-label={`Drag ${item.name} onto a slot`}
      className={`flex touch-none items-center gap-2 rounded-md border bg-background p-3 text-left transition-[border-color,opacity] ease-out hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${isDragging ? "cursor-grabbing opacity-40" : "cursor-grab"}`}
    >
      <GripVertical className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">{item.name}</p>
        <p className="truncate text-xs text-muted-foreground">{item.sub}</p>
      </div>
    </div>
  );
}

function RosterSlot({
  job,
  day,
  slot,
  entry,
  visit,
  disabled,
  removing,
  ips,
  onAssign,
  onRemove,
  onRemoveVisit,
}: {
  job: RosterJob;
  day: string;
  slot: RosterSlot;
  entry?: RosterEntry;
  visit?: { id: number; name: string };
  disabled: boolean;
  removing: boolean;
  ips: { id: number; name: string; phone_number: string }[];
  onAssign: (ipId: number, jobId: number, day: string, slotNumber: number, entryId?: number) => void;
  onRemove: (entry: RosterEntry) => void;
  onRemoveVisit: (id: number) => void;
}) {
  const [confirmRemove, setConfirmRemove] = useState(false);
  const { setNodeRef, isOver } = useDroppable({
    id: `job-${job.id}-${day}-${slot.slot_number}`,
    data: { jobId: job.id, jobName: job.name, day, slotNumber: slot.slot_number, entryId: entry?.id },
    disabled,
  });
  return (
    <div
      ref={setNodeRef}
      className={`min-h-24 rounded-md border p-2 transition-[border-color,background-color] ease-out ${isOver ? "border-primary bg-primary/10" : entry ? "bg-background" : disabled ? "border-transparent bg-muted/30" : "border-dashed bg-background/60"}`}
    >
      <div className="mb-2 flex items-center justify-between text-xs text-muted-foreground">
        <span className="font-medium">Slot {slot.slot_number}</span>
        <span>{entry ? `${entry.slot_start}–${entry.slot_end}` : `${slot.start_time}–${slot.end_time}`}</span>
      </div>
      {entry ? (
        <div className="space-y-2 border-l-2 border-primary pl-2">
          <div>
            <p className="line-clamp-2 font-medium">{entry.ip.name}</p>
            <p className={`mt-0.5 flex items-center gap-1 text-xs ${isOver ? "font-semibold text-primary" : "text-muted-foreground"}`}>
              <ArrowLeftRight className="size-3" /> {isOver ? "Release to swap" : entry.is_job_default ? "Job's usual installer" : "Chosen for this day"}
            </p>
          </div>
          {!disabled ? <InstallerPicker ips={ips} placeholder="Change installer" onPick={(ipId) => onAssign(ipId, job.id, day, slot.slot_number, entry.id)} /> : null}
          <div className="flex items-center justify-between gap-1">
            <StatusBadge status={ROSTER_STATUS_TONE[entry.status] || "neutral"} className="text-xs">{ROSTER_STATUS_LABEL[entry.status] || entry.status.replaceAll("_", " ")}</StatusBadge>
            <Button variant="ghost" size="icon" className="size-7" aria-label={`Remove ${entry.ip.name}`} onClick={() => setConfirmRemove(true)} disabled={removing}><Trash2 className="size-3.5" /></Button>
          </div>
        </div>
      ) : (
        disabled ? (
          <div className="flex min-h-12 items-center justify-center rounded text-xs text-muted-foreground">Unavailable</div>
        ) : (
          <div className="space-y-1">
            <InstallerPicker ips={ips} placeholder={isOver ? "Release to assign" : "Choose installer"} onPick={(ipId) => onAssign(ipId, job.id, day, slot.slot_number)} />
            <p className="text-center text-xs text-muted-foreground">or drag a name here</p>
          </div>
        )
      )}
      {visit ? (
        <div className="mt-2 flex items-center justify-between gap-1 border-t pt-1 text-xs">
          <span className="truncate">Supervisor: {visit.name}</span>
          <Button variant="ghost" size="icon" className="size-7" aria-label={`Remove supervisor ${visit.name}`} onClick={() => onRemoveVisit(visit.id)} disabled={removing || day < todayIst()}><Trash2 className="size-3.5" /></Button>
        </div>
      ) : null}
      {entry ? (
        <AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove {entry.ip.name} from this slot?</AlertDialogTitle>
              <AlertDialogDescription>
                {entry.ip.name} will no longer be scheduled for {job.name} on {formatDay(day)}, slot {slot.slot_number}. You can assign someone else afterwards.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep {entry.ip.name}</AlertDialogCancel>
              <AlertDialogAction onClick={() => onRemove(entry)}>Remove</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </div>
  );
}

function InstallerPicker({ ips, placeholder, onPick }: { ips: { id: number; name: string; phone_number: string }[]; placeholder: string; onPick: (ipId: number) => void }) {
  return (
    <Select value="" onValueChange={(value) => onPick(Number(value))}>
      <SelectTrigger size="sm" className="w-full" aria-label={placeholder}><SelectValue placeholder={placeholder} /></SelectTrigger>
      <SelectContent>
        {ips.length ? ips.map((ipUser) => <SelectItem key={ipUser.id} value={String(ipUser.id)}>{ipUser.name}</SelectItem>) : <p className="p-2 text-sm text-muted-foreground">No installers are mapped yet.</p>}
      </SelectContent>
    </Select>
  );
}

function SlotEditor({ slot }: { slot: RosterSlot }) {
  const queryClient = useQueryClient();
  const [start, setStart] = useState(slot.start_time);
  const [end, setEnd] = useState(slot.end_time);
  useEffect(() => {
    setStart(slot.start_time);
    setEnd(slot.end_time);
  }, [slot]);
  const update = useMutation({
    mutationFn: () => rosterAPI.updateSlot(slot.slot_number, { start_time: start, end_time: end }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["roster"] });
      toast.success(`Slot ${slot.slot_number} hours updated`);
    },
    onError: (error) => toast.error(getApiErrorMessage(error, "Could not update slot hours")),
  });
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div className="space-y-1">
        <label className="text-xs text-muted-foreground">Slot {slot.slot_number} starts</label>
        <Input type="time" value={start} onChange={(event) => setStart(event.target.value)} className="w-32" />
      </div>
      <div className="space-y-1">
        <label className="text-xs text-muted-foreground">Ends</label>
        <Input type="time" value={end} onChange={(event) => setEnd(event.target.value)} className="w-32" />
      </div>
      <Button variant="outline" onClick={() => update.mutate()} disabled={update.isPending || !start || !end}>
        Save
      </Button>
    </div>
  );
}

export default function Roster() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const jobFilter = Number(searchParams.get("job")) || undefined;
  const [weekStart, setWeekStart] = useState(() => {
    const requested = searchParams.get("date_from") || "";
    return /^\d{4}-\d{2}-\d{2}$/.test(requested) && !Number.isNaN(fromIso(requested).getTime()) ? requested : todayIst();
  });
  const [supervisorId, setSupervisorId] = useState(() => String(Number(searchParams.get("admin_id")) || ""));
  const [dragged, setDragged] = useState<DragItem | null>(null);
  const weekEnd = addDays(weekStart, 6);
  const days = useMemo(() => Array.from({ length: 7 }, (_, index) => addDays(weekStart, index)), [weekStart]);
  const { data: user } = useQuery({ queryKey: ["auth", "user"], queryFn: authAPI.getCurrentUser });
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["roster", supervisorId, weekStart],
    queryFn: () => rosterAPI.get({ admin_id: supervisorId ? Number(supervisorId) : undefined, date_from: weekStart, date_to: weekEnd }),
  });
  const { data: visits, isError: visitsError, refetch: refetchVisits } = useQuery({
    queryKey: ["supervisor-roster", weekStart, weekEnd],
    queryFn: () => rosterAPI.getSupervisors({ date_from: weekStart, date_to: weekEnd }),
  });
  const activeSupervisorId = supervisorId || String(data?.selected_admin_id || "");
  const today = todayIst();
  const exportRoster = useMutation({
    mutationFn: () => rosterAPI.exportXlsx({ admin_id: activeSupervisorId ? Number(activeSupervisorId) : undefined, job_id: jobFilter, date_from: weekStart, date_to: weekEnd }),
    onError: (error) => toast.error(getApiErrorMessage(error, "The spreadsheet did not download. Check your connection and try again.")),
  });

  const create = useMutation({
    mutationFn: (payload: { job_id: number; ip_user_id: number; work_date: string; slot_number: 1 | 2 }) => rosterAPI.create(payload),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["roster"] }),
    onError: (error) => toast.error(getApiErrorMessage(error, "Could not assign the installer. Check your connection and try again.")),
  });
  const replace = useMutation({
    mutationFn: ({ entryId, ipUserId }: { entryId: number; ipUserId: number }) => rosterAPI.replace(entryId, ipUserId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["roster"] });
    },
    onError: (error) => toast.error(getApiErrorMessage(error, "Could not change the installer. Check your connection and try again.")),
  });
  const remove = useMutation({
    mutationFn: rosterAPI.remove,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["roster"] }),
    onError: (error) => toast.error(getApiErrorMessage(error, "Could not remove the installer. Check your connection and try again.")),
  });
  const createVisit = useMutation({
    mutationFn: rosterAPI.createSupervisor,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["supervisor-roster"] }),
    onError: (error) => toast.error(getApiErrorMessage(error, "Could not schedule the supervisor. Check your connection and try again.")),
  });
  const removeVisit = useMutation({
    mutationFn: rosterAPI.deleteSupervisor,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["supervisor-roster"] }),
    onError: (error) => toast.error(getApiErrorMessage(error, "Could not remove the supervisor. Check your connection and try again.")),
  });
  const jobSupervisor = (jobId: number) => visits?.jobs.find((job) => job.id === jobId)?.admin_assigned;
  const poolSupervisors = (visits?.supervisors || []).filter((supervisor) => !activeSupervisorId || String(supervisor.id) === activeSupervisorId);
  const findVisit = (jobId: number, day: string, slot: number) => {
    const visit = visits?.entries.find((entry) => entry.job_id === jobId && entry.work_date === day && entry.slot_number === slot);
    return visit && { id: visit.id, name: visits?.supervisors.find((supervisor) => supervisor.id === visit.supervisor_id)?.name || `Supervisor #${visit.supervisor_id}` };
  };

  const rosterJobs = (data?.jobs || []).filter((job) =>
    (!jobFilter || job.id === jobFilter) && (activeJobStatuses.has(job.status) || data?.entries.some((entry) => entry.job_id === job.id))
  );
  const findEntry = (jobId: number, day: string, slot: number) =>
    data?.entries.find((entry) => entry.job_id === jobId && entry.work_date === day && entry.slot_number === slot);
  const isUnavailable = (job: RosterJob, day: string) =>
    !activeJobStatuses.has(job.status) || day < today || Boolean(job.start_date && day < job.start_date) || Boolean(job.delivery_date && day > job.delivery_date);
  const assign = (ipId: number, jobId: number, day: string, slotNumber: number, entryId?: number) => {
    if (!data || create.isPending || replace.isPending) return;
    const ipName = data.ips.find((ipUser) => ipUser.id === ipId)?.name || "This installer";
    const jobName = data.jobs.find((job) => job.id === jobId)?.name || "the job";
    const where = `${jobName}, ${formatDay(day)}, slot ${slotNumber}`;
    const currentEntry = entryId ? data.entries.find((entry) => entry.id === entryId) : undefined;
    if (currentEntry?.ip_user_id === ipId) return;
    // Only the slot clashes: the same installer may hold both halves of one day on one
    // job, which is how a full-day job is rostered.
    const conflict = data.entries.some((entry) => entry.id !== entryId &&
      entry.work_date === day && entry.ip_user_id === ipId && entry.slot_number === slotNumber
    );
    if (conflict) {
      toast.error(`${ipName} already has a job in slot ${slotNumber} on ${formatDay(day)}. Pick someone else or another slot.`);
      return;
    }
    if (entryId) {
      replace.mutate({ entryId, ipUserId: ipId }, { onSuccess: () => toast.success(`${ipName} now covers ${where}${currentEntry ? ` instead of ${currentEntry.ip.name}` : ""}`) });
    } else {
      create.mutate({ job_id: jobId, ip_user_id: ipId, work_date: day, slot_number: slotNumber as 1 | 2 }, { onSuccess: () => toast.success(`${ipName} assigned to ${where}`) });
    }
  };
  const removeEntry = (entry: RosterEntry) =>
    remove.mutate(entry.id, { onSuccess: () => toast.success(`${entry.ip.name} removed from ${data?.jobs.find((job) => job.id === entry.job_id)?.name || "the job"}, ${formatDay(entry.work_date)}, slot ${entry.slot_number}`) });
  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    setDragged(null);
    if (!over || !data || createVisit.isPending) return;
    const item = active.data.current as DragItem | undefined;
    const jobId = over.data.current?.jobId as number | undefined;
    const day = over.data.current?.day as string | undefined;
    const slotNumber = over.data.current?.slotNumber as 1 | 2 | undefined;
    const entryId = over.data.current?.entryId as number | undefined;
    if (!item || !jobId || !day || !slotNumber) return;
    if (item.kind === "supervisor") {
      // ponytail: backend also enforces this; checked here only for a clearer message.
      if (jobSupervisor(jobId) !== item.id) {
        toast.error(`${item.name} is not the supervisor of this job`);
        return;
      }
      createVisit.mutate({ supervisor_id: item.id, job_id: jobId, work_date: day, slot_number: slotNumber }, { onSuccess: () => toast.success(`${item.name} scheduled to visit on ${formatDay(day)}, slot ${slotNumber}`) });
      return;
    }
    assign(item.id, jobId, day, slotNumber, entryId);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Job roster"
        description="Choose which installer works each job, day by day. Installers come from the supervisor's mapping."
        actions={
          <>
            <Button variant="outline" onClick={() => exportRoster.mutate()} disabled={!data || isError || exportRoster.isPending}><Download className="size-4" />{exportRoster.isPending ? "Preparing…" : "Download spreadsheet"}</Button>
            <Button variant="outline" size="icon" aria-label="Previous week" onClick={() => setWeekStart(addDays(weekStart, -7))}><ChevronLeft /></Button>
            <Button variant="outline" onClick={() => setWeekStart(todayIst())}>Today</Button>
            <Button variant="outline" size="icon" aria-label="Next week" onClick={() => setWeekStart(addDays(weekStart, 7))}><ChevronRight /></Button>
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="text-muted-foreground">{formatDay(weekStart)} – {formatDay(weekEnd)}</span>
        {jobFilter && <><span className="font-mono tabular-nums">Job #{jobFilter}</span><Button variant="outline" size="sm" onClick={() => setSearchParams((params) => { params.delete("job"); return params; })}>Show all jobs</Button></>}
      </div>
      {isError && <div role="alert" className="flex items-center gap-3 rounded-lg border p-4"><p>The roster could not be loaded. Check your connection, then try again.</p><Button variant="outline" onClick={() => refetch()}>Try again</Button></div>}

      {(user?.is_superadmin || user?.is_dev || user?.is_city_ops) ? (
        <Card>
          <CardContent className="flex flex-col gap-4 pt-6 lg:flex-row lg:items-end lg:justify-between">
            <div className="w-full max-w-sm space-y-2">
              <label className="text-sm font-medium">Supervisor</label>
              <Select value={activeSupervisorId || "all"} onValueChange={(value) => { setSupervisorId(value === "all" ? "" : value); setSearchParams((params) => { params.delete("job"); params.set("admin_id", value); return params; }); }}>
                <SelectTrigger><SelectValue placeholder="Choose a supervisor" /></SelectTrigger>
                <SelectContent><SelectItem value="all">All supervisors</SelectItem>{data?.admins.map((admin) => <SelectItem key={admin.id} value={String(admin.id)}>{admin.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <p className="text-sm text-muted-foreground">{data?.ips.length || 0} installers · {data?.jobs.length || 0} jobs</p>
          </CardContent>
        </Card>
      ) : null}

      {user?.is_superadmin && data?.slots.length ? (
        <details className="rounded-xl border bg-card p-4">
          <summary className="cursor-pointer text-sm font-medium"><Clock3 className="mr-2 inline size-4" />Change slot hours (all jobs)</summary>
          <div className="mt-4 flex flex-wrap gap-6">{data.slots.map((slot) => <SlotEditor key={slot.slot_number} slot={slot} />)}</div>
        </details>
      ) : null}

      <DndContext
        collisionDetection={closestCenter}
        onDragStart={({ active }) => setDragged((active.data.current as DragItem) || null)}
        onDragCancel={() => setDragged(null)}
        onDragEnd={handleDragEnd}
      >
        <div className="grid gap-4 xl:grid-cols-[240px_minmax(0,1fr)]">
          <Card className="h-fit xl:sticky xl:top-4">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base"><Users className="size-4" />Installers</CardTitle>
              <CardDescription>Use "Choose installer" in a slot, or drag a name onto it. Changing a filled slot affects that day only.</CardDescription>
            </CardHeader>
            <CardContent className="max-h-[65vh] space-y-2 overflow-y-auto">
              {data?.ips.map((ipUser) => <DraggablePerson key={`ip-${ipUser.id}`} item={{ kind: "ip", id: ipUser.id, name: ipUser.name, sub: ipUser.phone_number }} />)}
              {!isLoading && !isError && !data?.ips.length ? <p className="py-6 text-center text-sm text-muted-foreground">No verified installer is mapped yet. Add installers on the Mappings page.</p> : null}
              {poolSupervisors.length ? <p className="pt-2 text-xs font-medium text-muted-foreground">Supervisors (drag onto a slot to schedule a visit)</p> : null}
              {poolSupervisors.map((supervisor) => <DraggablePerson key={`supervisor-${supervisor.id}`} item={{ kind: "supervisor", id: supervisor.id, name: supervisor.name, sub: "Supervisor" }} />)}
              {visitsError ? <div role="alert" className="space-y-2 py-2 text-xs text-muted-foreground"><p>Supervisor visits could not be loaded. The installer roster still works.</p><Button variant="outline" size="sm" onClick={() => refetchVisits()}>Try again</Button></div> : null}
            </CardContent>
          </Card>

          <Card className="min-w-0 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="min-w-[1640px] border-collapse text-sm">
                <caption className="sr-only">Jobs by day with two slots. Choose an installer in each slot, or drag a name from the side panel.</caption>
                <thead>
                  <tr className="border-b bg-muted/40">
                    <th className="sticky left-0 z-10 w-60 bg-muted px-4 py-3 text-left font-medium text-muted-foreground">Job</th>
                    {days.map((day) => <th key={day} className={`w-52 border-l px-3 py-3 text-left font-medium ${day === today ? "text-primary" : "text-muted-foreground"}`}>{formatDay(day)}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {rosterJobs.map((job) => (
                    <tr key={job.id} className="border-b align-top last:border-0">
                      <td className="sticky left-0 z-10 bg-card px-4 py-4">
                        <Link to={`/dashboard/jobs/${job.id}`} className="line-clamp-2 font-medium text-primary underline-offset-4 hover:underline">{job.name}</Link>
                        <p className="mt-1 text-xs text-muted-foreground">{job.type || "Unspecified type"}</p>
                        <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{job.assigned_ip_name ? `Installer: ${job.assigned_ip_name}` : "No installer assigned"}</p>
                        <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{job.supervisor_name ? `Supervisor: ${job.supervisor_name}` : "No supervisor assigned"}</p>
                        <Badge variant="outline" className="mt-3 text-xs">{job.status.replaceAll("_", " ")}</Badge>
                      </td>
                      {days.map((day) => (
                        <td key={day} className={`border-l p-2 ${day === today ? "bg-primary/[0.025]" : ""}`}>
                          <div className="space-y-2">
                            {(data?.slots || []).map((slot) => (
                              <RosterSlot
                                key={slot.slot_number}
                                job={job}
                                day={day}
                                slot={slot}
                                entry={findEntry(job.id, day, slot.slot_number)}
                                visit={findVisit(job.id, day, slot.slot_number)}
                                disabled={isUnavailable(job, day)}
                                removing={remove.isPending || removeVisit.isPending}
                                ips={data?.ips || []}
                                onAssign={assign}
                                onRemove={removeEntry}
                                onRemoveVisit={(id) => removeVisit.mutate(id, { onSuccess: () => toast.success("Supervisor visit removed") })}
                              />
                            ))}
                          </div>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {!isLoading && !isError && !rosterJobs.length ? <div className="p-10 text-center text-sm text-muted-foreground">{jobFilter ? "This job has no schedule in the selected week. Change the week or show all jobs." : "No active jobs for this supervisor this week. Try another week or supervisor."}</div> : null}
              {isLoading ? <div className="p-10 text-center text-sm text-muted-foreground">Loading the roster…</div> : null}
            </div>
          </Card>
        </div>
        <DragOverlay dropAnimation={null}>
          {dragged ? (
            <div className="flex w-56 items-center gap-2 rounded-md border border-primary/50 bg-background p-3 shadow-xl">
              <GripVertical className="size-4 shrink-0 text-primary" />
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{dragged.name}</p>
                <p className="truncate text-xs text-muted-foreground">{dragged.sub}</p>
              </div>
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
    </div>
  );
}
