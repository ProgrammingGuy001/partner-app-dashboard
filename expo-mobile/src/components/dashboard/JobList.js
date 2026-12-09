import React, { useCallback, useMemo, useState } from 'react';
import { FlatList, Platform } from 'react-native';
import JobCard from './JobCard';
import EmptyState from '../common/EmptyState';
import { Button } from '@/components/ui/button';
import { useDashboardStore } from '../../store/dashboardStore';
import { JOB_STATUS } from '../../util/constants';
import { spacing } from '../../theme/designSystem';

// Bottom padding so the last card scrolls clear of the floating tab bar (128px).
const LIST_BOTTOM_PADDING = spacing.xl * 4;

const MemoizedJobCard = React.memo(JobCard);

// Open jobs first; finished jobs fold away under one button.
const JobList = ({ onJobPress, searchTerm = '', ...props }) => {
  const jobs = useDashboardStore((state) => state.jobs);
  const [showDone, setShowDone] = useState(false);

  const { open, done, matches } = useMemo(() => {
    const query = searchTerm.trim().toLowerCase();
    const found = jobs.filter((job) => !query || [
      job.id, job.name, job.customer_name, job.city, job.pincode,
    ].some((value) => String(value ?? '').toLowerCase().includes(query)));
    return {
      matches: found.length,
      open: found.filter((job) => job.status !== JOB_STATUS.COMPLETED),
      done: found.filter((job) => job.status === JOB_STATUS.COMPLETED),
    };
  }, [jobs, searchTerm]);

  const renderItem = useCallback(({ item }) => (
    <MemoizedJobCard job={item} onPress={() => onJobPress(item)} />
  ), [onJobPress]);

  const keyExtractor = useCallback((item) => String(item.id), []);

  const footer = done.length > 0 ? (
    <Button variant="outline" onPress={() => setShowDone((v) => !v)} accessibilityState={{ expanded: showDone }}>
      {showDone ? 'Hide done jobs' : `Done jobs (${done.length})`}
    </Button>
  ) : null;

  return (
    <FlatList
      data={showDone ? [...open, ...done] : open}
      keyExtractor={keyExtractor}
      renderItem={renderItem}
      contentContainerStyle={{ paddingBottom: LIST_BOTTOM_PADDING }}
      ListEmptyComponent={
        <EmptyState
          icon="briefcase-outline"
          title={matches === 0 ? 'No jobs found' : 'No open jobs right now'}
          subtitle={matches === 0
            ? (searchTerm.trim() ? 'No job matches your search.' : 'Your jobs will show here. Ask your supervisor if you expect work.')
            : 'Your done jobs are below.'}
        />
      }
      ListFooterComponent={footer}
      contentInsetAdjustmentBehavior="automatic"
      initialNumToRender={6}
      maxToRenderPerBatch={5}
      windowSize={5}
      removeClippedSubviews={Platform.OS === 'android'}
      showsVerticalScrollIndicator={false}
      {...props}
    />
  );
};

export default React.memo(JobList);
