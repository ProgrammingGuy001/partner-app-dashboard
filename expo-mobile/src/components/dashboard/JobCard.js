import React, { useCallback } from "react";
import { View } from "react-native";
import * as Haptics from "expo-haptics";
import Ionicons from "@react-native-vector-icons/ionicons";
import { Text } from "@/components/ui";
import { useAuthStore } from "../../store/authStore";
import { JOB_STATUS_LABELS, JOB_STATUS_ROLE } from "../../util/constants";
import { formatters } from "../../util/formatters";
import { useTheme } from "../../hooks/useTheme";
import { Button } from "@/components/ui/button";
import { Card, StatusBadge } from "../common/Primitives";
import { typography } from "../../theme/designSystem";

// One tappable row: name, place, plain status, date. The whole card is the tap target.
const JobCard = ({ job, onPress }) => {
  const { colors } = useTheme();
  const user = useAuthStore((state) => state.user);
  const status = JOB_STATUS_LABELS[job.status] || job.status;
  const name = job.name || job.customer_name || "Untitled job";
  const details = [job.customer_name, job.city].filter(Boolean).join(" · ") || "Location not set";

  const handlePress = useCallback(() => {
    Haptics.selectionAsync().catch(() => {});
    onPress?.();
  }, [onPress]);

  return (
    <Button
      variant="ghost"
      className="h-auto w-full p-0"
      onPress={handlePress}
      accessibilityRole="button"
      accessibilityLabel={`Job: ${name}, ${status}`}
      accessibilityHint="Opens the job"
    >
      <Card className="mb-2.5 w-full">
        <View className="flex-row items-center gap-3">
          <View className="flex-1 gap-1">
            <Text style={typography.bodyStrong} className="text-foreground" numberOfLines={2}>{name}</Text>
            <Text style={typography.callout} className="text-muted-foreground" numberOfLines={1}>{details}</Text>
            <View className="mt-1 flex-row flex-wrap items-center gap-2">
              <StatusBadge label={status} tone={JOB_STATUS_ROLE[job.status]} />
              {job.delivery_date ? (
                <Text style={typography.callout} className="text-muted-foreground">{formatters.date(job.delivery_date)}</Text>
              ) : null}
              {user?.is_internal || job.rate == null ? null : (
                <Text style={typography.bodyStrong} className="text-foreground">{formatters.currency(job.rate)}</Text>
              )}
            </View>
          </View>
          <Ionicons name="chevron-forward" size={typography.title3.fontSize} color={colors.textMuted} />
        </View>
      </Card>
    </Button>
  );
};

export default React.memo(JobCard);
