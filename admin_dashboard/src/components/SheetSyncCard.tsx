import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, RefreshCw } from "lucide-react";
import { toast } from "sonner";

import { sheetsService, type SheetStatus } from "@/api/services";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getApiErrorMessage } from "@/lib/apiError";

const STATUS_KEY = ["sheets", "me"];
const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

function timeAgo(iso: string): string {
  const mins = Math.round((new Date(iso).getTime() - Date.now()) / 60000);
  if (Math.abs(mins) < 60) return rtf.format(mins, "minute");
  if (Math.abs(mins) < 1440) return rtf.format(Math.round(mins / 60), "hour");
  return rtf.format(Math.round(mins / 1440), "day");
}

const syncMessage = (e: unknown) => getApiErrorMessage(e, "Couldn't sync the sheet. Try again in a minute.");

/** `refreshKeys` are the react-query keys of the page's table data, refetched after a sync. */
export function SheetSyncCard({ refreshKeys }: { refreshKeys: string[] }) {
  const queryClient = useQueryClient();
  const { data, isLoading, isError, error, refetch } = useQuery({ queryKey: STATUS_KEY, queryFn: sheetsService.status, retry: false });
  const sync = useMutation({
    mutationFn: sheetsService.sync,
    onSuccess: (r) => {
      const { created, updated, deleted, restored, errors, ...status } = r;
      queryClient.setQueryData<SheetStatus>(STATUS_KEY, status);
      refreshKeys.forEach((key) => queryClient.invalidateQueries({ queryKey: [key] }));
      toast.success(`Synced: ${created} created, ${updated} updated, ${deleted} deleted, ${restored} restored${errors ? `, ${errors} need attention` : ""}`);
    },
    onError: (e) => toast.error(syncMessage(e)),
  });

  if (isLoading) return <Skeleton className="h-16 w-full" />;
  const notSetUp = <Card className="p-4 text-sm text-muted-foreground">Google Sheets isn't set up yet</Card>;
  if (isError && (error as { response?: { status?: number } })?.response?.status === 503) return notSetUp;
  if (isError || !data) return (
    <Card className="flex items-center justify-between gap-3 p-4 text-sm text-destructive">
      Couldn't load Google Sheet status.
      <Button variant="outline" size="sm" onClick={() => refetch()}>Retry</Button>
    </Card>
  );
  if (!data.enabled) return notSetUp;

  return (
    <Card className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex flex-col gap-1 text-sm">
        <span className="font-medium">Google Sheet</span>
        <span className="text-muted-foreground">{data.last_synced_at ? `Last synced ${timeAgo(data.last_synced_at)}` : "Not synced yet"}</span>
        {data.error_rows > 0 ? <Badge variant="destructive" className="w-fit">{data.error_rows} {data.error_rows === 1 ? "row needs" : "rows need"} attention — see Sync note column</Badge> : null}
        {data.last_error ? <span className="text-destructive">{data.last_error}</span> : null}
        {sync.isError ? <span className="text-destructive">{syncMessage(sync.error)}</span> : null}
      </div>
      <div className="flex gap-2">
        {data.url ? (
          <Button variant="outline" asChild><a href={data.url} target="_blank" rel="noreferrer"><ExternalLink className="size-4" />Open sheet</a></Button>
        ) : null}
        <Button onClick={() => sync.mutate()} disabled={sync.isPending}><RefreshCw className={sync.isPending ? "size-4 animate-spin" : "size-4"} />Sync now</Button>
      </div>
    </Card>
  );
}
