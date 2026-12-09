import React from 'react';
import { useParams, Link } from 'react-router-dom';
import type { JobStatusLog } from '@/api/services';
import { useJobHistory } from '@/hooks/useJobs';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { formatDateTimeIST, formatDuration } from '@/lib/utils';
import {
   Table,
   TableBody,
   TableCell,
   TableHead,
   TableHeader,
   TableRow,
} from "@/components/ui/table"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { StatusBadge } from "@/components/StatusBadge"
import { PageHeader } from "@/components/PageHeader"
import { jobStatusMeta } from "@/lib/jobStatus"

const statusLabel = (status?: string | null) => jobStatusMeta(status).label

const JobHistory: React.FC = () => {
   const { jobId } = useParams<{ jobId: string }>();
   const jobIdNum = jobId ? Number.parseInt(jobId) : undefined;
   const { data: history = [], isLoading, isError, refetch } = useJobHistory(jobIdNum);

   return (
      <div className="flex flex-col gap-5 sm:gap-6">
         <PageHeader
            title="Job history"
            description="Each time this job changed status"
            actions={
               <>
                  <Button asChild variant="outline" className="gap-2">
                     <Link to="/dashboard/jobs"><ArrowLeft className="size-4" /> Back to jobs</Link>
                  </Button>
                  <Button variant="outline" size="icon" aria-label="Refresh history" onClick={() => refetch()} disabled={isLoading}>
                     <RefreshCw className={`size-4 ${isLoading ? 'animate-spin' : ''}`} />
                  </Button>
               </>
            }
         />

         <Card>
            <CardHeader>
               <CardTitle>What happened, and when</CardTitle>
            </CardHeader>
            <CardContent>
               {isLoading ? (
                  <div className="p-8 text-center text-muted-foreground">
                     Loading history…
                  </div>
               ) : isError ? (
                  <div role="alert" className="space-y-3 p-8 text-center">
                     <p className="font-semibold">The history could not be loaded.</p>
                     <p className="text-sm text-muted-foreground">Check your internet connection, then try again.</p>
                     <Button variant="outline" onClick={() => refetch()}>Try again</Button>
                  </div>
               ) : (
                  <>
                  <div className="divide-y md:hidden">
                     {history.map((log, index) => (
                        <HistoryMobileCard
                           key={log.id}
                           log={log}
                           index={index}
                           history={history}
                        />
                     ))}
                     {history.length === 0 && (
                        <div className="p-8 text-center text-muted-foreground">Nothing has happened on this job yet.</div>
                     )}
                  </div>
                  <div className="hidden overflow-x-auto md:block">
                  <Table>
                     <TableHeader>
                        <TableRow>
                           <TableHead>Status</TableHead>
                           <TableHead>Notes</TableHead>
                           <TableHead>When (IST)</TableHead>
                           <TableHead>Time spent</TableHead>
                        </TableRow>
                     </TableHeader>
                     <TableBody>
                        {history.map((log, index) => {
                           const currentTs = log.timestamp || log.created_at;
                           const prevTs = history[index - 1]?.timestamp || history[index - 1]?.created_at;
                           let duration = null;
                           if (index === 0 && currentTs) {
                              if (log.status === 'in_progress' || log.status === 'paused') {
                                 duration = new Date().getTime() - new Date(currentTs).getTime();
                              }
                           } else if (currentTs && prevTs) {
                              duration = new Date(prevTs).getTime() - new Date(currentTs).getTime();
                           }

                           return (
                              <TableRow key={log.id}>
                                 <TableCell>
                                    <StatusBadge status={jobStatusMeta(log.status).tone}>
                                       {statusLabel(log.status)}
                                    </StatusBadge>
                                 </TableCell>
                                 <TableCell>{log.notes}</TableCell>
                                 <TableCell>{currentTs ? formatDateTimeIST(currentTs) : '-'}</TableCell>
                                 <TableCell className="text-muted-foreground">
                                    {duration ? formatDuration(duration) : '-'}
                                 </TableCell>
                              </TableRow>
                           );
                        })}
                        {history.length === 0 && (
                           <TableRow>
                              <TableCell colSpan={4} className="h-24 text-center">
                                 Nothing has happened on this job yet.
                              </TableCell>
                           </TableRow>
                        )}
                     </TableBody>
                  </Table>
                  </div>
                  </>
               )}
            </CardContent>
         </Card>
      </div>
   );
};

const HistoryMobileCard: React.FC<{
   log: JobStatusLog;
   index: number;
   history: JobStatusLog[];
}> = ({ log, index, history }) => {
   const currentTs = log.timestamp || log.created_at;
   const prevTs = history[index - 1]?.timestamp || history[index - 1]?.created_at;
   let duration: number | null = null;
   if (index === 0 && currentTs) {
      if (log.status === 'in_progress' || log.status === 'paused') {
         duration = new Date().getTime() - new Date(currentTs).getTime();
      }
   } else if (currentTs && prevTs) {
      duration = new Date(prevTs).getTime() - new Date(currentTs).getTime();
   }

   return (
      <article className="p-4">
         <div className="flex items-start justify-between gap-3">
            <StatusBadge status={jobStatusMeta(log.status).tone}>
               {statusLabel(log.status)}
            </StatusBadge>
            <span className="text-xs text-muted-foreground">#{index + 1}</span>
         </div>
         <div className="mt-3 space-y-2 text-sm">
            <div>
               <p className="text-xs text-muted-foreground">When</p>
               <p className="mt-1">{currentTs ? formatDateTimeIST(currentTs) : '-'}</p>
            </div>
            <div>
               <p className="text-xs uppercase tracking-wide text-muted-foreground">Time spent</p>
               <p className="mt-1 text-muted-foreground">{duration ? formatDuration(duration) : '-'}</p>
            </div>
            <div>
               <p className="text-xs text-muted-foreground">Notes</p>
               <p className="mt-1 break-words">{log.notes || <span className="italic text-muted-foreground">No notes</span>}</p>
            </div>
         </div>
      </article>
   );
};

export default JobHistory;
