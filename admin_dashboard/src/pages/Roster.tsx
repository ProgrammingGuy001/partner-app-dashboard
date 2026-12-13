import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { closestCenter, DndContext, DragOverlay, type DragEndEvent, useDraggable, useDroppable } from "@dnd-kit/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Clock3, Download, Eraser, GripVertical, Plus, Users } from "lucide-react";
import { toast } from "sonner";

import { authAPI, rosterAPI, rosterConflictOf, type RosterConflict, type RosterEntry, type RosterJob, type RosterSlot } from "@/api/services";
import { StatusBadge, type Status } from "@/components/StatusBadge";
import { PageHeader } from "@/components/PageHeader";
import { SheetSyncCard } from "@/components/SheetSyncCard";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getApiErrorMessage } from "@/lib/apiError";
import { jobStatusMeta } from "@/lib/jobStatus";
import { useIsMobile } from "@/hooks/use-mobile";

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
type Installer = { id: number; name: string; phone_number: string };

// Supervisors without a saved name come back as an email address; show the part before the @.
const personName = (value?: string | null) => (value ? (value.includes("@") ? value.split("@")[0] : value) : "");
const shortName = (value: string) => {
  const [first, ...rest] = value.trim().split(/\s+/);
  return rest.length ? `${first} ${rest[rest.length - 1][0]}.` : first;
};

function DraggablePerson({ item }: { item: DragItem }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: `${item.kind}-${item.id}`, data: item });
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      {...attributes}
      aria-label={`Drag ${item.name} onto a day`}
      className={`flex touch-none items-center gap-1 rounded-full border bg-background px-2 py-1 text-xs transition-[border-color,opacity] ease-out hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${isDragging ? "cursor-grabbing opacity-40" : "cursor-grab"}`}
    >
      <GripVertical className="size-3 shrink-0 text-muted-foreground" />
      <span className="truncate font-medium">{item.name}</span>
      {item.kind === "supervisor" ? <span className="text-muted-foreground">(supervisor)</span> : null}
    </div>
  );
}

