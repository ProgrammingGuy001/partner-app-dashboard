import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { JOB_STATUS } from '../util/constants';

const JOBS_TTL = 90_000;        // 90 seconds
const JOB_DETAIL_TTL = 300_000; // 5 minutes
const MAX_JOB_DETAIL_CACHE = 20;

export const useDashboardStore = create(
  persist(
    (set, get) => ({
  jobs: [],
  activeFilter: 'all',
  stats: {
    completedJobs: 0,
    inProgressJobs: 0,
    totalEarnings: 0,
    totalIncentives: 0,
  },
  loading: false,
  error: null,
  lastFetched: null,
  jobDetailCache: {}, // { [jobId]: { job, fetchedAt } }
  // Bumped after a successful attendance submission so roster-driven UI
  // (e.g. TodayCard) knows its day-state is out of date and refetches.
  attendanceVersion: 0,

  bumpAttendanceVersion: () =>
    set((state) => ({ attendanceVersion: state.attendanceVersion + 1 })),

  isJobsStale: () => {
    const { lastFetched } = get();
    return !lastFetched || Date.now() - lastFetched > JOBS_TTL;
  },

  setJobs: (jobs) => {
    set({ jobs, lastFetched: Date.now() });
    get().calculateStats();
  },

  cacheJobDetail: (jobId, job) => {
    set((state) => {
      const updated = {
        ...state.jobDetailCache,
        [jobId]: { job, fetchedAt: Date.now() },
      };
      // LRU eviction — keep at most MAX_JOB_DETAIL_CACHE entries
      const entries = Object.entries(updated);
      if (entries.length > MAX_JOB_DETAIL_CACHE) {
        entries.sort((a, b) => a[1].fetchedAt - b[1].fetchedAt);
        const [oldestKey] = entries[0];
        delete updated[oldestKey];
      }
      return { jobDetailCache: updated };
    });
  },

  getJobDetailFromCache: (jobId) => {
    const cached = get().jobDetailCache[jobId];
    if (!cached) return null;
    if (Date.now() - cached.fetchedAt > JOB_DETAIL_TTL) return null;
    return cached;
  },

  setActiveFilter: (filter) => set({ activeFilter: filter }),
  setLoading: (loading) => set({ loading }),
  setError: (error) => set({ error }),

  calculateStats: () => {
    const { jobs } = get();
    const stats = jobs.reduce(
      (acc, job) => {
        if (job.status === JOB_STATUS.COMPLETED) {
          acc.completedJobs++;
          acc.totalEarnings += job.rate || 0;
        }
        if (job.status === JOB_STATUS.IN_PROGRESS) acc.inProgressJobs++;
        acc.totalIncentives += job.incentive || 0;
        return acc;
      },
      { completedJobs: 0, inProgressJobs: 0, totalEarnings: 0, totalIncentives: 0 }
    );
    set({ stats });
  },

  resetDashboard: () => set({
    jobs: [],
    jobDetailCache: {},
    activeFilter: JOB_STATUS.IN_PROGRESS,
    loading: false,
    error: null,
    lastFetched: null,
    stats: { completedJobs: 0, inProgressJobs: 0, totalEarnings: 0, totalIncentives: 0 },
  }),
}),
    {
      name: 'dashboard-cache',
      storage: createJSONStorage(() => AsyncStorage),
      // Only the read-cache survives a restart: last-known jobs and job details
      // with their fetch timestamps (plus the stats derived from those jobs).
      // Transient flags — loading, error, attendanceVersion, activeFilter — stay
      // session-only so an offline launch renders cached data, not a stale error.
      partialize: (state) => ({
        jobs: state.jobs,
        lastFetched: state.lastFetched,
        jobDetailCache: state.jobDetailCache,
        stats: state.stats,
      }),
    }
  )
);
