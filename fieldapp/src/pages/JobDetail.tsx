import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, ExternalLink } from 'lucide-react'
import { jobsAPI, jobTypeLabel } from '@/api/jobs'
import { PageHeader } from '@/components/PageHeader'
import { StatusBadge } from '@/components/StatusBadge'
import { ErrorState, LoadingList, PartialBanner } from '@/components/QueryState'
import LocationPicker, { type LocationValue } from '@/components/LocationPicker'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { getApiErrorMessage } from '@/lib/apiError'
import { jobStatusMeta } from '@/lib/jobStatus'

export default function JobDetail() {
  const id = Number(useParams().jobId)
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['job', id], queryFn: () => jobsAPI.get(id), enabled: Number.isFinite(id) })
  const [editing, setEditing] = useState(false)
  const [loc, setLoc] = useState<LocationValue>({ latitude: null, longitude: null, geofenceRadius: null })

  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['job', id] }), qc.invalidateQueries({ queryKey: ['jobs'] }), qc.invalidateQueries({ queryKey: ['active-days'] })])
  const act = useMutation({
    mutationFn: (what: 'start' | 'pause' | 'finish') => jobsAPI[what](id),
    onSuccess: (_d, what) => { toast.success({ start: 'Job started', pause: 'Job paused', finish: 'Job completed' }[what]); void refresh() },
    onError: (e) => toast.error(getApiErrorMessage(e, 'Could not update the job.')),
  })
  const save = useMutation({
    mutationFn: () => jobsAPI.update(id, { latitude: loc.latitude!, longitude: loc.longitude!, geofence_radius: loc.geofenceRadius ?? undefined }),
    onSuccess: () => { toast.success('Location saved'); setEditing(false); void refresh() },
    onError: (e) => toast.error(getApiErrorMessage(e, 'Could not save the location.')),
  })

  if (q.isLoading) return <LoadingList rows={3} />
  if (!q.data) return <ErrorState message={getApiErrorMessage(q.error, 'Could not load this job.')} onRetry={() => void q.refetch()} retrying={q.isFetching} />
  const j = q.data
  const meta = jobStatusMeta(j.status)
  const hasPin = j.latitude != null && j.longitude != null

  return (
    <div className="space-y-4">
      <Button asChild variant="ghost" size="sm" className="-ml-2"><Link to="/jobs"><ArrowLeft className="size-4" /> Jobs</Link></Button>
      {q.isError && <PartialBanner what="Latest job details" onRetry={() => void q.refetch()} />}
      <PageHeader
        title={j.customer_name ?? `Job #${j.id}`}
        description={<span className="inline-flex flex-wrap items-center gap-2"><StatusBadge status={meta.tone}>{meta.label}</StatusBadge> {jobTypeLabel(j.type)} · <span className="font-mono tabular-nums">{j.man_days} man-days</span>{j.active_today && <StatusBadge status="success">Active today</StatusBadge>}</span>}
        actions={
          <>
            {(j.status === 'created' || j.status === 'paused') && <Button onClick={() => act.mutate('start')} disabled={act.isPending}>Start</Button>}
            {j.status === 'in_progress' && <Button variant="outline" onClick={() => act.mutate('pause')} disabled={act.isPending}>Pause</Button>}
            {j.status === 'in_progress' && (
              <AlertDialog>
                <AlertDialogTrigger asChild><Button variant="outline" disabled={act.isPending}>Finish</Button></AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Finish this job?</AlertDialogTitle>
                    <AlertDialogDescription>This marks the job completed. Missing closure documents are recorded as warnings.</AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction onClick={() => act.mutate('finish')}>Finish job</AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
          </>
        }
      />

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="text-base">Customer</CardTitle></CardHeader>
          <CardContent className="space-y-1 text-sm">
            <p>{j.customer_name}</p>
            <p className="text-muted-foreground">{j.customer_phone ?? '—'}</p>
            <p className="text-muted-foreground">{[j.address_line_1, j.address_line_2, j.city, j.state, j.pincode].filter(Boolean).join(', ')}</p>
            {j.crm_lead_id && <p className="text-xs text-muted-foreground">CRM lead <span className="font-mono">#{j.crm_lead_id}</span></p>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="text-base">Site &amp; team</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>IP: {j.assigned_ip ? `${j.assigned_ip.first_name} ${j.assigned_ip.last_name} (${j.assigned_ip.is_internal ? 'internal' : 'external'})` : 'none assigned'}</p>
            <p>Supervisor: {j.assigned_admin_name ?? '—'}</p>
            <p>Slot: {j.slot_start && j.slot_end ? `${j.slot_start.slice(0, 5)}–${j.slot_end.slice(0, 5)}` : 'full day'}</p>
            <p className="flex flex-wrap items-center gap-2">
              Location: {hasPin ? <span className="font-mono text-xs">{j.latitude!.toFixed(5)}, {j.longitude!.toFixed(5)} · {j.geofence_radius ?? 100} m</span> : <StatusBadge status="warning">Not set</StatusBadge>}
              {j.google_map_link && <a href={j.google_map_link} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline">Map <ExternalLink className="size-3" /></a>}
            </p>
            <Button size="sm" variant="outline" onClick={() => { setLoc({ latitude: j.latitude ?? null, longitude: j.longitude ?? null, geofenceRadius: j.geofence_radius ?? 100 }); setEditing(true) }}>{hasPin ? 'Edit location' : 'Set location'}</Button>
          </CardContent>
        </Card>
      </div>

      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="max-h-[94dvh] w-[calc(100%-1rem)] overflow-y-auto sm:max-w-2xl">
          <DialogHeader><DialogTitle>Site location</DialogTitle><DialogDescription>Drop the pin or paste a Google Maps link. Attendance is fenced to this point.</DialogDescription></DialogHeader>
          <LocationPicker value={loc} onChange={setLoc} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(false)}>Cancel</Button>
            <Button onClick={() => save.mutate()} disabled={save.isPending || loc.latitude == null || loc.longitude == null}>{save.isPending ? 'Saving…' : 'Save'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
