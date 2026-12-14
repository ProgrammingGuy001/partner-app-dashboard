import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, GripVertical, Lock, Plus, Search, Undo2, X } from "lucide-react";
import { toast } from "sonner";
import {
  authAPI,
  rosterAPI,
  type AdminRoster,
  type CrewMember,
  type RosterJob,
  type Vendor,
  type Visit,
  type VisitChanges,
  type VisitPlan,
} from "@/api/services";
import { StatusBadge, type Status } from "@/components/StatusBadge";
import { SheetSyncCard } from "@/components/SheetSyncCard";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { getApiErrorMessage } from "@/lib/apiError";
import { jobTypeLabel } from "@/lib/jobStatus";
import { useIsMobile } from "@/hooks/use-mobile";
import { chosenLang } from "@/lib/i18n";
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
const formatDay = (value: string) =>
  fromIso(value).toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "short" });
// Roster day states share the app's status tones (see StatusBadge), and the same
// wording the partner apps show, so a supervisor and an installer describe a day identically.
const ROSTER_STATUS_TONE: Record<string, Status> = {
  scheduled: "info",
  blocked: "neutral",
  check_in_open: "warning",
  checked_in: "info",
  report_due: "neutral",
  completed: "success",
  missed: "danger",
  auto_closed: "neutral",
};

const ROSTER_STATUS_LABEL: Record<string, string> = {
  scheduled: "Scheduled",
  blocked: "Not started",
  check_in_open: "Check-in open",
  checked_in: "On site",
  report_due: "No report yet",
  completed: "Done",
  missed: "Missed",
  auto_closed: "Auto closed",
};

const locale = () => (typeof window !== "undefined" && chosenLang() === "hi" ? "hi-IN" : "en-IN");
const clock = (value: string) =>
  value
    ? new Date("2000-01-01T" + value).toLocaleTimeString(locale(), {
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      })
    : "";
const hours = (v: Visit | VisitPlan) => clock(v.slot_start) + " – " + clock(v.slot_end);
const week = (start: string) => Array.from({ length: 7 }, (_, i) => addDays(start, i));
const eligible = (j: RosterJob, day: string, today: string) =>
  ["created", "paused", "in_progress"].includes(j.status) &&
  day >= today &&
  day !== j.paused_on &&
  (!j.start_date || day >= j.start_date) &&
  (!j.delivery_date || day <= j.delivery_date);
const crew = (v: Visit) => [...v.installers, ...v.supervisors, ...v.vendors];
const plan = (v: Visit, day = v.work_date): VisitPlan => ({
  job_id: v.job_id,
  work_date: day,
  slot_start: v.slot_start,
  slot_end: v.slot_end,
  ip_ids: v.installers.map((p) => p.id),
  supervisor_ids: v.supervisors.map((p) => p.id),
  vendors: v.vendors,
});
const toggle = <T,>(list: T[], item: T) =>
  list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
const selectStyle = "h-11 min-w-0 max-w-full rounded-md border bg-background px-3 text-sm";
type Edit = { job: RosterJob; day: string; visit?: Visit; installer?: number };
type Review = { title: string; changes: VisitChanges };
const nameFor = (data: AdminRoster, id: number) => data.jobs.find((j) => j.id === id)?.name || "#" + id;

// Hours come from the job, else from the working-hours settings: first slot start to last slot end.
const hhmm = (value?: string | null) => (value ? value.slice(0, 5) : "");
const defaultHours = (data: AdminRoster, job: RosterJob) => ({
  start: hhmm(job.slot_start) || hhmm(data.slots[0]?.start_time),
  end: hhmm(job.slot_end) || hhmm(data.slots[data.slots.length - 1]?.end_time),
});
// "Repeat until the job ends": every day after this one up to the delivery date, not Sundays, at most 60 days.
const REPEAT_LIMIT = 60;
const daysUntilEnd = (job: RosterJob, day: string, today: string) => {
  if (!job.delivery_date) return [];
  const out: string[] = [];
  for (let d = addDays(day, 1); d <= job.delivery_date && out.length < REPEAT_LIMIT; d = addDays(d, 1)) {
    if (fromIso(d).getDay() !== 0 && eligible(job, d, today)) out.push(d);
  }
  return out;
};

