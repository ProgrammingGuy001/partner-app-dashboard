import React, { useCallback, useEffect, useRef, useState } from "react";
import { Linking, View } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import Ionicons from "@react-native-vector-icons/ionicons";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { dashboardApi } from "../../api/dashboardApi";
import { useDashboardStore } from "../../store/dashboardStore";
import { useTheme } from "../../hooks/useTheme";
import { todayISO } from "../../util/isoDate";
import { getApiErrorMessage } from "../../api/apiErrors";
import { Card } from "../common/Primitives";
import { typography } from "../../theme/designSystem";

// Mirrors JOBS_TTL in store/dashboardStore.js — refocusing inside this window
// reuses what is on screen instead of refetching.
const ROSTER_STALE_MS = 90_000;

// The backend decides where the day stands (app/routes/roster.py::_entry_status).
// Each state gets one sentence and one primary action, same words as the web app.
const STATE_COPY = {
  blocked: {
    headline: "Job not ready",
    body: "You cannot check in yet. Open the job to see why.",
    action: "open_job",
    actionLabel: "Open job",
  },
  scheduled: {
    headline: "Check in not open yet",
    body: (entry) => `Check in opens at ${entry.slot_start}.`,
    action: "open_job",
    actionLabel: "Open job",
  },
  // Check-in starts or resumes the job, so the words follow the job's status.
  check_in_open: {
    headline: "Job not started",
    body: "Take a photo at the site. Checking in starts the job.",
    action: "check_in",
    actionLabel: "Check in and start work",
  },
  check_in_open_paused: {
    headline: "Paused",
    body: "Take a photo at the site to carry on.",
    action: "check_in",
    actionLabel: "Check in to resume work",
  },
  check_in_open_started: {
    headline: "Check in now",
    body: "Take a photo at the site to begin.",
    action: "check_in",
    actionLabel: "Check in",
  },
  checked_in: {
    headline: "You are on site",
    body: "Do the checklist. When you leave, send your report and check out.",
    action: "open_job",
    actionLabel: "Open job",
    secondary: "check_out",
    secondaryLabel: "Check out",
  },
  report_due: {
    headline: "Send your report",
    body: "Your time on this job is over. Send the report and check out.",
    action: "check_out",
    actionLabel: "Send report and check out",
  },
  completed: {
    headline: "Checked out",
    body: "Your check out and report are saved.",
    action: "open_job",
    actionLabel: "Open job",
  },
  auto_closed: {
    headline: "Checked out for you",
    body: "The app checked you out. Tell your supervisor if this is wrong.",
    action: "open_job",
    actionLabel: "Open job",
  },
  missed: {
    headline: "You missed check in",
    body: "No check in was saved for this time.",
    action: "open_job",
    actionLabel: "Open job",
  },
};

const copyFor = (entry) => {
  if (entry.status !== "check_in_open") return STATE_COPY[entry.status] || STATE_COPY.scheduled;
  const jobStatus = entry.job?.status;
  if (jobStatus === "paused") return STATE_COPY.check_in_open_paused;
  if (jobStatus === "in_progress") return STATE_COPY.check_in_open_started;
  return STATE_COPY.check_in_open;
};

// What needs attention first, not whatever sits earliest in the day.
const PRIORITY = ["check_in_open", "report_due", "checked_in", "blocked", "scheduled", "missed", "completed", "auto_closed"];

const pickEntry = (entries) =>
  [...entries].sort(
    (a, b) => PRIORITY.indexOf(a.status) - PRIORITY.indexOf(b.status) || String(a.slot_start ?? a.slot_number).localeCompare(String(b.slot_start ?? b.slot_number)),
  )[0];

