import React, { useEffect } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import * as Haptics from "expo-haptics";
import { SafeAreaView } from "react-native-safe-area-context";
import { Text } from "@/components/ui";
import ChecklistItem from "../../components/checklist/ChecklistItem";
import ChecklistStats from "../../components/checklist/ChecklistStats";
import ChecklistDocumentUpload from "../../components/checklist/ChecklistDocumentUpload";
import Loader from "../../components/common/Loader";
import EmptyState from "../../components/common/EmptyState";
import ScreenHeader from "../../components/common/ScreenHeader";
import { Notice } from "../../components/common/Primitives";
import { Button } from "@/components/ui/button";
import useChecklistStore from "../../store/checklistStore";
import { useTheme } from "../../hooks/useTheme";
import { checklistApi } from "../../api/checklistApi";
import { getApiErrorMessage } from "../../api/apiErrors";
import { spacing } from "../../theme/designSystem";

const ChecklistScreen = ({ navigation, route }) => {
  const { jobId, checklistId } = route.params;
  const { colors } = useTheme();

  const checklist = useChecklistStore((state) => state.checklist);
  const items = useChecklistStore((state) => state.items);
  const isLoading = useChecklistStore((state) => state.isLoading);
  const error = useChecklistStore((state) => state.error);
  const jobTitle = useChecklistStore((state) => state.jobTitle);

  const fetchChecklist = useChecklistStore((state) => state.fetchChecklist);
  const resetStore = useChecklistStore((state) => state.resetStore);
  const invalidateChecklistCache = useChecklistStore((state) => state.invalidateChecklistCache);
  const [isRefreshing, setIsRefreshing] = React.useState(false);
  const [isExporting, setIsExporting] = React.useState(false);
  const [exportError, setExportError] = React.useState("");

  const handleExport = async () => {
    if (isExporting) return;
    setExportError("");
    setIsExporting(true);
    try {
      await checklistApi.exportChecklist(Number(jobId), Number(checklistId));
    } catch (err) {
      setExportError(getApiErrorMessage(err));
    } finally {
      setIsExporting(false);
    }
  };

  useEffect(() => {
    fetchChecklist(Number(jobId), Number(checklistId)).catch(() => {});
    return () => {
      resetStore();
    };
  }, [jobId, checklistId]);

  const handleRefresh = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setIsRefreshing(true);
    invalidateChecklistCache(Number(jobId), Number(checklistId));
    try {
      await fetchChecklist(Number(jobId), Number(checklistId));
    } catch {
      // The inline notice keeps the real API error visible with cached content.
    } finally {
      setIsRefreshing(false);
    }
  };

  if (isLoading && !checklist) {
    return <Loader fullScreen text="Loading checklist..." />;
  }

  if (error && !checklist) {
    return (
      <SafeAreaView className="flex-1 bg-background">
        <View className="flex-1 gap-4 p-5">
          <Notice tone="danger" title="Checklist unavailable" message={error} />
          <Button variant="outline" onPress={() => fetchChecklist(Number(jobId), Number(checklistId)).catch(() => {})}>
            <Text>Try again</Text>
          </Button>
        </View>
      </SafeAreaView>
    );
  }

  if (!checklist) {
    // The copy promises pull-to-refresh, so this branch needs a scrollable
    // container with a RefreshControl for the gesture to exist at all.
    return (
      <SafeAreaView className="flex-1 bg-background">
        <ScrollView
          contentContainerStyle={{ flexGrow: 1, justifyContent: "center", padding: spacing.md }}
          refreshControl={
            <RefreshControl
              refreshing={isRefreshing}
              onRefresh={handleRefresh}
              tintColor={colors.primary}
              colors={[colors.primary]}
            />
          }
        >
          <EmptyState
            icon="checkbox-outline"
            title="No checklist found"
            subtitle="Go back to the job and choose a checklist, or pull down to try again."
          />
        </ScrollView>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-background">
      <ScrollView
        contentContainerStyle={{ padding: spacing.md, paddingBottom: spacing.xl }}
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={handleRefresh}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }
      >
        <ScreenHeader
          title={checklist.name || "Checklist"}
          subtitle={jobTitle || checklist.description}
          className="pt-0"
        />

        {error ? (
          <View className="mb-4 gap-2">
            <Notice tone="danger" title="Could not refresh the checklist" message={error} />
            <Button variant="outline" size="lg" onPress={handleRefresh}><Text>Reload checklist</Text></Button>
          </View>
        ) : null}

        {checklist.completed_by_pdf ? (
          <Notice tone="success" title="Checklist completed" message="This checklist was completed with an uploaded file." />
        ) : (
          <>
            <ChecklistStats />
            {items.length ? (
              items.map((item) => <ChecklistItem key={String(item.id)} item={item} />)
            ) : (
              <EmptyState
                icon="checkbox-outline"
                title="No items yet"
                subtitle="Ask your supervisor to add items to this checklist."
              />
            )}
          </>
        )}

        <ChecklistDocumentUpload
          checklistId={Number(checklistId)}
          jobId={Number(jobId)}
          onExport={handleExport}
          exporting={isExporting}
          exportError={exportError}
        />
      </ScrollView>
    </SafeAreaView>
  );
};

export default ChecklistScreen;
