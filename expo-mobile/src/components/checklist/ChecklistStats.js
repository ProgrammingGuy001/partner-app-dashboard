import React from 'react';
import { View } from 'react-native';
import { Text } from '@/components/ui';
import useChecklistStore from '../../store/checklistStore';
import { Card } from '../common/Primitives';

const ChecklistStats = () => {
  const { totalItems, checkedCount, approvedCount } = useChecklistStore((state) => state.stats);
  const percent = totalItems ? Math.round((checkedCount / totalItems) * 100) : 0;

  return (
    <Card>
      <Text className="text-xl font-extrabold text-foreground">{checkedCount} of {totalItems} done</Text>
      <View
        accessibilityRole="progressbar"
        accessibilityLabel="Items done"
        accessibilityValue={{ min: 0, max: totalItems, now: checkedCount }}
        className="mt-3 h-3 overflow-hidden rounded-full border border-border bg-background"
      >
        <View className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
      </View>
      {approvedCount > 0 ? (
        <Text className="mt-2 text-sm text-muted-foreground">{approvedCount} approved by your supervisor</Text>
      ) : null}
    </Card>
  );
};

export default ChecklistStats;
