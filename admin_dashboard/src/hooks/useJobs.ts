import { keepPreviousData, useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { jobAPI, jobRateAPI, type CompletionDocumentLinks, type Job, type JobRateCreate, type JobUpdate } from '@/api/services';
import { toast } from 'sonner';
import { getApiErrorMessage as getJobErrorMessage } from '@/lib/apiError';

export const useJobs = (
  filters?: {
    status?: string;
    type?: string;
    search?: string;
    page?: number;
    limit?: number;
  },
  // Kept out of `filters` so it never reaches the query key or the request params.
  options?: { enabled?: boolean },
) => {
  return useQuery({
    queryKey: ['jobs', filters],
    queryFn: async () => {
      const response = await jobAPI.getAll({
        limit: filters?.limit || 100,
        ...filters
      });

      // Handle array response (direct list)
      if (Array.isArray(response)) {
        return response;
      }

      // Handle object response (paginated wrapper)
      return response.jobs || response.data || [];
    },
    // The list endpoint returns a bare array with no total, so paging keeps the
    // previous page on screen instead of flashing an empty table between fetches.
    placeholderData: keepPreviousData,
    staleTime: 1000 * 60 * 5, // 5 minutes
    enabled: options?.enabled ?? true,
  });
};

export const usePendingApprovalJobs = (enabled = true) => {
  return useQuery({
    queryKey: ['jobs', 'pending-approval'],
    queryFn: () => jobAPI.getPendingApprovalJobs(),
    enabled,
    staleTime: 1000 * 60,
  });
};

/** A supervisor's own jobs that a manager has not approved, or has rejected. */
export const useOwnJobsByStatus = (status: 'pending_approval' | 'creation_rejected', enabled = true) =>
  useQuery({
    queryKey: ['jobs', 'own', status],
    queryFn: () => jobAPI.getOwnByStatus(status),
    enabled,
    staleTime: 1000 * 60,
  });

export const useJobSummaryCounts = () =>
  useQuery({
    queryKey: ['jobs', 'summary-counts'],
    queryFn: () => jobAPI.summaryCounts(),
    staleTime: 1000 * 60,
  });

export const useJob = (id?: number) => {
  return useQuery({
    queryKey: ['jobs', id],
    queryFn: () => jobAPI.getById(id!),
    enabled: !!id,
    staleTime: 2 * 60 * 1000, // 2 minutes for single job
  });
};

export const useJobRates = () => {
  return useQuery({
    queryKey: ['job-rates'],
    queryFn: () => jobRateAPI.getAll(),
    staleTime: 1000 * 60 * 5,
  });
};

export const useCreateJobRate = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data: JobRateCreate) => jobRateAPI.create(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['job-rates'] });
      toast.success("Rate card added");
    },
    onError: (error: unknown) => {
      toast.error(getJobErrorMessage(error, "Failed to add rate card"));
    },
  });
};

export const useCreateJob = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data: Omit<Job, 'id'>) => jobAPI.create(data),
    onSuccess: (job) => {
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
      queryClient.invalidateQueries({ queryKey: ['jobs', 'pending-approval'] });
      // An approved new job gets its "Job created" toast (with a shortcut) from the form.
      if (job.status === 'pending_approval') toast.success("Job sent to a manager for approval");
    },
    onError: (error: unknown) => {
      toast.error(getJobErrorMessage(error, "Failed to create job"));
    },
  });
};

export const useUpdateJob = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }: { id: number; data: JobUpdate }) => jobAPI.update(id, data),
    onSuccess: (data, variables) => {
      // Update cache for specific job
      queryClient.setQueryData(['jobs', variables.id], data);
      // Only invalidate the jobs list queries - the specific job is already updated above
      // Using refetchType: 'none' to only mark as stale without immediate refetch
      queryClient.invalidateQueries({ 
        queryKey: ['jobs'],
        refetchType: 'active'  // Only refetch if actively being rendered
      });

      toast.success("Job updated");
    },
    onError: (error: unknown) => {
      toast.error(getJobErrorMessage(error, "Failed to update job"));

    },

  });
}

export const useDeleteJob = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: number) => jobAPI.delete(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
      queryClient.invalidateQueries({ queryKey: ['jobs', 'pending-approval'] });
      toast.success("Job deleted");
    },
    onError: (error: unknown) => {
      toast.error(getJobErrorMessage(error, "The job was not deleted. Try again."));
    },
  });
};

export const useApproveJobCreation = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, adminAssigned }: { id: number; adminAssigned?: number }) => jobAPI.approveJobCreation(id, adminAssigned),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
      // The sidebar badge and Home count update at once, not on the next poll.
      queryClient.invalidateQueries({ queryKey: ['admin', 'waiting-counts'] });
      queryClient.invalidateQueries({ queryKey: ['jobs', 'pending-approval'] });
      toast.success("Job approved");
    },
    onError: (error: unknown) => {
      toast.error(getJobErrorMessage(error, "The job was not approved. Try again."));
    },
  });
};

export const useRejectJobCreation = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: number; reason?: string }) => jobAPI.rejectJobCreation(id, reason),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
      // The sidebar badge and Home count update at once, not on the next poll.
      queryClient.invalidateQueries({ queryKey: ['admin', 'waiting-counts'] });
      queryClient.invalidateQueries({ queryKey: ['jobs', 'pending-approval'] });
      toast.success("Job rejected");
    },
    onError: (error: unknown) => {
      toast.error(getJobErrorMessage(error, "The job was not rejected. Try again."));
    },
  });
};

export const useJobHistory = (id?: number) => {
  return useQuery({
    queryKey: ['jobs', id, 'history'],
    queryFn: () => jobAPI.getHistory(id!),
    enabled: !!id,
    staleTime: 5 * 60 * 1000, // 5 minutes
  });
};

const ACTION_TOAST = { start: 'Job started', pause: 'Job paused', finish: 'Job marked as done', reopen: 'Job reopened' } as const;

export const useJobAction = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id, action, notes, documents }: { id: number; action: 'start' | 'pause' | 'finish' | 'reopen'; notes?: string; documents?: CompletionDocumentLinks }) => {
      switch (action) {
        case 'start': return jobAPI.start(id, notes);
        case 'pause': return jobAPI.pause(id, notes);
        case 'reopen': return jobAPI.reopen(id, notes ?? '');
        case 'finish':
          if (!documents) throw new Error('Completion documents are required');
          return jobAPI.finish(id, notes, documents);
      }
    },
    onSuccess: (_, variables) => {
      // Invalidate list and specific job query
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
      queryClient.invalidateQueries({ queryKey: ['jobs', variables.id] });
      // Invalidate history
      queryClient.invalidateQueries({ queryKey: ['jobs', variables.id, 'history'] });

      toast.success(ACTION_TOAST[variables.action]);
    },
    onError: (error: unknown) => {
      toast.error(getJobErrorMessage(error, "That did not work. Try again."));
    },
  });
};