const TodayCard = ({ onAction }) => {
  const { colors } = useTheme();
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const lastLoadedRef = useRef(0);
  // A successful attendance submission changes the day-state — reload then.
  const attendanceVersion = useDashboardStore((state) => state.attendanceVersion);
  const getJobDetailFromCache = useDashboardStore((state) => state.getJobDetailFromCache);

  const load = useCallback(async () => {
    try {
      const data = await dashboardApi.getRoster({ dateFrom: todayISO(), dateTo: todayISO() });
      setEntries(data.entries || []);
      setError("");
      lastLoadedRef.current = Date.now();
    } catch (err) {
      // A roster outage must not hide the dashboard — say so and offer a retry.
      setError(getApiErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load, attendanceVersion]);

  // Refetch on screen refocus, but only once what is shown has gone stale.
  useFocusEffect(
    useCallback(() => {
      if (Date.now() - lastLoadedRef.current > ROSTER_STALE_MS) load();
    }, [load]),
  );

  if (loading) {
    return (
      <Card className="mt-4">
        <View className="h-4 w-20 rounded bg-muted" />
        <View className="mt-3 h-5 w-48 rounded bg-muted" />
        <View className="mt-5 h-12 w-full rounded-xl bg-muted" />
      </Card>
    );
  }

  if (error && entries.length === 0) {
    return (
      <Card className="mt-4">
        <Text style={typography.title3} className="text-foreground">Could not load your schedule</Text>
        <Text style={typography.callout} className="mt-1 text-muted-foreground">{error}</Text>
        <Button variant="outline" className="mt-3" onPress={() => { setLoading(true); load(); }}>
          Try again
        </Button>
      </Card>
    );
  }

  if (entries.length === 0) {
    return (
      <Card className="mt-4">
        <Text style={typography.title3} className="text-foreground">No job today</Text>
        <Text style={typography.callout} className="mt-1 text-muted-foreground">
          Your supervisor has not scheduled a job for you today. Your jobs are below.
        </Text>
      </Card>
    );
  }

  const entry = pickEntry(entries);
  const copy = copyFor(entry);
  // The roster does not carry checklists; the job screen caches them once opened.
  const cachedJob = getJobDetailFromCache(entry.job_id)?.job;
  const noChecklist = Boolean(cachedJob) && !cachedJob._partialError && !(cachedJob.checklists || []).length;
  const supervisorPhone = entry.job?.supervisor_phone;
  const body = typeof copy.body === "function" ? copy.body(entry) : copy.body;
  const remaining = entries.length - 1;

  return (
    <Card className="mt-4">
      {error ? (
        <View className="mb-3 gap-2">
          <Text style={typography.callout} className="text-warning-muted-foreground">
            Showing your saved schedule. Latest changes could not be loaded.
          </Text>
          <Button variant="outline" onPress={load}>Try again</Button>
        </View>
      ) : null}
      <Text style={typography.callout} className="font-semibold text-muted-foreground">Today</Text>
      <Text style={typography.title1} className="mt-1 text-foreground">{copy.headline}</Text>
      <Text style={typography.callout} className="mt-1 text-muted-foreground">{body}</Text>

      <View className="mt-3 gap-1.5">
        <Text style={typography.bodyStrong} className="text-foreground" numberOfLines={2}>{entry.job?.name}</Text>
        <View className="flex-row items-center gap-2">
          <Ionicons name="time-outline" size={typography.body.fontSize} color={colors.textMuted} />
          <Text style={typography.callout} className="text-muted-foreground">{entry.slot_start}–{entry.slot_end}</Text>
        </View>
        <View className="flex-row items-center gap-2">
          <Ionicons name="location-outline" size={typography.body.fontSize} color={colors.textMuted} />
          <Text style={typography.callout} className="flex-1 text-muted-foreground" numberOfLines={1}>
            {entry.job?.service_location || entry.job?.customer_city || "Location not set"}
          </Text>
        </View>
      </View>

      {noChecklist ? (
        <View className="mt-3 gap-2">
          <Text style={typography.callout} className="text-warning-muted-foreground">
            Your supervisor has not added a checklist yet. Call your supervisor.
          </Text>
          {supervisorPhone ? (
            <Button
              variant="outline"
              onPress={() => Linking.openURL(`tel:${supervisorPhone}`)}
              accessibilityRole="link"
              accessibilityLabel={`Call your supervisor ${supervisorPhone}`}
            >
              Call your supervisor
            </Button>
          ) : null}
        </View>
      ) : null}

      <Button size="lg" className="mt-4" onPress={() => onAction?.(copy.action, entry)}>
        {copy.actionLabel}
      </Button>

      {copy.secondary ? (
        <Button variant="outline" className="mt-2" onPress={() => onAction?.(copy.secondary, entry)}>
          {copy.secondaryLabel}
        </Button>
      ) : null}

      {remaining > 0 ? (
        <Button variant="ghost" className="mt-2" onPress={() => onAction?.("roster", entry)}>
          See {remaining} more today
        </Button>
      ) : null}
    </Card>
  );
};

export default TodayCard;
