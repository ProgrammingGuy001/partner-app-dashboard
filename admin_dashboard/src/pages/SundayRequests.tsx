import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { authAPI, sundayWorkRequestAPI } from '@/api/services';
import { PageHeader } from '@/components/PageHeader';
import { RequestSundayDialog, SundayRequestRow } from '@/components/attendance/SundayRequests';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { getApiErrorMessage } from '@/lib/apiError';

export default function SundayRequests() {
  const [askOpen, setAskOpen] = useState(false);
  const { data: user } = useQuery({
    queryKey: ['auth', 'user'],
    queryFn: () => authAPI.getCurrentUser(),
    staleTime: 1000 * 60 * 5,
  });
  const requests = useQuery({ queryKey: ['sunday-work-requests'], queryFn: () => sundayWorkRequestAPI.list() });
  const global = Boolean(user?.is_superadmin || user?.is_dev || user?.is_city_ops);

  const all = requests.data ?? [];
  const pending = all.filter((r) => r.status === 'pending');
  const earlier = all.filter((r) => r.status !== 'pending').slice(0, 20);

  return (
    <div className="flex flex-col gap-5 sm:gap-6">
      <PageHeader
        title="Sunday requests"
        description="Sunday work is always recorded. A request that is waiting or not approved is marked in attendance and in the payroll spreadsheet."
        actions={!global ? <Button onClick={() => setAskOpen(true)}>Tell us about Sunday work</Button> : undefined}
      />

      {requests.isError ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-3">
            Sunday requests could not be loaded. {getApiErrorMessage(requests.error, 'Check your connection and try again.')}
            <Button variant="outline" size="sm" onClick={() => requests.refetch()}>Try again</Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Waiting for a decision</CardTitle>
          {global ? <CardDescription>The person has already checked in. Marking it as not approved does not delete their attendance.</CardDescription> : null}
        </CardHeader>
        <CardContent className="divide-y">
          {requests.isLoading ? <Skeleton className="h-12 w-full" /> : null}
          {pending.map((req) => <SundayRequestRow key={req.id} req={req} canReview={global} />)}
          {!requests.isLoading && !requests.isError && !pending.length ? (
            <p className="py-3 text-sm text-muted-foreground">No Sunday requests are waiting.</p>
          ) : null}
        </CardContent>
      </Card>

      {earlier.length ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Earlier requests</CardTitle>
          </CardHeader>
          <CardContent className="divide-y">
            {earlier.map((req) => <SundayRequestRow key={req.id} req={req} canReview={false} />)}
          </CardContent>
        </Card>
      ) : null}

      {!global ? <RequestSundayDialog open={askOpen} onOpenChange={setAskOpen} /> : null}
    </div>
  );
}
