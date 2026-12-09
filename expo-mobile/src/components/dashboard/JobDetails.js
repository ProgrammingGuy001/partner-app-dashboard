import React from "react";
import { Linking, View } from "react-native";
import Ionicons from "@react-native-vector-icons/ionicons";
import { Text } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { useAuthStore } from "../../store/authStore";
import { formatters } from "../../util/formatters";
import { useTheme } from "../../hooks/useTheme";
import { Card } from "../common/Primitives";

const addressOf = (job) =>
  [job.address_line_1, job.address_line_2, job.city, job.state, job.pincode].filter(Boolean).join(", ");

// Top of the job screen: who to see, where to go, who to call.
export const JobContact = ({ job }) => {
  const { colors } = useTheme();
  const address = addressOf(job);
  const mapsUrl = job.google_map_link
    || (address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}` : null);

  return (
    <Card className="gap-4">
      <View>
        <Text className="text-sm text-muted-foreground">Customer</Text>
        <Text className="text-xl font-extrabold text-foreground">{job.customer_name || "Name not added"}</Text>
      </View>
      <View>
        <Text className="text-sm text-muted-foreground">Address</Text>
        <Text className="text-lg text-foreground">{address || "Address not added"}</Text>
      </View>
      {mapsUrl ? (
        <Button variant="outline" size="lg" onPress={() => Linking.openURL(mapsUrl)} accessibilityRole="link">
          <Ionicons name="location-outline" size={20} color={colors.primary} />
          <Text>Open in Maps</Text>
        </Button>
      ) : null}
      {job.customer_phone ? (
        <Button
          variant="outline"
          size="lg"
          onPress={() => Linking.openURL(`tel:${job.customer_phone}`)}
          accessibilityRole="link"
          accessibilityLabel={`Call customer ${job.customer_phone}`}
        >
          <Ionicons name="call-outline" size={20} color={colors.primary} />
          <Text>Call {job.customer_phone}</Text>
        </Button>
      ) : (
        <Text className="text-base text-muted-foreground">No phone number added</Text>
      )}
    </Card>
  );
};

// Secondary facts, shown under "More details".
const JobDetails = ({ job }) => {
  const isInternal = useAuthStore((state) => state.user?.is_internal);
  const rows = [
    ["Job number", `#${job.id}`],
    ["Sales order", job.sales_order],
    ["Job type", job.type?.replaceAll("_", " ")],
    ["Size", job.size],
    ["Supervisor", job.assigned_admin_name],
    ["Start date", job.start_date && formatters.date(job.start_date)],
    ["Due date", job.delivery_date && formatters.date(job.delivery_date)],
    // Earnings are external-only, incentives internal-only.
    ...(isInternal
      ? [["Incentive", job.incentive != null && formatters.currency(job.incentive)]]
      : [["Rate", job.rate != null && formatters.currency(job.rate)]]),
  ].filter(([, value]) => value);
  const documents = [
    ["Open drawing", job.drawing_document_link],
    ["Open handover document", job.handover_document_link],
    ["Open NCR document", job.ncr_document_link],
    ["Open project report", job.project_report_document_link],
  ].filter(([, link]) => link);

  return (
    <View className="gap-4">
      {rows.map(([label, value]) => (
        <View key={label}>
          <Text className="text-sm text-muted-foreground">{label}</Text>
          <Text className="text-base font-semibold capitalize text-foreground">{value}</Text>
        </View>
      ))}
      {documents.map(([label, link]) => (
        <Button key={label} variant="outline" size="lg" onPress={() => Linking.openURL(link)} accessibilityRole="link">
          <Text>{label}</Text>
        </Button>
      ))}
      {job.description ? <Text className="text-base text-muted-foreground">{job.description}</Text> : null}
    </View>
  );
};

export default React.memo(JobDetails);
