import { useState } from 'react'
import { Link, useOutletContext } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useDebounced } from '@/hooks/useDebounced'
import { Plus, Search } from 'lucide-react'
import { jobsAPI, jobTypeLabel } from '@/api/jobs'
import type { Me } from '@/api/types'
import { PageHeader } from '@/components/PageHeader'
import { StatusBadge } from '@/components/StatusBadge'
import { EmptyState, ErrorState, LoadingList } from '@/components/QueryState'
import { DailyGate } from '@/components/DailyGate'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { getApiErrorMessage } from '@/lib/apiError'
import { jobStatusMeta } from '@/lib/jobStatus'

const STATUSES = ['', 'created', 'pending_approval', 'in_progress', 'paused', 'completed'] as const

export default function Jobs() {
  const me = useOutletContext<Me>()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<string>('')
  const debouncedSearch = useDebounced(search.trim())
  const params = { search: debouncedSearch || undefined, status: status || undefined }
  const q = useQuery({ queryKey: ['jobs', params], queryFn: () => jobsAPI.list(params), placeholderData: keepPreviousData })

  return (
    <div className="space-y-4">
      {me.kind === 'supervisor' && <DailyGate />}
      <PageHeader title="Jobs" description={me.kind === 'manager' ? 'All supervised sites' : 'Sites you supervise'} actions={<Button asChild><Link to="/jobs/new"><Plus className="size-4" /> New job</Link></Button>} />
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label="Search jobs" placeholder="Customer, city or phone" className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <Select value={status || 'all'} onValueChange={(v) => setStatus(v === 'all' ? '' : v)}>
          <SelectTrigger className="sm:w-48" aria-label="Status"><SelectValue /></SelectTrigger>
          <SelectContent>
            {STATUSES.map((s) => <SelectItem key={s || 'all'} value={s || 'all'}>{s ? jobStatusMeta(s).label : 'All statuses'}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      {q.isPending && !q.data && <LoadingList />}
      {q.isError && <ErrorState message={getApiErrorMessage(q.error, 'Could not load jobs.')} onRetry={() => void q.refetch()} retrying={q.isFetching} />}
      {q.data && q.data.length === 0 && (
        <EmptyState
          title="No jobs match"
          hint={search || status ? 'Try clearing the filters.' : 'Create your first job.'}
          action={!search && !status ? <Button asChild><Link to="/jobs/new"><Plus className="size-4" /> New job</Link></Button> : undefined}
        />
      )}
      {q.data && q.data.length > 0 && (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {q.data.map((j) => {
            const meta = jobStatusMeta(j.status)
            return (
              <li key={j.id}>
                <Link to={`/jobs/${j.id}`} className="block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <Card className="h-full transition-colors hover:bg-accent/20">
                    <CardContent className="space-y-2 p-4">
                      <div className="flex items-start justify-between gap-2">
                        <p className="truncate font-medium">{j.customer_name ?? `Job #${j.id}`}</p>
                        <StatusBadge status={meta.tone}>{meta.label}</StatusBadge>
                      </div>
                      <p className="text-xs text-muted-foreground">{jobTypeLabel(j.type)} · {j.city ?? '—'}</p>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <span>{j.assigned_ip ? `${j.assigned_ip.first_name} ${j.assigned_ip.last_name}` : 'No IP'}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{j.man_days} man-days</span>
                        {j.active_today && <StatusBadge status="success">Active today</StatusBadge>}
                        {me.kind === 'manager' && j.assigned_admin_name && <span>· {j.assigned_admin_name}</span>}
                      </div>
                    </CardContent>
                  </Card>
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
