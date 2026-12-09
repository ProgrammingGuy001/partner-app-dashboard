// The Daily Installation Report fields, shared by the check-out flow in
// DailyAttendance and the standalone generator screen.
import React, { useState } from 'react';
import { Image, TextInput, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { Text } from '@/components/ui/text';
import { Button } from '@/components/ui/button';
import { IconButton } from '../common/Primitives';
import { useTheme } from '../../hooks/useTheme';
import {
  addReportRow,
  emptyProgressRow,
  emptyUpcomingRow,
  LIMITS,
  MAX_PROGRESS_PHOTOS,
  MAX_REPORT_ROWS,
} from '../../util/dailyReport';

export const ReportInput = ({
  label,
  value,
  placeholder,
  onChangeText,
  maxLength = LIMITS.action,
  keyboardType = 'default',
  multiline = false,
  error,
  onBlur,
}) => {
  const { colors } = useTheme();
  return (
  <View className="gap-1">
    {label ? <Text className="text-sm font-medium text-muted-foreground">{label}</Text> : null}
    <TextInput
      accessibilityLabel={label || placeholder}
      value={value}
      placeholder={placeholder}
      placeholderTextColor={colors.textMuted}
      onChangeText={onChangeText}
      onBlur={onBlur}
      maxLength={maxLength}
      keyboardType={keyboardType}
      multiline={multiline}
      numberOfLines={multiline ? 3 : 1}
      textAlignVertical={multiline ? 'top' : 'center'}
      className={`rounded-xl border border-border bg-background px-3 text-base text-foreground ${
        multiline ? 'min-h-20 py-2' : 'h-12'
      }`}
      aria-invalid={Boolean(error)}
    />
    {error ? <Text accessibilityRole="alert" className="text-sm text-destructive">{error}</Text> : null}
  </View>
  );
};

const MANPOWER_ROWS = [
  ['Partners', 'num_ips', 'ip_in_time', 'ip_out_time'],
  ['Helpers', 'num_helpers', 'helper_in_time', 'helper_out_time'],
  ['Labour', 'num_labour', 'labour_in_time', 'labour_out_time'],
];

const Group = ({ title, children }) => (
  <View className="gap-3">
    <Text className="text-base font-semibold text-foreground">{title}</Text>
    {children}
  </View>
);

const AddButton = ({ onPress, disabled, children }) => (
  <Button variant="outline" onPress={onPress} disabled={disabled} className="w-full"><Text>{children}</Text></Button>
);

// Only "What did you finish today?" is required; everything else sits behind one fold.
const DailyReportForm = ({ reportData, setReportData, progressPhotos, onPickPhotos, onRemovePhoto }) => {
  const { colors } = useTheme();
  const [showMore, setShowMore] = useState(false);
  const [visibleManpowerRows, setVisibleManpowerRows] = useState(() =>
    MANPOWER_ROWS.reduce(
      (visible, [, ...fields], index) => fields.some((field) => reportData[field]) ? index + 1 : visible,
      1,
    )
  );

  const set = (key, value) => setReportData((current) => ({ ...current, [key]: value }));
  const setRow = (key, index, patch) => setReportData((current) => ({
    ...current,
    [key]: current[key].map((item, i) => (i === index ? { ...item, ...patch } : item)),
  }));
  const addRow = (key, row) => setReportData((current) => ({ ...current, [key]: addReportRow(current[key], row) }));

  return <>
    <Group title="What did you finish today?">
      {reportData.accomplishments.map((value, index) => (
        <ReportInput key={index} value={value}
          label={index === 0 ? 'Work done' : `More work done ${index + 1}`}
          placeholder="Example: fitted 4 wall cabinets"
          onChangeText={(text) => set('accomplishments', reportData.accomplishments.map((item, i) => (i === index ? text : item)))} />
      ))}
      {reportData.accomplishments.length < MAX_REPORT_ROWS ? <AddButton onPress={() => addRow('accomplishments', '')}>Add another line</AddButton> : null}
    </Group>

    <Button
      variant="outline"
      onPress={() => setShowMore((current) => !current)}
      accessibilityState={{ expanded: showMore }}
      className="w-full justify-between"
    >
      <Text>Add more details (optional)</Text>
      <Ionicons name={showMore ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textMuted} />
    </Button>

    {showMore ? <View className="gap-6">
      <Group title="Work completed">
        {reportData.completed_work.map((row, index) => (
          <View key={index} className="gap-3 rounded-xl border border-border p-3">
            <ReportInput label="Work completed" value={row.action_item} onChangeText={(text) => setRow('completed_work', index, { action_item: text })} />
            <ReportInput label="Date" value={row.date} placeholder="DD/MM/YYYY" maxLength={10} keyboardType="numbers-and-punctuation" onChangeText={(text) => setRow('completed_work', index, { date: text })} />
            <ReportInput label="Any problems?" value={row.challenges_faced} placeholder="Delays, blockers, rework" maxLength={LIMITS.notes} multiline onChangeText={(text) => setRow('completed_work', index, { challenges_faced: text })} />
          </View>
        ))}
        {reportData.completed_work.length < MAX_REPORT_ROWS ? <AddButton onPress={() => addRow('completed_work', emptyProgressRow())}>Add completed work</AddButton> : null}
      </Group>

      <Group title="Who worked today">
        {MANPOWER_ROWS.slice(0, visibleManpowerRows).map(([label, count, inTime, outTime]) => (
          <View key={label} className="gap-3 rounded-xl border border-border p-3">
            <Text className="text-base font-medium text-foreground">{label}</Text>
            <ReportInput label="How many" value={reportData[count]} placeholder="0" maxLength={LIMITS.short} keyboardType="number-pad" onChangeText={(text) => set(count, text)} />
            <ReportInput label="Came at" value={reportData[inTime]} placeholder="HH:MM" maxLength={5} keyboardType="numbers-and-punctuation" onChangeText={(text) => set(inTime, text)} />
            <ReportInput label="Left at" value={reportData[outTime]} placeholder="HH:MM" maxLength={5} keyboardType="numbers-and-punctuation" onChangeText={(text) => set(outTime, text)} />
          </View>
        ))}
        {visibleManpowerRows < MANPOWER_ROWS.length ? <AddButton onPress={() => setVisibleManpowerRows((current) => current + 1)}>Add another group</AddButton> : null}
        <ReportInput label="Total days of work (mandays)" value={reportData.mandays} placeholder="0" maxLength={LIMITS.short} keyboardType="decimal-pad" onChangeText={(text) => set('mandays', text)} />
      </Group>

      <Group title="Work planned for tomorrow">
        {reportData.upcoming_work.map((row, index) => (
          <View key={index} className="gap-3 rounded-xl border border-border p-3">
            <ReportInput label="Work planned" value={row.action_item} onChangeText={(text) => setRow('upcoming_work', index, { action_item: text })} />
            <ReportInput label="Date" value={row.date} placeholder="DD/MM/YYYY" maxLength={10} keyboardType="numbers-and-punctuation" onChangeText={(text) => setRow('upcoming_work', index, { date: text })} />
            <ReportInput label="Possible problems" value={row.potential_issues} placeholder="Missing material, access, other risks" maxLength={LIMITS.notes} multiline onChangeText={(text) => setRow('upcoming_work', index, { potential_issues: text })} />
          </View>
        ))}
        {reportData.upcoming_work.length < MAX_REPORT_ROWS ? <AddButton onPress={() => addRow('upcoming_work', emptyUpcomingRow())}>Add planned work</AddButton> : null}
      </Group>

      <Group title={`Extra photos (${progressPhotos.length} of ${MAX_PROGRESS_PHOTOS})`}>
        <Text className="text-sm text-muted-foreground">Up to 2 MB each. They are added to the end of your report.</Text>
        <AddButton onPress={onPickPhotos} disabled={progressPhotos.length >= MAX_PROGRESS_PHOTOS}>Add extra photos</AddButton>
        {progressPhotos.length > 0 ? (
          <View className="flex-row flex-wrap gap-2">
            {progressPhotos.map((file, index) => (
              <View key={`${file.uri}-${index}`} className="relative h-24 min-w-24 flex-1 overflow-hidden rounded-lg border border-border">
                <Image source={{ uri: file.uri }} className="h-full w-full" resizeMode="cover" />
                <IconButton
                  icon="close"
                  tone="danger"
                  label={`Remove extra photo ${index + 1}`}
                  onPress={() => onRemovePhoto(index)}
                  className="absolute right-1 top-1"
                />
              </View>
            ))}
          </View>
        ) : null}
      </Group>
    </View> : null}
  </>;
};

export default DailyReportForm;
