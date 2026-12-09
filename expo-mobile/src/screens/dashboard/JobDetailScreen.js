import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  RefreshControl,
  ScrollView,
  View,
  Linking,
} from "react-native";
import * as Haptics from "expo-haptics";
import * as DocumentPicker from "expo-document-picker";
import { SafeAreaView } from "react-native-safe-area-context";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";
import JobDetails, { JobContact } from "../../components/dashboard/JobDetails";
import BillingSection from "../../components/dashboard/BillingSection";
import { useAuthStore } from "../../store/authStore";
import Loader from "../../components/common/Loader";
import { useFocusEffect } from "@react-navigation/native";
import { dashboardApi } from "../../api/dashboardApi";
import { grnApi } from "../../api/grnApi";
import { useDashboardStore } from "../../store/dashboardStore";
import { useToast } from "../../hooks/useToast";
import { useTheme } from "../../hooks/useTheme";
import { JOB_STATUS_LABELS, ROUTES } from "../../util/constants";
import {
  DOCUMENT_LABELS,
  closureDocuments,
  completionDocumentLink,
} from "../../util/jobDocuments";
import Ionicons from "@react-native-vector-icons/ionicons";
import { Card, Notice, StatusBadge } from '../../components/common/Primitives';
import { getApiErrorMessage } from '../../api/apiErrors';
import { todayISO } from '../../util/isoDate';
import { spacing } from '../../theme/designSystem';