function Editor({
  data,
  edit,
  review,
  saveNow,
  saving,
  problem,
  close,
}: {
  data: AdminRoster;
  edit: Edit;
  review: (r: Review) => void;
  saveNow: (changes: VisitChanges) => void;
  saving: boolean;
  problem: string;
  close: () => void;
}) {
  const { job, visit, day, installer } = edit;
  const [draft, set] = useState<VisitPlan>(() =>
    visit
      ? plan(visit)
      : {
          job_id: job.id,
          work_date: day,
          slot_start: defaultHours(data, job).start,
          slot_end: defaultHours(data, job).end,
          // The job's own installer is ticked unless one was dragged here.
          ip_ids: installer ? [installer] : job.assigned_ip_id ? [job.assigned_ip_id] : [],
          supervisor_ids: [],
          vendors: [],
        },
  );
  const [dates, setDates] = useState([day]);
  const [search, setSearch] = useState("");
  const [vendor, setVendor] = useState<Vendor>({ name: "", phone_number: "" });
  const [repeat, setRepeat] = useState(false);
  const untilEnd = daysUntilEnd(job, day, todayIst());

  const [replace, setReplace] = useState(false);
  const overlap = data.visits.filter(
    (v) =>
      v.key !== visit?.key &&
      dates.includes(v.work_date) &&
      draft.slot_start < v.slot_end &&
      v.slot_start < draft.slot_end,
  );
  const install = data.ips.filter(
    (p) => p.admin_ids?.includes(job.admin_assigned ?? -1) || draft.ip_ids.includes(p.id),
  );
  const additional = visit?.supervisors.filter((p) => !data.supervisors.some((s) => s.id === p.id)) ?? [];
  const vendorPhone = vendor.phone_number.replace(/\D/g, "");
  const validVendor =
    vendor.name.trim() && /^[0-9 +()-]+$/.test(vendor.phone_number) && /^(91)?[6-9]\d{9}$/.test(vendorPhone);
  const setHours = (start: string, end: string) => {
    set({ ...draft, slot_start: start, slot_end: end });
  };
  const moving = overlap.filter(
    (v) =>
      v.installers.some((p) => draft.ip_ids.includes(p.id)) ||
      v.supervisors.some((p) => draft.supervisor_ids.includes(p.id)),
  );
  const save = () => {
    const changes: VisitChanges = {
      remove: visit ? [visit.key] : [],
      add: dates.map((work_date) => ({ ...draft, work_date })),
    };
    for (const v of moving) {
      const other = plan(v);
      other.ip_ids = other.ip_ids.filter((id) => !draft.ip_ids.includes(id));
      other.supervisor_ids = other.supervisor_ids.filter((id) => !draft.supervisor_ids.includes(id));
      if (other.ip_ids.length !== v.installers.length || other.supervisor_ids.length !== v.supervisors.length) {
        changes.remove.push(v.key);
        changes.add.push(other);
      }
    }
    if (visit && replace) {
      for (const v of data.visits.filter(
        (v) =>
          v.job_id === job.id &&
          v.key !== visit.key &&
          !v.locked &&
          v.work_date >= day &&
          v.slot_start === visit.slot_start &&
          v.slot_end === visit.slot_end,
      )) {
        changes.remove.push(v.key);
        changes.add.push({ ...draft, work_date: v.work_date });
      }
    }
    // One new day and nothing else changes: save it straight away. Anything bigger is reviewed first.
    if (changes.remove.length === 0 && changes.add.length === 1) saveNow(changes);
    else review({ title: "Review work plan", changes });
  };
  const picker = (people: CrewMember[], kind: "ip_ids" | "supervisor_ids") => {
    const group = kind === "ip_ids" ? "installers" : "supervisors";
    const q = search.trim().toLowerCase();
    const options = people
      .filter(
        (p) => draft[kind].includes(p.id) || [p.name, p.phone_number].some((x) => x?.toLowerCase().includes(q)),
      )
      .map((p) => ({ p, busy: overlap.filter((v) => v[group].some((member) => member.id === p.id)) }))
      .sort((a, b) => a.busy.length - b.busy.length);
    return (
      <fieldset className="space-y-2">
        <legend className="font-semibold">
          {group === "installers" ? "Installers" : "Supervisors"} ({draft[kind].length})
        </legend>
        {!options.length && (
          <p className="text-sm text-muted-foreground">{search ? "No matches" : "No eligible people"}</p>
        )}
        <div className="max-h-52 divide-y overflow-auto rounded-lg border empty:hidden">
          {options.map(({ p, busy }) => {
            const selected = draft[kind].includes(p.id);
            const locked = busy.some((v) => v.locked);
            return (
              <label
                key={p.id}
                className="flex min-h-14 cursor-pointer items-center gap-3 p-3 has-checked:bg-primary/5"
              >
                <input
                  type="checkbox"
                  className="size-5 shrink-0 accent-primary"
                  checked={selected}
                  disabled={!selected && locked}
                  onChange={() => {
                    set({ ...draft, [kind]: toggle(draft[kind], p.id) });
                  }}
                />
                <span className="min-w-0 flex-1 break-words text-sm font-medium">
                  {p.name}
                  {p.phone_number && (
                    <span className="block text-xs font-normal text-muted-foreground">{p.phone_number}</span>
                  )}
                  {busy.map((v) => (
                    <span key={v.key} className="block text-xs text-warning">
                      {nameFor(data, v.job_id)} · {formatDay(v.work_date)} · {hours(v)}
                    </span>
                  ))}
                </span>
                <span className="text-xs">
                  {locked
                    ? "Checked in"
                    : busy.length
                      ? selected
                        ? "Moving"
                        : "Move here"
                      : selected
                        ? "Selected"
                        : draft.slot_start && draft.slot_end
                          ? "Free here"
                          : ""}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
    );
  };
  const valid = draft.slot_start && draft.slot_end && draft.slot_end > draft.slot_start;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{visit ? "Edit work" : "Plan work"}</DialogTitle>
        <DialogDescription>
          {job.name} · {formatDay(day)}
        </DialogDescription>
      </DialogHeader>
      <div className="min-h-0 space-y-5 overflow-y-auto px-1 pb-2">
        <div className="grid grid-cols-2 gap-3">
          <label className="min-w-0 text-sm">
            Start time
            <Input
              type="time"
              className="mt-1 h-11"
              value={draft.slot_start}
              onChange={(e) => setHours(e.target.value, draft.slot_end)}
            />
          </label>
          <label className="min-w-0 text-sm">
            End time
            <Input
              type="time"
              className="mt-1 h-11"
              value={draft.slot_end}
              onChange={(e) => setHours(draft.slot_start, e.target.value)}
            />
          </label>
        </div>
        <p className="text-sm text-muted-foreground">For a full day, enter one start and end time.</p>
        {draft.slot_end && draft.slot_start && !valid && (
          <p role="alert" className="text-sm text-destructive">
            End time must be after start time.
          </p>
        )}
        {!visit && (
          <div>
            <label className="flex min-h-10 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={repeat}
                onChange={() => {
                  setRepeat(!repeat);
                  setDates([day]);
                }}
              />
              Repeat on other days
            </label>
            {job.delivery_date && (
              <label className="flex min-h-10 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={dates.length > 1 && untilEnd.every((d) => dates.includes(d))}
                  disabled={!untilEnd.length}
                  onChange={(e) => {
                    setRepeat(true);
                    setDates(e.target.checked ? [day, ...untilEnd] : [day]);
                  }}
                />
                Repeat until the job ends{untilEnd.length ? ` (${untilEnd.length} more days, not Sundays)` : ""}
              </label>
            )}
            {untilEnd.length >= REPEAT_LIMIT && (
              <p className="text-xs text-muted-foreground">Only the next {REPEAT_LIMIT} days are added. Repeat again later for the rest.</p>
            )}
            {repeat && (
              <div className="grid grid-cols-4 gap-1">
                {week(day).map((d) => (
                  <Button
                    key={d}
                    type="button"
                    size="sm"
                    variant={dates.includes(d) ? "default" : "outline"}
                    aria-pressed={dates.includes(d)}
                    disabled={d === day || !eligible(job, d, todayIst())}
                    onClick={() => {
                      setDates(toggle(dates, d));
                    }}
                  >
                    {fromIso(d).toLocaleDateString(locale(), { weekday: "short", day: "numeric" })}
                  </Button>
                ))}
              </div>
            )}
          </div>
        )}
        <Input
          type="search"
          className="h-11"
          placeholder="Find a person by name or phone"
          aria-label="Find a person by name or phone"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {picker(install, "ip_ids")}
        {!install.length && (
          <Link
            className="text-sm text-primary underline"
            to={job.admin_assigned ? "/dashboard/mappings" : "/dashboard/jobs/" + job.id}
          >
            {job.admin_assigned ? "Link installers to this supervisor" : "Assign a primary supervisor"}
          </Link>
        )}
        {picker(data.supervisors, "supervisor_ids")}
        {additional.map((p) => (
          <p key={p.id} className="text-sm">
            {p.name} · <span>Supervisor</span>
          </p>
        ))}
        {data.supervisors.length === 1 && (
          <p className="text-sm text-muted-foreground">A manager can add another supervisor.</p>
        )}
        {moving.length > 0 && (
          <p role="alert" className="text-sm text-warning">
            {moving.some((v) => v.locked)
              ? "Someone has checked in. Choose another time or person."
              : "Moving people removes them from their other work at this time."}
          </p>
        )}
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        <section className="space-y-2">
          <h3 className="font-semibold">External vendors</h3>
          {draft.vendors.map((v, i) => (
            <div
              className="flex items-center justify-between gap-2 rounded-md bg-muted p-2 text-sm"
              key={v.phone_number}
            >
              <span className="break-all">
                {v.name} · {v.phone_number}
              </span>
              <Button
                variant="ghost"
                aria-label={"Remove " + v.name}
                onClick={() => set({ ...draft, vendors: draft.vendors.filter((_, j) => i !== j) })}
              >
                <X />
              </Button>
            </div>
          ))}
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              className="h-11"
              aria-label="Vendor name"
              placeholder="Vendor name"
              maxLength={200}
              value={vendor.name}
              onChange={(e) => setVendor({ ...vendor, name: e.target.value })}
            />
            <Input
              className="h-11"
              type="tel"
              aria-label="Vendor phone"
              placeholder="10-digit mobile number"
              value={vendor.phone_number}
              onChange={(e) => setVendor({ ...vendor, phone_number: e.target.value })}
            />
          </div>
          <Button
            variant="outline"
            disabled={!validVendor || draft.vendors.some((v) => v.phone_number.endsWith(vendorPhone.slice(-10)))}
            onClick={() => {
              set({
                ...draft,
                vendors: [
                  ...draft.vendors,
                  { name: vendor.name.trim(), phone_number: "91" + vendorPhone.slice(-10) },
                ],
              });
              setVendor({ name: "", phone_number: "" });
            }}
          >
            <Plus />
            Add vendor
          </Button>
          {(vendor.name || vendor.phone_number) && (
            <p className="text-sm text-muted-foreground">Add the vendor or clear both fields before continuing.</p>
          )}
        </section>
        {visit && (
          <label className="flex gap-2 text-sm">
            <input type="checkbox" checked={replace} onChange={() => setReplace(!replace)} />
            Replace this and later matching work on this job this week
          </label>
        )}
        {visit && (
          <Button
            variant="outline"
            className="text-destructive"
            onClick={() => review({ title: "Remove work", changes: { remove: [visit.key], add: [] } })}
          >
            Remove work
          </Button>
        )}
      </div>
      <div className="flex justify-end gap-2 border-t pt-3">
        <Button variant="outline" onClick={close}>
          Cancel
        </Button>
        <Button
          className="h-11"
          disabled={moving.some((v) => v.locked) || !valid || !!vendor.name || !!vendor.phone_number || saving}
          onClick={save}
        >
          {saving ? "Saving…" : moving.length ? "Review move" : !visit && dates.length === 1 ? "Save" : "Review changes"}
        </Button>
      </div>
    </>
  );
}

export default function Roster() {
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const jobFilter = Number(params.get("job")) || undefined;
  const supervisor = String(Number(params.get("admin_id")) || "");
  const requested = params.get("date_from") || "";
  const today = todayIst();
  const [start, setStart] = useState(
    /^\d{4}-\d{2}-\d{2}$/.test(requested) && !isNaN(+fromIso(requested)) ? requested : today,
  );
  const [selected, setSelected] = useState(start);
  const days = week(start);
  const mobile = useIsMobile();
  const [daily, setDaily] = useState(false);
  const single = mobile || daily;
  const visibleDays = single ? [selected] : days;
  const [byPerson, setByPerson] = useState(false);
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [edit, setEdit] = useState<Edit>();
  const [review, setReview] = useState<Review>();
  const [undo, setUndo] = useState<VisitChanges>();
  const [problem, setProblem] = useState("");
  const [extras, setExtras] = useState(false);
  const { data: user } = useQuery({ queryKey: ["auth", "user"], queryFn: authAPI.getCurrentUser });
  const manager = user?.is_superadmin || user?.is_dev || user?.is_city_ops;
  const range = { admin_id: Number(supervisor) || undefined, date_from: start, date_to: days[6] };
  const { data: fresh, isLoading, isError, isFetching, refetch } = useQuery({
    queryKey: ["roster", supervisor, start],
    queryFn: () => rosterAPI.get(range),
    staleTime: 0,
    refetchOnWindowFocus: true,
    // Changing week keeps the old one on screen until the new one arrives.
    placeholderData: keepPreviousData,
  });
  // A failed refetch keeps the last plan that did load, with a warning above it.
  const [lastGood, setLastGood] = useState<AdminRoster>();
  if (fresh?.visits && fresh !== lastGood) setLastGood(fresh);
  const data = fresh?.visits ? fresh : lastGood;
  const download = useMutation({
    mutationFn: () => rosterAPI.exportXlsx({ ...range, job_id: jobFilter }),
    onError: (e) => toast.error(getApiErrorMessage(e, "Could not download the work plan.")),
  });
  const copy = useMutation({
    mutationFn: async (period: 1 | 7) => {
      const from = addDays(period === 1 ? selected : start, -period);
      const source = await rosterAPI.get({ ...range, date_from: from, date_to: addDays(from, period - 1) });
      const plans = new Map<string, VisitPlan>();
      for (const v of source.visits) {
        if (jobFilter && v.job_id !== jobFilter) continue;
        const key = [v.job_id, v.work_date, v.slot_start, v.slot_end].join("/");
        const prior = plans.get(key);
        if (!prior) plans.set(key, plan(v, addDays(v.work_date, period)));
        else {
          prior.ip_ids.push(...v.installers.map((p) => p.id));
          prior.supervisor_ids.push(...v.supervisors.map((p) => p.id));
          prior.vendors = [...prior.vendors, ...v.vendors];
        }
      }
      return [...plans.values()];
    },
    onSuccess: (add) => {
      if (!add.length) return toast.info("No work to copy.");
      setReview({ title: "Copy work", changes: { remove: [], add } });
    },
    onError: (e) => toast.error(getApiErrorMessage(e, "Could not load the earlier work plan.")),
  });
  const preview = useQuery({
    queryKey: ["visit-preview", review?.changes],
    enabled: !!review,
    queryFn: async () => {
      await rosterAPI.preview(review!.changes);
      return true;
    },
    staleTime: 0,
    retry: false,
    gcTime: 0,
  });
  const save = useMutation({
    mutationFn: rosterAPI.save,
    onError: (e) => setProblem(getApiErrorMessage(e, "Could not save. Check the times and try again.")),
    onSuccess: async (inverse) => {
      setUndo(inverse);
      setEdit(undefined);
      setReview(undefined);
      setProblem("");
      setExtras(false);
      toast.success("Work plan updated");
      await Promise.all(
        ["roster", "jobs", "ip-attendance", "admin-attendance", "supervisor-roster"].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      );
    },
  });
  const go = (date: string) => {
    if (date) {
      setStart(date);
      setSelected(date);
      setUndo(undefined);
    }
  };
  const close = () => {
    if (!save.isPending) {
      setProblem("");
      setReview(undefined);
      setEdit(undefined);
    }
  };
  const q = search.trim().toLowerCase();
  const find = (...values: (string | null | undefined)[]) => values.some((v) => v?.toLowerCase().includes(q));
  if (isLoading && !data) return <p role="status">Loading the work plan…</p>;
  if (!data?.visits)
    return (
      <div role="alert" className="space-y-3">
        <p>Could not load the work plan.</p>
        <Button onClick={() => refetch()}>Try again</Button>
      </div>
    );
  const jobs = data.jobs.filter((j) => !jobFilter || j.id === jobFilter);
  const visits = data.visits
    .filter((v) => !jobFilter || v.job_id === jobFilter)
    .sort((a, b) => a.slot_start.localeCompare(b.slot_start));
  const forSite = (job: RosterJob, day: string) =>
    visits.filter((v) => v.job_id === job.id && v.work_date === day);
  const rows = jobs.filter((j) => visibleDays.some((day) => eligible(j, day, today) || forSite(j, day).length));
  const pending = rows.filter((j) => {
    const planned = visits.filter((v) => v.job_id === j.id && visibleDays.includes(v.work_date));
    return !planned.length || planned.some((v) => !crew(v).length);
  });
  const shown = rows
    .filter(
      (j) =>
        (filter === "all" || (filter === "pending") === pending.includes(j)) &&
        (!q ||
          find(j.name, j.customer_city, j.supervisor_name, jobTypeLabel(j.type)) ||
          visits.some((v) => v.job_id === j.id && crew(v).some((p) => find(p.name, p.phone_number)))),
    )
    .sort((a, b) => Number(pending.includes(b)) - Number(pending.includes(a)));
  const personRows = (id: number, d: string) =>
    visits.filter((v) => v.work_date === d && v.installers.some((p) => p.id === id));
  const people = [
    ...new Map([...data.ips, ...visits.flatMap((v) => v.installers)].map((p) => [p.id, p])).values(),
  ];
  const free = people.filter((p) => !visibleDays.some((d) => personRows(p.id, d).length));
  const available = people.filter(
    (p) =>
      (!q ||
        find(p.name, p.phone_number) ||
        visits.some((v) => v.installers.some((i) => i.id === p.id) && find(nameFor(data, v.job_id)))) &&
      (filter === "all" || (filter === "pending") === free.includes(p)),
  );
  const removable = visits.filter((v) => !v.locked && v.work_date >= today && visibleDays.includes(v.work_date));
  const site = (j: RosterJob) => (
    <div className="space-y-1">
      <Link to={"/dashboard/jobs/" + j.id} className="font-semibold text-primary hover:underline">
        {j.name}
      </Link>
      <p className="text-xs text-muted-foreground">
        {j.customer_city} {jobTypeLabel(j.type)}
      </p>
      <p className="text-xs text-muted-foreground">{j.supervisor_name || "No primary supervisor"}</p>
    </div>
  );
  const visitCard = (v: Visit, installerId?: number) => {
    const j = jobs.find((item) => item.id === v.job_id)!;
    const locked = v.locked || v.work_date < today;
    return (
      <button
        type="button"
        key={v.key}
        onClick={() => setEdit({ job: j, day: v.work_date, visit: v })}
        disabled={locked}
        className={
          "block w-full space-y-1 rounded-lg border-l-4 p-2 text-left text-xs enabled:hover:ring-1 enabled:hover:ring-primary " +
          (crew(v).length ? "border-primary/50 bg-muted/70" : "border-warning bg-warning/10")
        }
      >
        <span className="flex flex-wrap items-center gap-1 font-semibold tabular-nums">
          {locked && <Lock className="size-3" />}
          {hours(v)}
        </span>
        {byPerson && <span className="block font-medium">{j.name}</span>}
        {v.installers
          .filter((p) => !installerId || p.id === installerId)
          .map((p) => {
            const status = data.entries.find((e) => e.id === p.entry_id)?.status;
            return (
              <span key={p.id} className="flex flex-wrap items-center justify-between gap-1">
                {!byPerson && <span className="text-sm">{p.name}</span>}
                {status && (
                  <StatusBadge status={ROSTER_STATUS_TONE[status]}>{ROSTER_STATUS_LABEL[status]}</StatusBadge>
                )}
              </span>
            );
          })}
        {v.supervisors.map((p) => (
          <span key={p.id} className="block text-sm">
            {p.name} · <span>Supervisor</span>
          </span>
        ))}
        {v.vendors.map((p) => (
          <span key={p.phone_number} className="block text-sm">
            {p.name} · <span>Vendor</span>
          </span>
        ))}
        {!crew(v).length && <span className="block text-warning">Add people</span>}
      </button>
    );
  };
  const cell = (j: RosterJob, d: string) => {
    const items = forSite(j, d);
    const add = eligible(j, d, today);
    return (
      <div
        className="space-y-2"
        onDragOver={(e) => {
          if (add) e.preventDefault();
        }}
        onDrop={(e) => {
          e.preventDefault();
          const id = Number(e.dataTransfer.getData("application/x-installer"));
          if (add && data.ips.some((p) => p.id === id && p.admin_ids?.includes(j.admin_assigned ?? -1)))
            setEdit({ job: j, day: d, installer: id });
          else toast.error("Choose an installer linked to this supervisor.");
        }}
      >
        {items.map((v) => visitCard(v))}
        {add ? (
          <button
            type="button"
            className="flex min-h-11 w-full items-center justify-center gap-1 rounded-lg border border-dashed text-sm font-medium text-primary hover:bg-muted"
            aria-label={`Add work for ${j.name} on ${formatDay(d)}`}
            onClick={() => setEdit({ job: j, day: d })}
          >
            <Plus className="size-4" />
            Add work
          </button>
        ) : (
          !items.length && <span className="text-sm text-muted-foreground">—</span>
        )}
      </div>
    );
  };
  const scheduleRows = byPerson
    ? available.map((p) => ({
        id: p.id,
        title: (
          <>
            <p className="font-semibold">{p.name}</p>
            <p className="text-xs text-muted-foreground">{p.phone_number}</p>
          </>
        ),
        cells: (d: string) =>
          personRows(p.id, d).length ? (
            personRows(p.id, d).map((v) => visitCard(v, p.id))
          ) : (
            <span className="text-sm text-muted-foreground">No work planned</span>
          ),
      }))
    : shown.map((j) => ({ id: j.id, title: site(j), cells: (d: string) => cell(j, d) }));
  const tabs = byPerson
    ? [
        ["All installers", people.length],
        ["No work planned", free.length],
        ["Scheduled", people.length - free.length],
      ]
    : [
        ["All jobs", rows.length],
        ["Needs planning", pending.length],
        ["Scheduled", rows.length - pending.length],
      ];
  return (
    <div className="min-w-0 space-y-2 sm:space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight sm:text-3xl">Work plan</h1>
          <p className="text-sm text-muted-foreground">
            {formatDay(start)} – {formatDay(days[6])} · IST
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {undo && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setReview({ title: "Undo last change", changes: undo })}
            >
              <Undo2 />
              Undo
            </Button>
          )}
          <Button variant="outline" size="sm" aria-expanded={extras} onClick={() => setExtras(!extras)}>
            More options
          </Button>
        </div>
      </header>
      {isError && (
        <p role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">
          This week could not be refreshed. You are looking at the last work plan that loaded, which may be out of date.
          <Button size="sm" variant="outline" disabled={isFetching} onClick={() => refetch()}>Try again</Button>
        </p>
      )}
      {!isError && isFetching && fresh !== data && (
        <p role="status" className="text-sm text-muted-foreground">Loading this week…</p>
      )}
      {extras && (
        <section className="space-y-3 rounded-xl border bg-card p-4">
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={download.isPending} onClick={() => download.mutate()}>
              Download spreadsheet
            </Button>
            {single && (
              <Button
                variant="outline"
                disabled={copy.isPending || selected < today}
                onClick={() => copy.mutate(1)}
              >
                Copy yesterday
              </Button>
            )}
            <Button variant="outline" disabled={copy.isPending || start < today} onClick={() => copy.mutate(7)}>
              Copy previous week
            </Button>
            {!jobFilter && !q && filter === "all" && !byPerson && (
              <Button
                variant="outline"
                className="text-destructive"
                disabled={!removable.length}
                onClick={() =>
                  setReview({
                    title: "Clear planned work",
                    changes: { remove: removable.map((v) => v.key), add: [] },
                  })
                }
              >
                {single ? "Clear this day" : "Clear this week"} ({removable.length})
              </Button>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            Copy and export use the selected supervisor and job, regardless of search. Extra work is managed
            here, outside Google Sheets.
          </p>
          {(user?.is_superadmin || user?.is_dev) && <SheetSyncCard refreshKeys={["roster", "jobs"]} />}
        </section>
      )}
      <div className="sticky top-14 z-[5] space-y-2 border-b bg-background pb-3 pt-1">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="icon" aria-label="Previous week" onClick={() => go(addDays(start, -7))}>
            <ChevronLeft />
          </Button>
          <Input
            className="h-11 w-36 flex-1 sm:max-w-44"
            aria-label="Go to date"
            type="date"
            value={single ? selected : start}
            onChange={(e) => go(e.target.value)}
          />
          <Button variant="outline" size="sm" onClick={() => go(today)}>
            Today
          </Button>
          <Button variant="outline" size="icon" aria-label="Next week" onClick={() => go(addDays(start, 7))}>
            <ChevronRight />
          </Button>
          {!mobile && (
            <div className="ml-auto flex gap-1">
              {["Day", "Week"].map((label, i) => (
                <Button
                  key={label}
                  variant={daily === (i === 0) ? "default" : "outline"}
                  aria-pressed={daily === (i === 0)}
                  onClick={() => setDaily(!i)}
                >
                  {label}
                </Button>
              ))}
            </div>
          )}
        </div>
        {single && (
          <div className="grid grid-cols-7 gap-1">
            {days.map((d) => (
              <button
                key={d}
                type="button"
                aria-pressed={d === selected}
                onClick={() => setSelected(d)}
                className="rounded-md py-1 text-xs aria-pressed:bg-primary aria-pressed:text-primary-foreground"
              >
                {fromIso(d).toLocaleDateString(locale(), { weekday: "short" })}
                <strong className="block text-base">{fromIso(d).getDate()}</strong>
                <span
                  className={
                    "mx-auto block size-1.5 rounded-full " +
                    (visits.some((v) => v.work_date === d) ? "bg-current" : "")
                  }
                />
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="View work plan"
          className={selectStyle}
          value={byPerson ? "person" : "site"}
          onChange={(e) => {
            setByPerson(e.target.value === "person");
            setFilter("all");
          }}
        >
          <option value="site">By job</option>
          <option value="person">By installer</option>
        </select>
        {manager && (
          <select
            className={selectStyle + " flex-1 sm:max-w-56"}
            aria-label="Supervisor"
            value={supervisor}
            onChange={(e) => {
              const next = new URLSearchParams(params);
              next.delete("job");
              if (e.target.value) next.set("admin_id", e.target.value);
              else next.delete("admin_id");
              setParams(next);
              setUndo(undefined);
              setFilter("all");
              setSearch("");
            }}
          >
            <option value="">All supervisors</option>
            {data.admins.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        )}
        <div className="relative w-full sm:w-auto sm:flex-1">
          <Search className="absolute left-3 top-3 size-5 text-muted-foreground" />
          <Input
            type="search"
            className="h-11 pl-10"
            aria-label="Search work plan"
            placeholder="Job, person or phone"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        {jobFilter && (
          <Button
            variant="outline"
            onClick={() => {
              const next = new URLSearchParams(params);
              next.delete("job");
              setParams(next);
            }}
          >
            Show all jobs
          </Button>
        )}
      </div>
      <div className="grid grid-cols-3 gap-2">
        {tabs.map(([label, count], i) => {
          const value = ["all", "pending", "scheduled"][i];
          return (
            <button
              key={value}
              type="button"
              className="flex flex-col items-start justify-between rounded-xl border bg-card px-3 py-2 text-left text-xs aria-pressed:border-primary aria-pressed:bg-primary/5 sm:flex-row sm:items-center sm:p-4 sm:text-base"
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              <span>{label}</span>
              <strong className={"text-xl tabular-nums " + (i === 1 ? "text-warning" : "")}>{count}</strong>
            </button>
          );
        })}
      </div>
      {!single && !byPerson && !!data.ips.length && (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">Drag an installer to a day</summary>
          <div className="mt-2 flex max-h-32 flex-wrap gap-2 overflow-auto">
            {data.ips.map((p) => (
              <span
                key={p.id}
                draggable
                onDragStart={(e) => e.dataTransfer.setData("application/x-installer", String(p.id))}
                className="flex cursor-grab items-center gap-1 rounded-md border bg-card p-2"
              >
                <GripVertical className="size-4" />
                {p.name}
              </span>
            ))}
          </div>
        </details>
      )}
      {!scheduleRows.length ? (
        <p role="status" className="rounded-xl border p-8 text-center text-muted-foreground">
          No matches. Try another date or filter.
        </p>
      ) : single ? (
        <section className="space-y-3">
          <h2 className="font-semibold">
            {formatDay(selected)} {selected === today && <span>· Today</span>}
          </h2>
          {scheduleRows.map((row) => (
            <article key={row.id} className="space-y-3 rounded-xl border bg-card p-4">
              <div>{row.title}</div>
              {row.cells(selected)}
            </article>
          ))}
        </section>
      ) : (
        <div className="max-h-[65dvh] overflow-auto rounded-xl border">
          <table className="w-full min-w-[64rem] table-fixed border-separate border-spacing-0 text-sm">
            <caption className="sr-only">Weekly work plan</caption>
            <thead className="sticky top-0 z-[3] bg-muted">
              <tr>
                <th className="sticky left-0 w-44 bg-muted p-3 text-left">{byPerson ? "Installer" : "Job"}</th>
                {days.map((d) => (
                  <th
                    key={d}
                    className={"border-l p-2 " + (d === today ? "bg-primary text-primary-foreground" : "")}
                  >
                    {formatDay(d)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {scheduleRows.map((row) => (
                <tr key={row.id}>
                  <th
                    scope="row"
                    className="sticky left-0 z-[2] border-t bg-card p-3 text-left align-top font-normal"
                  >
                    {row.title}
                  </th>
                  {days.map((d) => (
                    <td
                      key={d}
                      className={
                        "space-y-2 border-l border-t p-2 align-top " + (d === today ? "bg-primary/5" : "bg-card")
                      }
                    >
                      {row.cells(d)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Dialog
        open={!!edit}
        onOpenChange={(open) => {
          if (!open && !review) close();
        }}
      >
        <DialogContent
          className="flex max-h-[92dvh] flex-col overflow-hidden sm:max-w-xl"
          onPointerDownOutside={(e) => e.preventDefault()}
        >
          {edit && <Editor data={data} edit={edit} review={setReview} saveNow={(changes) => save.mutate(changes)} saving={save.isPending} problem={problem} close={close} />}
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!review}
        onOpenChange={(open) => {
          if (!open && !save.isPending) {
            setReview(undefined);
            setProblem("");
          }
        }}
      >
        <DialogContent showCloseButton={!save.isPending} className="flex max-h-[90dvh] flex-col overflow-hidden">
          {review && (
            <>
              <DialogHeader>
                <DialogTitle>{review.title}</DialogTitle>
                <DialogDescription>
                  Only the work listed below will change. Other planned work stays in place.
                </DialogDescription>
              </DialogHeader>
              <div className="min-h-0 space-y-3 overflow-auto text-sm">
                {review.changes.remove.length > 0 && (
                  <section>
                    <h3 className="font-semibold text-destructive">Remove ({review.changes.remove.length})</h3>
                    {review.changes.remove.map((k) => {
                      const v = data.visits.find((item) => item.key === k);
                      return (
                        <div key={k} className="border-b py-2">
                          {v ? (
                            <>
                              <p className="font-medium">
                                {nameFor(data, v.job_id)} · {formatDay(v.work_date)}
                              </p>
                              <p>
                                {hours(v)} ·{" "}
                                {crew(v)
                                  .map((p) => p.name)
                                  .join(", ")}
                              </p>
                            </>
                          ) : (
                            <p>Work outside this view</p>
                          )}
                        </div>
                      );
                    })}
                  </section>
                )}
                {review.changes.add.length > 0 && (
                  <section>
                    <h3 className="font-semibold">Schedule ({review.changes.add.length})</h3>
                    {review.changes.add.map((v, i) => {
                      const names = [
                        ...v.ip_ids.map((id) => data.ips.find((p) => p.id === id)?.name || "#" + id),
                        ...v.supervisor_ids.map(
                          (id) =>
                            data.supervisors.find((p) => p.id === id)?.name ||
                            data.visits.flatMap((row) => row.supervisors).find((p) => p.id === id)?.name ||
                            "#" + id,
                        ),
                        ...v.vendors.map((p) => p.name),
                      ];
                      return (
                        <div key={i} className="border-b py-2">
                          <p className="font-medium">
                            {nameFor(data, v.job_id)} · {formatDay(v.work_date)}
                          </p>
                          {review.title === "Copy work" && review.changes.add.length > 1 && (
                            <Button
                              className="float-right"
                              variant="ghost"
                              aria-label="Skip this work"
                              onClick={() => {
                                setProblem("");
                                setReview({
                                  ...review,
                                  changes: { remove: [], add: review.changes.add.filter((item) => item !== v) },
                                });
                              }}
                            >
                              <X />
                            </Button>
                          )}
                          <p>
                            {hours(v)} · {names.join(", ") || "Unassigned"}
                          </p>
                        </div>
                      );
                    })}
                  </section>
                )}
              </div>
              {preview.isFetching && <p role="status">Checking availability…</p>}
              {(problem || preview.error) && (
                <p role="alert" className="text-sm text-destructive">
                  {problem || getApiErrorMessage(preview.error, "Check the times and people, then try again.")}
                </p>
              )}
              <div className="flex justify-end gap-2 [&_button]:h-11">
                <Button
                  variant="outline"
                  disabled={save.isPending}
                  onClick={() => {
                    setReview(undefined);
                    setProblem("");
                  }}
                >
                  Back
                </Button>
                <Button
                  variant={review.changes.add.length ? "default" : "destructive"}
                  disabled={save.isPending || preview.isFetching || !preview.isSuccess}
                  onClick={() => save.mutate(review.changes)}
                >
                  {save.isPending ? "Saving…" : review.changes.add.length ? "Save work plan" : "Confirm removal"}
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
