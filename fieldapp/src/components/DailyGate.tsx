import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { activeDaysAPI } from '@/api/activeDays'
import { jobTypeLabel } from '@/api/jobs'
import type { ActiveDays } from '@/api/types'
import { blockedJobs, initialSelection, shouldPrompt, todayISO } from '@/lib/dailyGate'
import { getApiErrorMessage } from '@/lib/apiError'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { StatusBadge } from '@/components/StatusBadge'
import { PartialBanner } from '@/components/QueryState'

// Set only by a successful save; "Later" closes the dialog without suppressing it.
const DISMISS_KEY = 'fieldapp.dailyGate.dismissed'
const readDismissed = () => { try { return localStorage.getItem(DISMISS_KEY) } catch { return null } }
const writeDismissed = (d: string) => { try { localStorage.setItem(DISMISS_KEY, d) } catch { /* private mode */ } }

/** Asks the supervisor which sites are active today. Rendered on Jobs and Attendance. */
export function DailyGate({ force = false }: { force?: boolean }) {
  const today = todayISO()
  const q = useQuery({ queryKey: ['active-days', today], queryFn: () => activeDaysAPI.get(today) })
  // A failed load must be visible: the page below still works, only the gate is missing.
  const banner = q.isError ? <PartialBanner what="Today's active sites" onRetry={() => void q.refetch()} /> : null
  if (!q.data) return banner
  // Mounted once data arrives, so initial open/selection state is derived without an effect.
  return <>{banner}<GateDialog key={q.data.work_date} data={q.data} today={today} force={force} /></>
}

function GateDialog({ data, today, force }: { data: ActiveDays; today: string; force: boolean }) {
  const qc = useQueryClient()
  const [open, setOpen] = useState(() => force || shouldPrompt(data, readDismissed(), today))
  const [selected, setSelected] = useState<number[]>(() => initialSelection(data.jobs))

  const save = useMutation({
    mutationFn: () => activeDaysAPI.set({ work_date: today, job_ids: selected }),
    onSuccess: () => {
      writeDismissed(today)
      toast.success('Active sites saved')
      setOpen(false)
      void qc.invalidateQueries({ queryKey: ['active-days'] })
      void qc.invalidateQueries({ queryKey: ['jobs'] })
    },
    onError: (e) => toast.error(getApiErrorMessage(e, 'Could not save active sites.')),
  })

  const blocked = blockedJobs(selected, data.jobs)
  const toggle = (id: number, on: boolean) => setSelected((s) => (on ? [...new Set([...s, id])] : s.filter((x) => x !== id)))

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[94dvh] w-[calc(100%-1rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Which sites are active today?</DialogTitle>
          <DialogDescription>Each ticked site counts one man-day. Attendance can only be marked at active sites.</DialogDescription>
        </DialogHeader>
        <ul className="divide-y rounded-lg border">
          {data.jobs.map((j) => {
            const id = `gate-${j.job_id}`
            return (
              <li key={j.job_id} className="flex items-center gap-3 px-3 py-2">
                <Checkbox id={id} checked={selected.includes(j.job_id)} onCheckedChange={(v) => toggle(j.job_id, v === true)} />
                <label htmlFor={id} className="flex min-w-0 flex-1 flex-col text-sm">
                  <span className="truncate font-medium">{j.customer_name ?? `Job #${j.job_id}`}</span>
                  <span className="text-xs text-muted-foreground">{jobTypeLabel(j.type)} · {j.city ?? '—'}</span>
                </label>
                {!j.has_location && (
                  <Button asChild size="sm" variant="outline"><Link to={`/jobs/${j.job_id}`} onClick={() => setOpen(false)}>Set location</Link></Button>
                )}
              </li>
            )
          })}
        </ul>
        {blocked.length > 0 && <StatusBadge status="warning">{blocked.length} selected site{blocked.length > 1 ? 's need' : ' needs'} a location first</StatusBadge>}
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>Later</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || blocked.length > 0}>{save.isPending ? 'Saving…' : `Save ${selected.length} active`}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