// A heading that opens and closes its content (web uses <details>).
const Collapsible = ({ title, children, colors }) => {
  const [open, setOpen] = useState(false);
  return (
    <Card className="mt-4 gap-4">
      <Button
        variant="ghost"
        size="lg"
        onPress={() => setOpen((value) => !value)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        className="justify-between"
      >
        <Text>{title}</Text>
        <Ionicons name={open ? "chevron-up" : "chevron-down"} size={20} color={colors.textMuted} />
      </Button>
      {open ? children : null}
    </Card>
  );
};

// Bottom padding so the last card scrolls clear of the screen edge (40px).
const SCROLL_BOTTOM_PADDING = spacing.xl + spacing.xs;

const JobDetailScreen = ({ navigation, route }) => {
  const id = Number(route.params?.id);
  const toast = useToast();
  const { colors } = useTheme();
  const { getJobDetailFromCache, cacheJobDetail } = useDashboardStore();
  const user = useAuthStore((s) => s.user);
  const isExternalIP = user?.is_internal === false;
  const isMountedRef = useRef(true);

  useEffect(() => {
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const cached = getJobDetailFromCache(id);
  const [loading, setLoading] = useState(!cached);
  const [job, setJob] = useState(cached?.job ?? null);
  const [jobError, setJobError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [uploadingDocument, setUploadingDocument] = useState(null);
  const [paperwork, setPaperwork] = useState(null);
  const [paperworkError, setPaperworkError] = useState("");
  const [todayEntry, setTodayEntry] = useState(null);
  const [rosterError, setRosterError] = useState("");
  const hasValidJobId = Number.isInteger(id) && id > 0;
  const checklists = Array.isArray(job?.checklists) ? job.checklists : [];
  const startReady = !job?._partialError && checklists.length > 0;
  const requiredCompletionDocuments = closureDocuments(job?.type);
  const allCompletionDocumentsAttached = requiredCompletionDocuments.every((slot) =>
    completionDocumentLink(job, slot),
  );

  const fetchJobDetails = useCallback(async (force = false) => {
    if (!hasValidJobId) {
      toast.error("This job could not be opened");
      navigation.goBack();
      return null;
    }

    try {
      const response = await dashboardApi.getJob(id, { force });
      const baseJob = response.job || response.data;
      const jobData = response.checklistsError ? { ...baseJob, _partialError: response.checklistsError } : baseJob;
      if (isMountedRef.current) {
        setJob(jobData);
        setJobError(null);
      }
      return jobData;
    } catch (error) {
      if (isMountedRef.current) {
        const message = getApiErrorMessage(error);
        setJobError({ message, status: error.status });
        toast.error(message);
      }
      return null;
    }
  }, [id, hasValidJobId, toast, navigation]);


  useEffect(() => {
    if (!hasValidJobId) {
      setLoading(false);
      return;
    }
    if (cached) return;

    (async () => {
      if (isMountedRef.current) setLoading(true);
      const jobData = await fetchJobDetails();
      if (jobData) cacheJobDetail(id, jobData);
      if (isMountedRef.current) setLoading(false);
    })();
  }, [id, hasValidJobId, cached, fetchJobDetails, cacheJobDetail]);

  // Today's roster entry for this job decides whether Check in or Check out is offered.
  const loadTodayEntry = useCallback(async () => {
    if (!hasValidJobId) return;
    try {
      const data = await dashboardApi.getRoster({ dateFrom: todayISO(), dateTo: todayISO() });
      const entries = (data.entries || []).filter((entry) => entry.job_id === id || entry.job?.id === id);
      const rank = (status) => ["report_due", "checked_in", "check_in_open"].indexOf(status);
      const open = entries.filter((entry) => rank(entry.status) >= 0).sort((a, b) => rank(a.status) - rank(b.status));
      if (isMountedRef.current) {
        setTodayEntry(open[0] ?? null);
        setRosterError("");
      }
    } catch (error) {
      if (isMountedRef.current) setRosterError(getApiErrorMessage(error));
    }
  }, [id, hasValidJobId]);

  useFocusEffect(useCallback(() => { loadTodayEntry(); }, [loadTodayEntry]));

  const handleRefresh = useCallback(async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setRefreshing(true);
    const [jobData] = await Promise.all([fetchJobDetails(true), loadTodayEntry()]);
    if (jobData) cacheJobDetail(id, jobData);
    setRefreshing(false);
  }, [id, fetchJobDetails, cacheJobDetail, loadTodayEntry]);

  const handleRetry = async () => {
    setLoading(true);
    const jobData = await fetchJobDetails(true);
    if (jobData) cacheJobDetail(id, jobData);
    if (isMountedRef.current) setLoading(false);
  };


  const handleStartJob = async () => {
    setStarting(true);
    try {
      await dashboardApi.startJob(id);
      toast.success(job.status === "paused" ? "Job resumed" : "Job started");
      const jobData = await fetchJobDetails(true);
      if (jobData) cacheJobDetail(id, jobData);
    } catch (error) {
      toast.error(getApiErrorMessage(error));
    } finally {
      if (isMountedRef.current) setStarting(false);
    }
  };

  const isGrnJob = job?.type === "grn";
  useEffect(() => {
    if (!isGrnJob || !hasValidJobId) return;
    let cancelled = false;
    grnApi
      .getJobPaperwork(id)
      .then((data) => { if (!cancelled) { setPaperwork(data); setPaperworkError(""); } })
      .catch((error) => { if (!cancelled) { setPaperwork(null); setPaperworkError(getApiErrorMessage(error)); } });
    return () => { cancelled = true; };
  }, [isGrnJob, hasValidJobId, id]);

  const handleFinishJob = async () => {
    setFinishing(true);
    try {
      await dashboardApi.finishJob(id);
      toast.success("Job handed over");
      const jobData = await fetchJobDetails(true);
      if (jobData) cacheJobDetail(id, jobData);
    } catch (error) {
      // The backend names the missing closure document, so surface it verbatim.
      toast.error(getApiErrorMessage(error));
    } finally {
      if (isMountedRef.current) setFinishing(false);
    }
  };

  const handleCompletionDocumentUpload = async (slot) => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: [
          "application/pdf",
          "image/jpeg",
          "image/png",
          "application/msword",
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          ...(slot === "project_report"
            ? ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]
            : []),
        ],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (result.canceled) return;
      setUploadingDocument(slot);
      await dashboardApi.uploadCompletionDocument(id, slot, result.assets?.[0]);
      const jobData = await fetchJobDetails(true);
      if (jobData) cacheJobDetail(id, jobData);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      toast.success(`${DOCUMENT_LABELS[slot]} attached`);
    } catch (error) {
      toast.error(getApiErrorMessage(error));
    } finally {
      if (isMountedRef.current) setUploadingDocument(null);
    }
  };

  if (loading) {
    return <Loader fullScreen text="Loading job…" />;
  }

  if (!job) {
    return (
      <SafeAreaView className="flex-1 bg-background">
        <View className="flex-1 items-center justify-center gap-3 p-6">
          <Text className="text-xl font-bold text-foreground">
            {jobError?.status === 404 ? "Job not found" : "Could not load job"}
          </Text>
          {jobError?.message ? <Notice tone="danger" title="Job unavailable" message={jobError.message} /> : null}
          {jobError?.status !== 404 && (
            <Button variant="outline" size="lg" onPress={handleRetry}><Text>Try again</Text></Button>
          )}
          <Button size="lg" onPress={() => navigation.goBack()}>
            <Text>Back to jobs</Text>
          </Button>
        </View>
      </SafeAreaView>
    );
  }

  const canStart = job.status === "created" || job.status === "paused";
  const canFinish = job.status === "in_progress";
  const statusTone = job.status === "completed" ? "success" : canFinish || job.status === "paused" ? "warning" : "neutral";
  const openGrn = () =>
    // popTo, not navigate: v7 navigate would push a second MainTabs on the stack.
    navigation.popTo(ROUTES.MAIN_TABS, {
      screen: ROUTES.SITE_GRN,
      params: { jobId: job.id, salesOrder: job.sales_order },
    });
  const confirmFinish = () =>
    Alert.alert(
      "Hand over this job?",
      "Only do this when all work is done and the customer has checked it. This closes the job.",
      [
        { text: "No, go back", style: "cancel" },
        { text: "Yes, hand over", onPress: handleFinishJob },
      ],
    );
  // Same intent shape as the Today card; popTo because navigate would push a second MainTabs.
  const openAttendance = () =>
    navigation.popTo(ROUTES.MAIN_TABS, {
      screen: ROUTES.CHECK_IN,
      params: {
        intent: {
          rosterEntryId: todayEntry.id,
          jobId: job.id,
          attendanceType: todayEntry.status === "check_in_open" ? "check_in" : "check_out",
          at: Date.now(),
        },
      },
    });

  return (
    <SafeAreaView className="flex-1 bg-background">
      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: spacing.md,
          paddingTop: spacing.sm,
          paddingBottom: SCROLL_BOTTOM_PADDING,
        }}
        contentInsetAdjustmentBehavior="automatic"
        // Keep the code inputs visible above the keyboard (iOS; Android resizes the window).
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }
      >
        <View className="mb-4 items-start gap-2">
          <StatusBadge label={JOB_STATUS_LABELS[job.status] || job.status} tone={statusTone} />
          <Text className="text-2xl font-extrabold text-foreground">{job.name}</Text>
        </View>

        <JobContact job={job} />

        {job._partialError ? (
          <View className="mt-4 gap-2">
            <Notice tone="warning" title="The job loaded, but its checklists did not" message={getApiErrorMessage(job._partialError)} />
            <Button variant="outline" size="lg" onPress={handleRefresh}><Text>Try again</Text></Button>
          </View>
        ) : null}
        {paperworkError ? <Notice tone="warning" title="Order paperwork unavailable" message={paperworkError} className="mt-4" /> : null}

        {canStart && (
          <Card className="mt-4 gap-4">
            <Text className="text-lg font-extrabold text-foreground">Next: start the job</Text>
            {!startReady ? (
              <Text className="text-base text-warning">
                {job._partialError
                  ? "Checklists did not load. Try again before starting."
                  : "No checklist is added yet. Ask your supervisor to add one, then you can start."}
              </Text>
            ) : null}
            <Button size="lg" onPress={handleStartJob} disabled={starting || !startReady} loading={starting}>
              <Text>{starting ? "Starting…" : job.status === "paused" ? "Resume job" : "Start job"}</Text>
            </Button>
          </Card>
        )}

        {canFinish && (
          <Card className="mt-4 gap-3">
            <Text className="text-lg font-extrabold text-foreground">Next: do the checklist</Text>
            {checklists.length ? (
              checklists.map((checklist, index) => (
                <Button
                  key={checklist.id}
                  variant={index === 0 ? "default" : "outline"}
                  size="lg"
                  onPress={() =>
                    navigation.navigate(ROUTES.CHECKLIST, { jobId: job.id, checklistId: checklist.id })
                  }
                  accessibilityLabel={`Open checklist: ${checklist.name}`}
                  className="justify-between"
                >
                  <Text className="flex-1" numberOfLines={2}>{checklist.name}</Text>
                  <Text>Open</Text>
                </Button>
              ))
            ) : (
              <Text className="text-base text-muted-foreground">
                {job._partialError ? "Checklists did not load. Try again above." : "No checklist is added yet. Ask your supervisor to add one."}
              </Text>
            )}
          </Card>
        )}

        {rosterError ? (
          <View className="mt-4 gap-2">
            <Notice tone="warning" title="Check in did not load" message={rosterError} />
            <Button variant="outline" size="lg" onPress={loadTodayEntry}><Text>Try again</Text></Button>
          </View>
        ) : null}
        {todayEntry ? (
          <Card className="mt-4 gap-3">
            <Text className="text-lg font-extrabold text-foreground">Today</Text>
            <Button size="lg" onPress={openAttendance}>
              <Text>{todayEntry.status === "check_in_open" ? "Check in" : "Send report and check out"}</Text>
            </Button>
          </Card>
        ) : null}

        {job.status === "completed" ? (
          <Text className="mt-4 text-lg font-bold text-success" accessibilityRole="text">This job is done.</Text>
        ) : null}

        {canFinish && (
          <Collapsible title="Hand over to customer" colors={colors}>
            <Text className="text-base text-muted-foreground">
              Only when all work is done and the customer has checked it. This closes the job.
            </Text>
            {requiredCompletionDocuments.map((slot) => {
              const link = completionDocumentLink(job, slot);
              const uploading = uploadingDocument === slot;
              return (
                <View key={slot} className="gap-2 rounded-xl border border-border p-3">
                  <Text className="text-base font-semibold text-foreground">{DOCUMENT_LABELS[slot]}</Text>
                  <Text className={`text-base ${link ? "text-success" : "text-warning"}`}>{link ? "Added" : "Not added yet"}</Text>
                  <Button
                    variant="outline"
                    size="lg"
                    onPress={() => handleCompletionDocumentUpload(slot)}
                    disabled={uploading}
                    loading={uploading}
                    accessibilityLabel={`${link ? "Replace" : "Add"} ${DOCUMENT_LABELS[slot]}`}
                  >
                    <Text>{uploading ? "Uploading…" : link ? "Replace file" : "Add file"}</Text>
                  </Button>
                  {link ? (
                    <Button variant="ghost" size="lg" onPress={() => Linking.openURL(link)} accessibilityRole="link">
                      <Text className="text-primary">See file</Text>
                    </Button>
                  ) : null}
                </View>
              );
            })}
            {!allCompletionDocumentsAttached ? <Text className="text-base text-muted-foreground">Add the documents above first.</Text> : null}
            <Button
              size="lg"
              onPress={confirmFinish}
              disabled={finishing || !allCompletionDocumentsAttached}
              loading={finishing}
            >
              <Text>{finishing ? "Handing over…" : "Hand over to customer"}</Text>
            </Button>
          </Collapsible>
        )}

        <Collapsible title="More details" colors={colors}>
          <JobDetails job={job} />

          {isGrnJob && paperwork ? (
            <View className="gap-2">
              <Text className="text-lg font-extrabold text-foreground">Order paperwork</Text>
              <Text className="text-base text-foreground">Sales order: {paperwork.sales_order || "Not set yet"}</Text>
              <Text className="text-base text-foreground">
                Repair order:{" "}
                {paperwork.repair_orders.length
                  ? paperwork.repair_orders.map((order) => order.name).join(", ")
                  : paperwork.lookup_error
                    ? "Could not reach Odoo"
                    : "None linked"}
              </Text>
              {paperwork.grns.length === 0 ? (
                <Text className="text-base text-muted-foreground">No GRN has been raised for this job yet.</Text>
              ) : (
                paperwork.grns.map((grn) => (
                  <Text key={grn.id} className="text-base text-foreground">
                    {grn.odoo_picking_name || grn.source_document}: {grn.status.replaceAll("_", " ")}
                    {grn.has_missing ? ", packages missing" : ""}
                  </Text>
                ))
              )}
              {paperwork.grns.some((grn) => grn.status === "pending") && (
                <Button variant="outline" size="lg" onPress={openGrn}><Text>Close pending GRN</Text></Button>
              )}
            </View>
          ) : null}

          <Button variant="outline" size="lg" onPress={openGrn} accessibilityLabel={`Open site GRN for ${job.name}`}>
            <Text>Upload GRN</Text>
          </Button>
          <Button
            variant="outline"
            size="lg"
            onPress={() =>
              navigation.popTo(ROUTES.MAIN_TABS, {
                screen: ROUTES.SITE_REQUISITE,
                params: { salesOrder: job.sales_order },
              })
            }
            accessibilityLabel={`Create a site requisite for ${job.name}`}
          >
            <Text>Missing part</Text>
          </Button>

          {isExternalIP && <BillingSection job={job} />}
        </Collapsible>
      </ScrollView>
    </SafeAreaView>
  );
};

export default JobDetailScreen;
