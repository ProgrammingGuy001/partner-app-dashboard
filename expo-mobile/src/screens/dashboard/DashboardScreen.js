import React, { useCallback, useEffect, useRef, useState } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as Haptics from "expo-haptics";
import { useFocusEffect } from "@react-navigation/native";
import JobList from "../../components/dashboard/JobList";
import DailyAttendance from "../../components/dashboard/DailyAttendance";
import TodayCard from "../../components/dashboard/TodayCard";
import { Notice } from '../../components/common/Primitives';
import ScreenHeader from "../../components/common/ScreenHeader";
import EmptyState, { SkeletonList } from "../../components/common/EmptyState";
import { Input } from "@/components/ui/input";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { dashboardApi } from "../../api/dashboardApi";
import { useDashboardStore } from "../../store/dashboardStore";
import { useAuthStore } from "../../store/authStore";
import { useToast } from "../../hooks/useToast";
import { useResponsive } from "../../hooks/useResponsive";
import { useTheme } from "../../hooks/useTheme";
import { ROUTES } from "../../util/constants";
import { getApiErrorMessage } from '../../api/apiErrors';
import { spacing, typography } from '../../theme/designSystem';

// Bottom padding so the last card scrolls clear of the floating tab bar (128px).
const LIST_BOTTOM_PADDING = spacing.xl * 4;

// Search only earns its place with a long list.
const SEARCH_FROM = 8;

// Opened from the Check in tab with nothing preselected.
const NO_INTENT = { attendanceType: "check_in" };

const getGreeting = () => {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
};

const DashboardScreen = ({ navigation }) => {
  const toast = useToast();
  const { px } = useResponsive();
  const { colors } = useTheme();
  const user = useAuthStore((state) => state.user);
  const firstName = user?.first_name || "there";
  const [searchTerm, setSearchTerm] = useState("");

  const {
    jobs,
    setJobs,
    setLoading: setStoreLoading,
    setError,
    error: jobsError,
    isJobsStale,
  } = useDashboardStore();
  const [loading, setLoading] = useState(jobs.length === 0);
  const [refreshing, setRefreshing] = useState(false);
  const hasJobsRef = useRef(jobs.length > 0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    return () => { isMountedRef.current = false; };
  }, []);

  const fetchJobs = useCallback(async (force = false) => {
    if (!force && !isJobsStale()) return;
    if (!hasJobsRef.current && isMountedRef.current) setLoading(true);
    setStoreLoading(true);
    try {
      const response = await dashboardApi.getJobs();
      const fetched = response.jobs || response.data || [];
      hasJobsRef.current = fetched.length > 0;
      if (isMountedRef.current) {
        setJobs(fetched);
        setError(null);
      }
    } catch (error) {
      const message = getApiErrorMessage(error);
      if (isMountedRef.current) {
        setError(message);
        toast.error(message);
      }
    } finally {
      if (isMountedRef.current) {
        setLoading(false);
        setStoreLoading(false);
      }
    }
  }, [isJobsStale, setJobs, setError, setStoreLoading, toast]);

  const handleRefresh = useCallback(async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (isMountedRef.current) setRefreshing(true);
    await fetchJobs(true);
    if (isMountedRef.current) setRefreshing(false);
  }, [fetchJobs]);

  // One CTA per day-state: check in/out opens the Check in tab, the rest are ordinary navigation.
  const handleTodayAction = useCallback((action, entry) => {
    if (action === "check_in" || action === "check_out") {
      // A new object each press so re-tapping re-opens the card.
      navigation.navigate(ROUTES.CHECK_IN, {
        intent: { rosterEntryId: entry.id, jobId: entry.job_id, attendanceType: action, at: Date.now() },
      });
      return;
    }
    if (action === "roster") {
      navigation.navigate(ROUTES.ROSTER);
      return;
    }
    navigation.navigate(ROUTES.JOB_DETAIL, { id: entry.job_id });
  }, [navigation]);

  const handlePress = useCallback((route, params) => {
    Haptics.selectionAsync();
    navigation.navigate(route, params);
  }, [navigation]);

  // Rendered elements, not component functions: a new component identity as
  // ListHeaderComponent would remount the subtree (and drop typed search text).
  const listHeader = (
    <View>
      <ScreenHeader
        title={`${getGreeting()}, ${firstName}`}
        subtitle={new Date().toLocaleDateString("en-IN", {
          weekday: "long",
          day: "numeric",
          month: "long",
        })}
      />

      <TodayCard onAction={handleTodayAction} />

      {jobsError ? (
        <Notice tone="warning" title="Showing saved jobs" message={`Latest jobs could not be loaded. ${jobsError}`} className="mt-4" />
      ) : null}

      <Text style={typography.title2} className="mb-3 mt-6 text-foreground">Your jobs</Text>
      {jobs.length > SEARCH_FROM ? (
        <Input
          value={searchTerm}
          onChangeText={setSearchTerm}
          placeholder="Search by name, area or job number"
          accessibilityLabel="Search jobs"
          returnKeyType="search"
          className="mb-3 h-14"
        />
      ) : null}
    </View>
  );

  // Refetch whenever the screen regains focus; fetchJobs itself honours the
  // store's 90s TTL via isJobsStale(), so this cannot loop or spam the API.
  useFocusEffect(
    useCallback(() => {
      fetchJobs();
    }, [fetchJobs]),
  );

  if (loading) {
    return (
      <SafeAreaView className="flex-1 bg-background">
        <SkeletonList rows={5} px={px} />
      </SafeAreaView>
    );
  }

  if (jobsError && jobs.length === 0) {
    return (
      <SafeAreaView className="flex-1 bg-background p-6">
        <View className="flex-1 justify-center gap-4">
          <EmptyState
            icon="cloud-offline-outline"
            title="Could not load your jobs"
            subtitle={jobsError}
          />
          <Button variant="outline" className="self-center" onPress={() => fetchJobs(true)}>
            Try again
          </Button>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-background">
      <JobList
        onJobPress={(job) => handlePress(ROUTES.JOB_DETAIL, { id: job.id })}
        ListHeaderComponent={listHeader}
        searchTerm={searchTerm}
        contentContainerStyle={{ paddingHorizontal: px, paddingBottom: LIST_BOTTOM_PADDING }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }
      />
    </SafeAreaView>
  );
};

export default DashboardScreen;

// Check in tab: the attendance form (photo, location, report) on its own screen.
export const CheckInScreen = ({ route }) => {
  const { px } = useResponsive();
  return (
    <SafeAreaView className="flex-1 bg-background">
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: px, paddingBottom: LIST_BOTTOM_PADDING }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <ScreenHeader title="Check in" subtitle="Take a photo at the site to check in or check out." />
        <DailyAttendance openWith={route.params?.intent ?? NO_INTENT} />
      </ScrollView>
    </SafeAreaView>
  );
};
