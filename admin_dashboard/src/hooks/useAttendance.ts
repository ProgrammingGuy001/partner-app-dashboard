import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { adminAttendanceAPI, attendanceAPI } from '@/api/services';
import { toast } from 'sonner';
import { getApiErrorMessage } from '@/lib/apiError';

export const useAttendance = (filters?: {
  job_id?: number;
  phone?: string;
  date_from?: string;
  date_to?: string;
  time_from?: string;
  time_to?: string;
  skip?: number;
  limit?: number;
}) => {
  return useQuery({
    queryKey: ['ip-attendance', filters],
    queryFn: () => attendanceAPI.getAll(filters),
    staleTime: 1000 * 60 * 2,
  });
};

export function useWeeklyReports() {
  const now = new Date().getTime();
  const day = (offset: number) => new Date(now + offset * 86_400_000)
    .toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  // The API pairs visits across the full window independently of record pagination.
  return useAttendance({ date_from: day(-6), date_to: day(0), limit: 1 });
}

export const useMyAdminAttendance = (params?: { skip?: number; limit?: number }) => {
  return useQuery({
    queryKey: ['admin-attendance', 'mine', params],
    queryFn: () => adminAttendanceAPI.getMine(params),
    staleTime: 1000 * 60 * 2,
  });
};

export const useAllAdminAttendance = (filters?: {
  admin_id?: number;
  date_from?: string;
  date_to?: string;
  time_from?: string;
  time_to?: string;
  skip?: number;
  limit?: number;
}) => {
  return useQuery({
    queryKey: ['admin-attendance', 'all', filters],
    queryFn: () => adminAttendanceAPI.getAll(filters),
    staleTime: 1000 * 60 * 2,
  });
};

export const useMarkAdminAttendance = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: { latitude: number; longitude: number; notes?: string; manual_location?: string; photo: File }) => adminAttendanceAPI.mark(data),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['admin-attendance'] });
      // Sunday: the attempt went to the superadmin instead of being recorded. The GPS
      // fix and photo travelled with it, so there is nothing to submit again.
      if (data?.status === 'pending_approval') {
        toast.success(data.message || 'Approval request sent to superadmin');
        return;
      }
      toast.success('Attendance marked successfully');
    },
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to mark attendance'));
    },
  });
};