function InstallerMenu({ ips, emptyHint, onPick, onRemove, children }: { ips: Installer[]; emptyHint: string; onPick: (ipId: number) => void; onRemove?: () => void; children: ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-72 overflow-y-auto">
        {ips.length ? (
          ips.map((ipUser) => <DropdownMenuItem key={ipUser.id} onSelect={() => onPick(ipUser.id)}>{ipUser.name}</DropdownMenuItem>)
        ) : (
          <div className="max-w-56 space-y-1 p-2 text-sm">
            <p className="text-muted-foreground">{emptyHint}</p>
            <Link to="/dashboard/mappings" className="font-medium text-primary underline-offset-4 hover:underline">Open Who works where</Link>
          </div>
        )}
        {onRemove ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={onRemove}>Remove from this day</DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const CHIP_TONE: Record<Status, string> = {
  success: "border-success/30 bg-success/10 text-success",
  warning: "border-warning/30 bg-warning/10 text-warning",
  danger: "border-destructive/30 bg-destructive/10 text-destructive",
  info: "border-info/30 bg-info/10 text-info",
  neutral: "border-border bg-muted text-muted-foreground",
};

function RosterSlot({
  job, day, slot, entry, visit, disabled, removing, ips, emptyHint, phone = false, onAssign, onRemove, onRemoveVisit,
}: {
  job: RosterJob;
  day: string;
  slot: RosterSlot;
  entry?: RosterEntry;
  visit?: { id: number; name: string };
  disabled: boolean;
  removing: boolean;
  ips: Installer[];
  emptyHint: string;
  /** Phone layout: taller tap targets and visible hours. Drag and drop stays desktop-only. */
  phone?: boolean;
  onAssign: (ipId: number, jobId: number, day: string, slotNumber: number, entryId?: number) => void;
  onRemove: (entry: RosterEntry) => void;
  onRemoveVisit: (id: number) => void;
}) {
  const [confirmRemove, setConfirmRemove] = useState(false);
  const { setNodeRef, isOver } = useDroppable({
    id: `${phone ? "phone-" : ""}job-${job.id}-${day}-${slot.slot_number}`,
    data: { jobId: job.id, jobName: job.name, day, slotNumber: slot.slot_number, entryId: entry?.id },
    disabled: disabled || phone,
  });
  const hours = entry ? `${entry.slot_start}–${entry.slot_end}` : `${slot.start_time}–${slot.end_time}`;
  const chipBase = phone
    ? "flex min-h-11 w-full items-center gap-2 rounded-md border px-3 text-sm transition-[border-color,background-color] ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    : "flex h-6 w-full items-center gap-1 truncate rounded-md border px-1.5 text-xs transition-[border-color,background-color] ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
  const statusText = entry ? ROSTER_STATUS_LABEL[entry.status] || entry.status : "";
  const phoneName = entry && phone ? <><span className="min-w-0 flex-1 truncate text-left font-medium">{entry.ip.name}</span><span className="shrink-0 text-xs">{statusText}</span></> : null;
  const dropRing = isOver ? " border-primary bg-primary/10" : "";
  return (
    <div ref={setNodeRef} className={phone ? "flex items-start gap-3" : undefined}>
      {phone ? <p className="w-24 shrink-0 pt-3 text-xs tabular-nums text-muted-foreground">{hours}</p> : null}
      <div className={phone ? "min-w-0 flex-1 space-y-1" : "space-y-0.5"}>
      {phone && disabled && !entry ? <p className="pt-3 text-sm text-muted-foreground">No work this day</p> : null}
      {entry ? (
        disabled ? (
          <div title={`${entry.ip.name} · ${hours} · ${ROSTER_STATUS_LABEL[entry.status] || entry.status}`} className={`${chipBase} ${CHIP_TONE[ROSTER_STATUS_TONE[entry.status] || "neutral"]}`}>
            {phoneName || <span className="truncate">{shortName(entry.ip.name)}</span>}
          </div>
        ) : (
          <InstallerMenu ips={ips} emptyHint={emptyHint} onPick={(ipId) => onAssign(ipId, job.id, day, slot.slot_number, entry.id)} onRemove={phone ? () => setConfirmRemove(true) : undefined}>
            <button type="button" title={`${entry.ip.name} · ${hours} · ${ROSTER_STATUS_LABEL[entry.status] || entry.status}. ${phone ? "Tap" : "Click"} to change.`} className={`${chipBase} ${CHIP_TONE[ROSTER_STATUS_TONE[entry.status] || "neutral"]}${dropRing}`}>
              {phoneName || <span className="truncate">{shortName(entry.ip.name)}</span>}
            </button>
          </InstallerMenu>
        )
      ) : disabled ? null : (
        <InstallerMenu ips={ips} emptyHint={emptyHint} onPick={(ipId) => onAssign(ipId, job.id, day, slot.slot_number)}>
          <button type="button" aria-label={`Choose installer for ${job.name}, ${formatDay(day)}, ${hours}`} title={`Choose installer · ${hours}`} className={`${chipBase} justify-center border-dashed text-muted-foreground hover:border-primary/50 hover:text-primary${dropRing}`}>
            <Plus className={phone ? "size-4" : "size-3"} />
            {phone ? "Choose installer" : null}
          </button>
        </InstallerMenu>
      )}
      {entry && !disabled && !phone ? (
        <div className="flex">
          <button type="button" className="text-xs text-muted-foreground underline-offset-4 hover:text-destructive hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50" disabled={removing} onClick={() => setConfirmRemove(true)} aria-label={`Remove ${entry.ip.name}`}>Remove</button>
        </div>
      ) : null}
      {/* A supervisor visit wears the same chip as an installer so both read as "who is on site". */}
      {visit ? (
        <>
          <div title={`${visit.name} · ${hours} · Supervisor visit`} className={`${chipBase} ${CHIP_TONE[ROSTER_STATUS_TONE.scheduled]}`}>
            {phone
              ? <><span className="min-w-0 flex-1 truncate text-left font-medium">{visit.name}</span><span className="shrink-0 text-xs">Supervisor</span></>
              : <span className="truncate">{shortName(visit.name)}</span>}
          </div>
          {day < todayIst() ? null : (
            <div className="flex">
              <button type="button" className="text-xs text-muted-foreground underline-offset-4 hover:text-destructive hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50" disabled={removing} onClick={() => onRemoveVisit(visit.id)} aria-label={`Remove supervisor ${visit.name}`}>Remove</button>
            </div>
          )}
        </>
      ) : null}
      {entry ? (
        <AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove {entry.ip.name} from this day?</AlertDialogTitle>
              <AlertDialogDescription>
                {entry.ip.name} will no longer be scheduled for {job.name} on {formatDay(day)} ({hours}). You can choose someone else afterwards.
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
    </div>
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
      <div className="min-w-0 flex-1 space-y-1 sm:flex-none">
        <label htmlFor={`slot-${slot.slot_number}-start`} className="text-xs text-muted-foreground">Slot {slot.slot_number} starts</label>
        <Input id={`slot-${slot.slot_number}-start`} type="time" value={start} onChange={(event) => setStart(event.target.value)} className="w-full sm:w-32" />
      </div>
      <div className="min-w-0 flex-1 space-y-1 sm:flex-none">
        <label htmlFor={`slot-${slot.slot_number}-end`} className="text-xs text-muted-foreground">Slot {slot.slot_number} ends</label>
        <Input id={`slot-${slot.slot_number}-end`} type="time" value={end} onChange={(event) => setEnd(event.target.value)} className="w-full sm:w-32" />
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
  const isMobile = useIsMobile();
  const [phoneDay, setPhoneDay] = useState(todayIst);
  // Phone only: show just the jobs that still need someone on the chosen day.
  const [gapsOnly, setGapsOnly] = useState(false);
  // Most open jobs have nobody on most days; by default show only who is actually rostered.
  const [rosteredOnly, setRosteredOnly] = useState(true);
  // An assignment the API refused because the installer is busy elsewhere; the dialog can retry it as a move.
  const [pendingMove, setPendingMove] = useState<{ message: string; conflict: RosterConflict; target: string; retry: () => void } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const weekEnd = addDays(weekStart, 6);
  const days = useMemo(() => Array.from({ length: 7 }, (_, index) => addDays(weekStart, index)), [weekStart]);
  const { data: user } = useQuery({ queryKey: ["auth", "user"], queryFn: authAPI.getCurrentUser });
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["roster", supervisorId, weekStart],
    queryFn: () => rosterAPI.get({ admin_id: supervisorId ? Number(supervisorId) : undefined, date_from: weekStart, date_to: weekEnd }),
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });
  const { data: visits, isError: visitsError, refetch: refetchVisits } = useQuery({
    queryKey: ["supervisor-roster", weekStart, weekEnd],
    queryFn: () => rosterAPI.getSupervisors({ date_from: weekStart, date_to: weekEnd }),
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });
  const selectedDay = days.includes(phoneDay) ? phoneDay : days[0];
  const activeSupervisorId = supervisorId || String(data?.selected_admin_id || "");
  // ponytail: the API returns installers only for one supervisor, so "All" has none to offer.
  const installerHint = activeSupervisorId ? "No installers are mapped to this supervisor yet." : "No installers are mapped to any supervisor yet.";
  // The API only rosters installers mapped to the job's own supervisor, so each + offers exactly those.
  // An API without the mapping fields sends only the selected supervisor's installers: offer them all.
  const ipsFor = (job: RosterJob) => (data?.ips || []).filter((ipUser) =>
    job.admin_assigned === undefined || !ipUser.admin_ids || (job.admin_assigned !== null && ipUser.admin_ids.includes(job.admin_assigned)));
  const hintFor = (job: RosterJob) => job.admin_assigned === null
    ? "This job has no supervisor yet. Choose one on the job first."
    : `No installers are mapped to ${personName(job.supervisor_name) || "this job's supervisor"} yet.`;
  const today = todayIst();
  // Past days cannot change, so clearing starts today at the earliest.
  const clearFrom = weekStart < today ? today : weekStart;
  const canClear = Boolean(data && !isError && weekEnd >= today);
  const clearScope = activeSupervisorId
    ? personName(data?.admins.find((admin) => String(admin.id) === activeSupervisorId)?.name || "") || "this supervisor"
    : "every supervisor you manage";
  const exportRoster = useMutation({
    mutationFn: () => rosterAPI.exportXlsx({ admin_id: activeSupervisorId ? Number(activeSupervisorId) : undefined, job_id: jobFilter, date_from: weekStart, date_to: weekEnd }),
    onError: (error) => toast.error(getApiErrorMessage(error, "The spreadsheet did not download. Check your connection and try again.")),
  });

  const create = useMutation({
    mutationFn: (payload: { job_id: number; ip_user_id: number; work_date: string; slot_number: 1 | 2; move_from_conflict?: boolean }) => rosterAPI.create(payload),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["roster"] }),
  });
  const replace = useMutation({
    mutationFn: ({ entryId, ipUserId, move }: { entryId: number; ipUserId: number; move?: boolean }) => rosterAPI.replace(entryId, ipUserId, move),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["roster"] });
    },
  });
  const clear = useMutation({
    mutationFn: () => rosterAPI.clear({ date_from: weekStart, date_to: weekEnd, admin_id: activeSupervisorId ? Number(activeSupervisorId) : undefined }),
    onSuccess: ({ removed, kept, visits_removed }) => {
      queryClient.invalidateQueries({ queryKey: ["roster"] });
      queryClient.invalidateQueries({ queryKey: ["supervisor-roster"] });
      const visitsNote = visits_removed ? ` and ${visits_removed} supervisor ${visits_removed === 1 ? "visit" : "visits"}` : "";
      const keptNote = kept ? ` ${kept} ${kept === 1 ? "slot was" : "slots were"} kept because the installer already checked in.` : "";
      toast.success(removed || visits_removed ? `Roster cleared: ${removed} ${removed === 1 ? "slot" : "slots"}${visitsNote} emptied.${keptNote}` : `Nothing to clear from ${formatDay(clearFrom)} on.${keptNote}`);
    },
    onError: (error) => toast.error(getApiErrorMessage(error, "The roster was not cleared. Check your connection and try again.")),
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
    const targetJob = data.jobs.find((job) => job.id === jobId);
    const jobName = targetJob?.name || "the job";
    if (targetJob && !ipsFor(targetJob).some((ipUser) => ipUser.id === ipId)) {
      toast.error(`${ipName} is not mapped to ${personName(targetJob.supervisor_name) || "this job's supervisor"}. Map them in Who works where first.`);
      return;
    }
    const where = `${jobName}, ${formatDay(day)}, slot ${slotNumber}`;
    const currentEntry = entryId ? data.entries.find((entry) => entry.id === entryId) : undefined;
    if (currentEntry?.ip_user_id === ipId) return;
    // The API checks for a clash with another job in this day and slot (it can see jobs
    // outside this view too) and the dialog offers to move the installer here.
    const run = (move: boolean) => {
      const onError = (error: Error) => {
        const clash = rosterConflictOf(error);
        if (clash && !move) setPendingMove({ ...clash, target: jobName, retry: () => run(true) });
        else toast.error(clash?.message || getApiErrorMessage(error, "Could not assign the installer. Check your connection and try again."));
      };
      const moved = (text: string) => toast.success(move ? `${text}. They were taken off their other job for this slot.` : text);
      if (entryId) {
        replace.mutate({ entryId, ipUserId: ipId, move }, { onError, onSuccess: () => moved(`${ipName} now covers ${where}${currentEntry ? ` instead of ${currentEntry.ip.name}` : ""}`) });
      } else {
        create.mutate({ job_id: jobId, ip_user_id: ipId, work_date: day, slot_number: slotNumber as 1 | 2, move_from_conflict: move }, { onError, onSuccess: () => moved(`${ipName} assigned to ${where}`) });
      }
    };
    run(false);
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

  // A job has a gap on a workable day when no installer or supervisor covers any slot.
  const hasGap = (job: RosterJob, day: string) =>
    !isUnavailable(job, day) && !(data?.slots || []).some((slot) => findEntry(job.id, day, slot.slot_number) || findVisit(job.id, day, slot.slot_number));
  const gapJobs = rosterJobs.filter((job) => hasGap(job, selectedDay));
  const isRostered = (job: RosterJob, day: string) =>
    (data?.slots || []).some((slot) => findEntry(job.id, day, slot.slot_number) || findVisit(job.id, day, slot.slot_number));
  const weekJobs = rosteredOnly ? rosterJobs.filter((job) => days.some((day) => isRostered(job, day))) : rosterJobs;
  const phoneJobs = gapsOnly
    ? gapJobs
    : rosteredOnly
      ? rosterJobs.filter((job) => isRostered(job, selectedDay))
      : [...gapJobs, ...rosterJobs.filter((job) => !hasGap(job, selectedDay))];
  const nothingRostered = rosteredOnly && !gapsOnly && !isLoading && !isError && rosterJobs.length > 0 && !(isMobile ? phoneJobs : weekJobs).length;
  const slotHours = user?.is_superadmin && data?.slots.length ? (
        <details className="rounded-xl border bg-card p-4">
          <summary className="cursor-pointer text-sm font-medium"><Clock3 className="mr-2 inline size-4" />Change slot hours (all jobs)</summary>
          <div className="mt-4 flex flex-col gap-6 sm:flex-row sm:flex-wrap">{data.slots.map((slot) => <SlotEditor key={slot.slot_number} slot={slot} />)}</div>
        </details>
  ) : null;

  const renderSlot = (job: RosterJob, day: string, slot: RosterSlot, phone: boolean) => (
    <RosterSlot
      key={slot.slot_number}
      job={job}
      day={day}
      slot={slot}
      entry={findEntry(job.id, day, slot.slot_number)}
      visit={findVisit(job.id, day, slot.slot_number)}
      disabled={isUnavailable(job, day)}
      removing={remove.isPending || removeVisit.isPending}
      ips={ipsFor(job)}
      emptyHint={hintFor(job)}
      phone={phone}
      onAssign={assign}
      onRemove={removeEntry}
      onRemoveVisit={(id) => removeVisit.mutate(id, { onSuccess: () => toast.success("Supervisor visit removed") })}
    />
  );
  const showFilter = user?.is_superadmin || user?.is_dev || user?.is_city_ops;
  return (
    <div className="space-y-4">
      <PageHeader
        title="Weekly roster"
        description={isMobile ? undefined : "Choose which installer works each job, day by day. Installers come from the supervisor's mapping."}
        actions={isMobile ? undefined : (
          <>
            <Button variant="outline" onClick={() => exportRoster.mutate()} disabled={!data || isError || exportRoster.isPending}><Download className="size-4" />{exportRoster.isPending ? "Preparing…" : "Download spreadsheet"}</Button>
            <Button variant="outline" onClick={() => setConfirmClear(true)} disabled={!canClear || clear.isPending}><Eraser className="size-4" />{clear.isPending ? "Clearing…" : "Clear roster"}</Button>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="icon" aria-label="Previous week" onClick={() => setWeekStart(addDays(weekStart, -7))}><ChevronLeft /></Button>
              <Button variant="outline" onClick={() => setWeekStart(todayIst())}>Today</Button>
              {/* Jump straight to any day, past or future; the week starts on the chosen day. */}
              <Input type="date" aria-label="Go to date" value={weekStart} onChange={(event) => event.target.value && setWeekStart(event.target.value)} className="w-40" />
              <Button variant="outline" size="icon" aria-label="Next week" onClick={() => setWeekStart(addDays(weekStart, 7))}><ChevronRight /></Button>
            </div>
          </>
        )}
      />

      <SheetSyncCard refreshKeys={["roster", "supervisor-roster"]} />

      <div className="flex flex-wrap items-center gap-3 text-sm">
        {isMobile ? null : <span className="text-muted-foreground">{formatDay(weekStart)} – {formatDay(weekEnd)}</span>}
        {showFilter ? (
          <Select value={activeSupervisorId || "all"} onValueChange={(value) => { setSupervisorId(value === "all" ? "" : value); setSearchParams((params) => { params.delete("job"); params.set("admin_id", value); return params; }); }}>
            <SelectTrigger size="sm" className="w-full sm:w-56" aria-label="Supervisor"><SelectValue placeholder="Choose a supervisor" /></SelectTrigger>
            <SelectContent><SelectItem value="all">All supervisors</SelectItem>{data?.admins.map((admin) => <SelectItem key={admin.id} value={String(admin.id)}>{personName(admin.name || admin.email)}</SelectItem>)}</SelectContent>
          </Select>
        ) : null}
        <Button variant={rosteredOnly ? "default" : "outline"} size="sm" aria-pressed={rosteredOnly} onClick={() => { setRosteredOnly(!rosteredOnly); setGapsOnly(false); }}>
          {rosteredOnly ? "Only rostered" : "All jobs"}
        </Button>
        {jobFilter && <><span className="font-mono tabular-nums">Job #{jobFilter}</span><Button variant="outline" size="sm" onClick={() => setSearchParams((params) => { params.delete("job"); return params; })}>Show all jobs</Button></>}
      </div>
      {isError && <div role="alert" className="flex items-center gap-3 rounded-lg border p-4"><p>The roster could not be loaded. Check your connection, then try again.</p><Button variant="outline" onClick={() => refetch()}>Try again</Button></div>}

      {isMobile ? null : slotHours}

      <DndContext
        collisionDetection={closestCenter}
        onDragStart={({ active }) => setDragged((active.data.current as DragItem) || null)}
        onDragCancel={() => setDragged(null)}
        onDragEnd={handleDragEnd}
      >
        {isMobile ? null : <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-2">
          <span className="flex items-center gap-1 text-sm font-medium"><Users className="size-4" />Installers</span>
          {!isMobile && data?.ips.map((ipUser) => <DraggablePerson key={`ip-${ipUser.id}`} item={{ kind: "ip", id: ipUser.id, name: ipUser.name, sub: ipUser.phone_number }} />)}
          {!isMobile && poolSupervisors.map((supervisor) => <DraggablePerson key={`supervisor-${supervisor.id}`} item={{ kind: "supervisor", id: supervisor.id, name: personName(supervisor.name), sub: "Supervisor" }} />)}
          {!isLoading && !isError && !data?.ips.length ? (
            <span className="text-sm text-muted-foreground">{installerHint} <Link to="/dashboard/mappings" className="font-medium text-primary underline-offset-4 hover:underline">Open Who works where</Link></span>
          ) : null}
          {data?.ips.length ? <span className="text-xs text-muted-foreground md:ml-auto">Click + on a day to choose, or drag a name onto it.</span> : null}
        </div>}
        {visitsError ? <div role="alert" className="flex items-center gap-3 text-sm text-muted-foreground"><p>Supervisor visits could not be loaded. Installers are still shown.</p><Button variant="outline" size="sm" onClick={() => refetchVisits()}>Try again</Button></div> : null}

        {isMobile ? (
          <section aria-label="Roster for one day" className="space-y-3">
            {/* The day is what a phone user changes most, so it stays in reach while scrolling. */}
            <div className="sticky top-14 z-[5] -mx-4 space-y-2 border-b bg-background px-4 pb-3 pt-2">
              <div className="flex items-center gap-2">
                <Button variant="ghost" size="icon" aria-label="Previous week" onClick={() => setWeekStart(addDays(weekStart, -7))}><ChevronLeft /></Button>
                <Input type="date" aria-label="Go to date" value={selectedDay} onChange={(event) => { if (event.target.value) { setWeekStart(event.target.value); setPhoneDay(event.target.value); } }} className="flex-1" />
                {days.includes(today) ? null : <Button variant="outline" size="sm" onClick={() => { setWeekStart(today); setPhoneDay(today); }}>Today</Button>}
                <Button variant="ghost" size="icon" aria-label="Next week" onClick={() => setWeekStart(addDays(weekStart, 7))}><ChevronRight /></Button>
              </div>
              <div className="grid grid-cols-7 gap-1">
                {days.map((day) => {
                  const gap = !isLoading && rosterJobs.some((job) => hasGap(job, day));
                  return (
                    <Button
                      key={day}
                      variant={day === selectedDay ? "default" : "ghost"}
                      aria-pressed={day === selectedDay}
                      aria-label={`${formatDay(day)}${gap ? ", some jobs need an installer" : ""}`}
                      className="h-auto flex-col gap-0.5 px-0 py-1.5"
                      onClick={() => setPhoneDay(day)}
                    >
                      <span className={`text-xs ${day === today && day !== selectedDay ? "text-primary" : ""}`}>{fromIso(day).toLocaleDateString("en-IN", { weekday: "short" })}</span>
                      <span className="text-base font-semibold tabular-nums">{fromIso(day).getDate()}</span>
                      <span aria-hidden="true" className={`size-1.5 rounded-full ${gap ? (day === selectedDay ? "bg-primary-foreground" : "bg-warning") : "bg-transparent"}`} />
                    </Button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-lg font-semibold">{formatDay(selectedDay)}{selectedDay === today ? " (today)" : ""}</h2>
                {!isLoading && !isError && rosterJobs.length ? (
                  <p className={`text-sm ${gapJobs.length ? "text-warning" : "text-muted-foreground"}`}>
                    {gapJobs.length ? `${gapJobs.length} of ${rosterJobs.length} jobs need an installer` : "Every job has someone"}
                  </p>
                ) : null}
              </div>
              {gapJobs.length || gapsOnly ? (
                <Button variant={gapsOnly ? "default" : "outline"} size="sm" aria-pressed={gapsOnly} onClick={() => { setGapsOnly(!gapsOnly); setRosteredOnly(false); }}>
                  {gapsOnly ? "Show all jobs" : "Only jobs needing someone"}
                </Button>
              ) : null}
            </div>
            {!isLoading && !isError && !data?.ips.length ? (
              <p className="text-sm text-muted-foreground">{installerHint} <Link to="/dashboard/mappings" className="font-medium text-primary underline-offset-4 hover:underline">Open Who works where</Link></p>
            ) : null}

            {phoneJobs.map((job) => {
              const status = jobStatusMeta(job.status);
              return (
                <Card key={job.id} className="gap-2 px-4 py-3">
                  <div className="flex items-start justify-between gap-2">
                    <Link to={`/dashboard/jobs/${job.id}`} className="line-clamp-2 min-w-0 break-words font-medium text-primary underline-offset-4 hover:underline">{job.name}</Link>
                    <StatusBadge status={status.tone} className="shrink-0 text-xs">{status.label}</StatusBadge>
                  </div>
                  <p className="truncate text-xs text-muted-foreground">
                    {[job.customer_city, job.type, job.supervisor_name ? personName(job.supervisor_name) : "No supervisor yet"].filter(Boolean).join(" · ")}
                  </p>
                  <div className="divide-y">
                    {(data?.slots || []).map((slot) => <div key={slot.slot_number} className="py-1.5">{renderSlot(job, selectedDay, slot, true)}</div>)}
                  </div>
                </Card>
              );
            })}
            {nothingRostered ? <div className="space-y-3 p-6 text-center text-sm text-muted-foreground"><p>Nobody is rostered on {formatDay(selectedDay)}.</p><Button variant="outline" size="sm" onClick={() => setRosteredOnly(false)}>Show all jobs to add someone</Button></div> : null}
            {gapsOnly && !gapJobs.length && rosterJobs.length ? <p className="p-6 text-center text-sm text-muted-foreground">Every job has someone on this day.</p> : null}
            {!isLoading && !isError && !rosterJobs.length ? <p className="p-6 text-center text-sm text-muted-foreground">{jobFilter ? "This job has no schedule in the selected week. Change the week or show all jobs." : "No active jobs for this supervisor this week. Try another week or supervisor."}</p> : null}
            {isLoading ? <p className="p-6 text-center text-sm text-muted-foreground">Loading the roster…</p> : null}

            <div className="space-y-3 pt-4">
              {slotHours}
              <Button variant="outline" className="w-full" onClick={() => exportRoster.mutate()} disabled={!data || isError || exportRoster.isPending}><Download className="size-4" />{exportRoster.isPending ? "Preparing…" : "Download spreadsheet"}</Button>
              <Button variant="outline" className="w-full" onClick={() => setConfirmClear(true)} disabled={!canClear || clear.isPending}><Eraser className="size-4" />{clear.isPending ? "Clearing…" : "Clear this week's roster"}</Button>
            </div>
          </section>
        ) : (
        <Card className="min-w-0 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[60rem] table-fixed border-collapse text-sm">
              <caption className="sr-only">Jobs by day. Each day shows the installer for each slot; choose + to add one.</caption>
              <thead>
                <tr className="border-b bg-muted/40">
                  <th className="sticky left-0 z-10 w-52 bg-muted px-3 py-2 text-left font-medium text-muted-foreground">Job</th>
                  {days.map((day) => <th key={day} className={`border-l px-2 py-2 text-left text-xs font-medium ${day === today ? "text-primary" : "text-muted-foreground"}`}>{formatDay(day)}</th>)}
                </tr>
              </thead>
              <tbody>
                {weekJobs.map((job) => {
                  const status = jobStatusMeta(job.status);
                  return (
                    <tr key={job.id} className="border-b align-top last:border-0">
                      <td className="sticky left-0 z-10 bg-card px-3 py-2">
                        <Link to={`/dashboard/jobs/${job.id}`} className="line-clamp-1 font-medium text-primary underline-offset-4 hover:underline">{job.name}</Link>
                        <p className="truncate text-xs text-muted-foreground">{[job.customer_city, job.type].filter(Boolean).join(" · ") || "No details yet"}</p>
                        <p className="truncate text-xs text-muted-foreground">{job.supervisor_name ? personName(job.supervisor_name) : "No supervisor yet"}</p>
                        <StatusBadge status={status.tone} className="mt-1 text-xs">{status.label}</StatusBadge>
                      </td>
                      {days.map((day) => (
                        <td key={day} className={`border-l p-1 ${day === today ? "bg-primary/[0.025]" : ""}`}>
                          <div className="space-y-1">
                            {(data?.slots || []).map((slot) => renderSlot(job, day, slot, false))}
                          </div>
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {nothingRostered ? <div className="space-y-3 p-10 text-center text-sm text-muted-foreground"><p>Nobody is rostered in this week.</p><Button variant="outline" size="sm" onClick={() => setRosteredOnly(false)}>Show all jobs to add someone</Button></div> : null}
            {!isLoading && !isError && !rosterJobs.length ? <div className="p-10 text-center text-sm text-muted-foreground">{jobFilter ? "This job has no schedule in the selected week. Change the week or show all jobs." : "No active jobs for this supervisor this week. Try another week or supervisor."}</div> : null}
            {isLoading ? <div className="p-10 text-center text-sm text-muted-foreground">Loading the roster…</div> : null}
          </div>
        </Card>
        )}
        <DragOverlay dropAnimation={null}>
          {dragged ? (
            <div className="flex items-center gap-1 rounded-full border border-primary/50 bg-background px-2 py-1 text-xs font-medium shadow-xl">
              <GripVertical className="size-3 text-primary" />{dragged.name}
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      <AlertDialog open={confirmClear} onOpenChange={setConfirmClear}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear the roster from {formatDay(clearFrom)} to {formatDay(weekEnd)}?</AlertDialogTitle>
            <AlertDialogDescription>
              Every installer and supervisor visit on these days is removed for {clearScope}. The days stay empty until you assign someone. Slots where an installer already checked in are kept, and jobs keep their usual installer for other weeks.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep the roster</AlertDialogCancel>
            <AlertDialogAction className={buttonVariants({ variant: "destructive" })} onClick={() => clear.mutate()}>Clear roster</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={Boolean(pendingMove)} onOpenChange={(open) => { if (!open) setPendingMove(null); }}>
        <AlertDialogContent>
          {pendingMove ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {pendingMove.conflict.can_move ? `${pendingMove.conflict.ip_name} is already on ${pendingMove.conflict.job_name}` : `${pendingMove.conflict.ip_name} can't be moved`}
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {pendingMove.conflict.can_move
                    ? `They're booked there on ${formatDay(pendingMove.conflict.work_date)}, slot ${pendingMove.conflict.slot_number}. Move them to ${pendingMove.target}? ${pendingMove.conflict.job_name} will have nobody in that slot until you assign someone.`
                    : pendingMove.message}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                {pendingMove.conflict.can_move ? (
                  <>
                    <AlertDialogCancel>Keep on {pendingMove.conflict.job_name}</AlertDialogCancel>
                    <AlertDialogAction onClick={() => { pendingMove.retry(); setPendingMove(null); }}>Move to {pendingMove.target}</AlertDialogAction>
                  </>
                ) : <AlertDialogCancel>OK</AlertDialogCancel>}
              </AlertDialogFooter>
            </>
          ) : null}
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
