import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { checklistApi } from '../api/checklistApi';
import { logger } from '../util/helpers';
import { getApiErrorMessage } from '../api/apiErrors';

const CHECKLIST_TTL = 30 * 60_000; // 30 minutes
const MAX_CACHE_ENTRIES = 20;

const cacheKey = (jobId, checklistId) => `${jobId}-${checklistId}`;

const emptyStats = {
  totalItems: 0,
  checkedCount: 0,
  pendingCount: 0,
  approvedCount: 0,
  completionPercentage: 0,
};

const calculateStats = (items) => {
  const total = items.length;
  if (!total) {
    return { ...emptyStats };
  }

  const checked = items.filter((item) => item.checked).length;
  const pending = items.filter((item) => item.checked && !item.is_approved).length;
  const approved = items.filter((item) => item.is_approved).length;

  return {
    totalItems: total,
    checkedCount: checked,
    pendingCount: pending,
    approvedCount: approved,
    completionPercentage: Math.round((approved / total) * 100),
  };
};

const useChecklistStore = create(
  persist(
    (set, get) => ({
  checklist: null,
  items: [],
  stats: { ...emptyStats },
  jobId: null,
  jobTitle: '',
  isLoading: false,
  error: null,
  checklistCache: {},    // persisted: { [key]: { checklist, items, stats, jobId, jobTitle, fetchedAt } }

  fetchChecklist: async (jobId, checklistId) => {
    const key = cacheKey(jobId, checklistId);
    const cached = get().checklistCache[key];

    // Serve from cache if fresh — skip network entirely
    if (cached && Date.now() - cached.fetchedAt < CHECKLIST_TTL) {
      set({
        checklist: cached.checklist,
        items: cached.items,
        stats: cached.stats,
        jobId: cached.jobId,
        jobTitle: cached.jobTitle,
        isLoading: false,
        error: null,
      });
      return;
    }

    set({ isLoading: true, error: null });

    try {
      const data = await checklistApi.getChecklist(jobId, checklistId);
      const stats = {
        totalItems: data.total_items,
        checkedCount: data.checked_count,
        pendingCount: data.pending_count,
        approvedCount: data.approved_count,
        completionPercentage: data.completion_percentage,
      };

      set((state) => ({
        checklist: data.checklist,
        items: data.items,
        stats,
        jobId: data.job_id,
        jobTitle: data.job_title,
        isLoading: false,
        // write-through to persistent cache with LRU eviction
        checklistCache: (() => {
          const updated = {
            ...state.checklistCache,
            [key]: {
              checklist: data.checklist,
              items: data.items,
              stats,
              jobId: data.job_id,
              jobTitle: data.job_title,
              fetchedAt: Date.now(),
            },
          };
          const entries = Object.entries(updated);
          if (entries.length > MAX_CACHE_ENTRIES) {
            // Evict oldest entry by fetchedAt
            entries.sort((a, b) => a[1].fetchedAt - b[1].fetchedAt);
            const [oldestKey] = entries[0];
            delete updated[oldestKey];
          }
          return updated;
        })(),
      }));
    } catch (error) {
      set({
        error: getApiErrorMessage(error),
        isLoading: false,
      });
      throw error;
    }
  },

  // Applies one finished change to the list and the persisted cache.
  commitItems: (items) => {
    const { checklist, jobId } = get();
    const stats = calculateStats(items);
    set((state) => ({
      items,
      stats,
      checklistCache: checklist
        ? { ...state.checklistCache, [cacheKey(jobId, checklist.id)]: { ...state.checklistCache[cacheKey(jobId, checklist.id)], checklist, items, stats, jobId, jobTitle: state.jobTitle, fetchedAt: Date.now() } }
        : state.checklistCache,
    }));
  },

  // Saves ONE item straight away. On failure nothing is rolled back and the
  // error is thrown, so the caller keeps what the installer typed and can retry.
  saveItem: async (itemId, changes) => {
    const { jobId, checklist, items } = get();
    const item = items.find((i) => i.id === itemId);
    if (changes.checked === true) {
      if (!item?.document_link) throw new Error('Take a photo first.');
      if (!(changes.comment ?? item.comment)?.trim()) throw new Error('Write a short note first.');
    }
    await checklistApi.batchUpdate(jobId, checklist.id, {
      updates: [{ checklist_item_id: itemId, ...changes }],
    });
    get().commitItems(get().items.map((i) => (i.id === itemId ? { ...i, ...changes } : i)));
  },

  uploadDocument: async (itemId, file) => {
    const { jobId, checklist } = get();
    const response = await checklistApi.uploadDocument(jobId, checklist.id, itemId, file);
    get().commitItems(get().items.map((i) => (i.id === itemId ? response.item : i)));
    return response;
  },

  uploadChecklistDocument: async (jobId, checklistId, file) => {
    const response = await checklistApi.uploadChecklistDocument(jobId, checklistId, file);
    const checklist = { ...get().checklist, completed_by_pdf: response.completed_by_pdf, document_link: response.document_link };
    const key = cacheKey(jobId, checklistId);
    set((state) => ({
      checklist,
      checklistCache: { ...state.checklistCache, [key]: { ...state.checklistCache[key], checklist } },
    }));
    return response;
  },

  clearError: () => set({ error: null }),

  resetStore: () => {
    set({
      checklist: null,
      items: [],
      stats: { ...emptyStats },
      jobId: null,
      jobTitle: '',
      isLoading: false,
      error: null,
      checklistCache: {},
    });
  },

  invalidateChecklistCache: (jobId, checklistId) => {
    const key = cacheKey(jobId, checklistId);
    set((state) => {
      const { [key]: _, ...rest } = state.checklistCache;
      return { checklistCache: rest };
    });
  },
}),
    {
      name: 'checklist-cache',
      storage: createJSONStorage(() => AsyncStorage),
      // Only persist the cache map — not ephemeral session state
      partialize: (state) => ({ checklistCache: state.checklistCache }),
    }
  )
);

export default useChecklistStore;
