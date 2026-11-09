import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useOutletContext } from 'react-router-dom'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import axios from 'axios'
import { toast } from 'sonner'
import { ArrowLeft, Search } from 'lucide-react'
import { jobsAPI, JOB_TYPES, jobTypeLabel } from '@/api/jobs'
import { ipName, ipsAPI } from '@/api/ips'
import type { DuplicateMatch, Me } from '@/api/types'
import { PageHeader } from '@/components/PageHeader'
import { PartialBanner } from '@/components/QueryState'
import LocationPicker, { type LocationValue } from '@/components/LocationPicker'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { getApiErrorMessage } from '@/lib/apiError'
import { jobStatusMeta } from '@/lib/jobStatus'
import { useDebounced } from '@/hooks/useDebounced'

const SLOTLESS = new Set(['installation', 'grn'])
const DRAWING_REQUIRED = new Set(['site_validation', 'installation'])
const DEFAULT_RADIUS_M = 100
const blankToUndefined = (v: unknown) => (v === '' ? undefined : v)

const makeSchema = (kind: Me['kind']) => z.object({
  crm_lead_id: z.number().int().positive().optional(),
  customer_name: z.string().min(1, 'Customer name is required'),
  customer_phone: z.string().regex(/^(\+?91)?[6-9]\d{9}$/, 'Enter a 10-digit mobile number').or(z.literal('')),
  address_line_1: z.string().min(1, 'Address is required'),
  address_line_2: z.string().optional(),
  city: z.string().min(1, 'City is required'),
  state: z.string().min(1, 'State is required'),
  pincode: z.preprocess(blankToUndefined, z.coerce.number({ message: 'Enter a 6-digit pincode' }).int('Enter a 6-digit pincode').min(100000, 'Enter a 6-digit pincode').max(999999, 'Enter a 6-digit pincode')),
  type: z.enum(JOB_TYPES),
  ipMode: z.enum(['none', 'internal', 'external']),
  assigned_ip_id: z.coerce.number().optional(),
  external_name: z.string().optional(),
  external_phone: z.string().optional(),
  admin_assigned: z.preprocess(blankToUndefined, z.coerce.number().int().positive().optional()),
  slot_start: z.string().optional(),
  slot_end: z.string().optional(),
  drawing_document_link: z.string().url('Enter a link').or(z.literal('')).optional(),
}).superRefine((v, ctx) => {
  if (kind === 'manager' && !v.admin_assigned) ctx.addIssue({ code: 'custom', path: ['admin_assigned'], message: "Enter the owning supervisor's ID" })
  if (v.ipMode === 'internal' && !v.assigned_ip_id) ctx.addIssue({ code: 'custom', path: ['assigned_ip_id'], message: 'Pick an IP' })
  if (v.ipMode === 'external') {
    if (!v.external_name?.trim()) ctx.addIssue({ code: 'custom', path: ['external_name'], message: 'Name is required' })
    if (!/^(\+?91)?[6-9]\d{9}$/.test(v.external_phone ?? '')) ctx.addIssue({ code: 'custom', path: ['external_phone'], message: 'Enter a 10-digit mobile number' })
  }
  if (!SLOTLESS.has(v.type)) {
    if (!v.slot_start || !v.slot_end) ctx.addIssue({ code: 'custom', path: ['slot_start'], message: 'Set the visit slot' })
    else if (v.slot_end <= v.slot_start) ctx.addIssue({ code: 'custom', path: ['slot_end'], message: 'End must be after start' })
  }
  if (DRAWING_REQUIRED.has(v.type) && !v.drawing_document_link) ctx.addIssue({ code: 'custom', path: ['drawing_document_link'], message: 'A drawing link is required for this job type' })
})
type Schema = ReturnType<typeof makeSchema>
type Values = z.output<Schema>
type FormInput = z.input<Schema>

export default function JobCreate() {
  const me = useOutletContext<Me>()
  const navigate = useNavigate()
  const [leadQuery, setLeadQuery] = useState('')
  const [loc, setLoc] = useState<LocationValue>({ latitude: null, longitude: null, geofenceRadius: DEFAULT_RADIUS_M })
  const [dupes, setDupes] = useState<DuplicateMatch[] | null>(null)
  const [locError, setLocError] = useState(false)
  const [lastValues, setLastValues] = useState<Values | null>(null)

  const schema = useMemo(() => makeSchema(me.kind), [me.kind])
  const form = useForm<FormInput, unknown, Values>({ resolver: zodResolver(schema), defaultValues: { customer_phone: '', type: 'measurement', ipMode: 'none', address_line_2: '', drawing_document_link: '' } })
  const type = useWatch({ control: form.control, name: 'type' })
  const ipMode = useWatch({ control: form.control, name: 'ipMode' })
  const assignedIpId = useWatch({ control: form.control, name: 'assigned_ip_id' })

  const ips = useQuery({ queryKey: ['ips', {}], queryFn: () => ipsAPI.list() })
  const debouncedQuery = useDebounced(leadQuery.trim())
  const isNumeric = /^\d+$/.test(debouncedQuery)
  const typedNumeric = /^\d+$/.test(leadQuery.trim())
  const leads = useQuery({ queryKey: ['leads', debouncedQuery], queryFn: () => jobsAPI.searchLeads(debouncedQuery), enabled: !isNumeric && debouncedQuery.length >= 2 })

  const applyLead = async (id: number) => {
    try {
      const lead = await jobsAPI.lookupLead(id)
      form.setValue('crm_lead_id', lead.crm_lead_id)
      form.setValue('customer_name', lead.customer_name)
      form.setValue('customer_phone', (lead.phone ?? '').replace(/\D/g, '').slice(-10))
      form.setValue('address_line_1', lead.address_line_1)
      form.setValue('address_line_2', lead.address_line_2)
      form.setValue('city', lead.city)
      form.setValue('state', lead.state)
      if (lead.pincode) form.setValue('pincode', lead.pincode)
      if (lead.suggested_type && (JOB_TYPES as readonly string[]).includes(lead.suggested_type)) form.setValue('type', lead.suggested_type as Values['type'])
      toast.success(`Lead #${lead.crm_lead_id} loaded${lead.suggested_type ? ` · suggested ${jobTypeLabel(lead.suggested_type)}` : ''}`)
      setLeadQuery('')
    } catch (e) { toast.error(getApiErrorMessage(e, 'Could not load that lead.')) }
  }

  useEffect(() => { if (SLOTLESS.has(type)) { form.setValue('slot_start', undefined); form.setValue('slot_end', undefined) } }, [type, form])

  const body = (v: Values, force = false) => ({
    crm_lead_id: v.crm_lead_id,
    customer_name: v.customer_name,
    customer_phone: v.customer_phone || undefined,
    address_line_1: v.address_line_1,
    address_line_2: v.address_line_2 || undefined,
    city: v.city, state: v.state, pincode: v.pincode, type: v.type,
    latitude: loc.latitude!, longitude: loc.longitude!, geofence_radius: loc.geofenceRadius ?? DEFAULT_RADIUS_M,
    assigned_ip_id: v.ipMode === 'internal' ? v.assigned_ip_id : undefined,
    external_ip: v.ipMode === 'external' ? { name: v.external_name!.trim(), phone_number: v.external_phone! } : undefined,
    admin_assigned: me.kind === 'manager' ? v.admin_assigned : undefined,
    slot_start: SLOTLESS.has(v.type) ? undefined : v.slot_start,
    slot_end: SLOTLESS.has(v.type) ? undefined : v.slot_end,
    drawing_document_link: v.drawing_document_link || undefined,
    force,
  })

  const create = useMutation({
    mutationFn: ({ v, force }: { v: Values; force: boolean }) => jobsAPI.create(body(v, force)),
    onSuccess: (job) => { toast.success(job.status === 'pending_approval' ? 'Job sent for approval' : 'Job created'); navigate(`/jobs/${job.id}`) },
    onError: (e) => {
      // Only the duplicate guard's 409 carries matches; an external-IP conflict is a plain 409.
      const matches = axios.isAxiosError(e) && e.response?.status === 409 ? (e.response.data as { matches?: unknown } | undefined)?.matches : undefined
      if (Array.isArray(matches)) { setDupes(matches as DuplicateMatch[]); return }
      toast.error(getApiErrorMessage(e, 'Could not create the job.'))
    },
  })

  const submit = (v: Values) => {
    if (loc.latitude == null || loc.longitude == null) { setLocError(true); toast.error('Set the site location on the map'); return }
    setLocError(false)
    setLastValues(v)
    create.mutate({ v, force: false })
  }
  const err = (k: keyof FormInput) => {
    const m = form.formState.errors[k]?.message as string | undefined
    return m ? <p role="alert" className="text-xs text-destructive">{m}</p> : null
  }
  const inv = (k: keyof FormInput) => ({ 'aria-invalid': form.formState.errors[k] ? true : undefined })

  return (
    <form className="space-y-4" noValidate onSubmit={form.handleSubmit(submit)}>
      <Button asChild variant="ghost" size="sm" className="-ml-2"><Link to="/jobs"><ArrowLeft className="size-4" /> Jobs</Link></Button>
      <PageHeader title="New job" description="Search the CRM lead first; location and job type are required." />

      <Card>
        <CardHeader><CardTitle className="text-base">CRM lead</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input aria-label="Search CRM by name or lead ID" placeholder="Customer name or lead ID" className="pl-9" maxLength={100} value={leadQuery} onChange={(e) => setLeadQuery(e.target.value)} />
            </div>
            {typedNumeric && <Button type="button" variant="outline" onClick={() => void applyLead(Number(leadQuery))}>Load #{leadQuery}</Button>}
          </div>
          {leads.isFetching && <p className="text-xs text-muted-foreground">Searching…</p>}
          {leads.isError && <PartialBanner what="CRM search" onRetry={() => void leads.refetch()} />}
          {leads.data && leads.data.length > 0 && (
            <ul className="divide-y rounded-lg border">
              {leads.data.map((l) => (
                <li key={l.id}><button type="button" className="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-accent/20" onClick={() => void applyLead(l.id)}><span>{l.name}{l.contact_name ? ` · ${l.contact_name}` : ''}</span><span className="font-mono text-xs text-muted-foreground">#{l.id}</span></button></li>
              ))}
            </ul>
          )}
          {leads.data && leads.data.length === 0 && <p className="text-xs text-muted-foreground">No leads match. Fill the customer in manually.</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Customer &amp; site</CardTitle></CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="customer_name">Customer name</Label><Input id="customer_name" {...inv('customer_name')} {...form.register('customer_name')} />{err('customer_name')}</div>
          <div className="space-y-1.5"><Label htmlFor="customer_phone">Customer phone</Label><Input id="customer_phone" inputMode="numeric" {...inv('customer_phone')} {...form.register('customer_phone')} />{err('customer_phone')}</div>
          <div className="space-y-1.5"><Label htmlFor="pincode">Pincode</Label><Input id="pincode" inputMode="numeric" {...inv('pincode')} {...form.register('pincode')} />{err('pincode')}</div>
          <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="address_line_1">Address line 1</Label><Input id="address_line_1" {...inv('address_line_1')} {...form.register('address_line_1')} />{err('address_line_1')}</div>
          <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="address_line_2">Address line 2</Label><Input id="address_line_2" {...form.register('address_line_2')} /></div>
          <div className="space-y-1.5"><Label htmlFor="city">City</Label><Input id="city" {...inv('city')} {...form.register('city')} />{err('city')}</div>
          <div className="space-y-1.5"><Label htmlFor="state">State</Label><Input id="state" {...inv('state')} {...form.register('state')} />{err('state')}</div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label>Site location <span className="text-destructive">*</span></Label>
            <LocationPicker value={loc} onChange={setLoc} onAddress={(a) => { if (a.address_line_1 && !form.getValues('address_line_1')) form.setValue('address_line_1', a.address_line_1); if (a.city && !form.getValues('city')) form.setValue('city', a.city); if (a.state && !form.getValues('state')) form.setValue('state', a.state); if (a.pincode && !form.getValues('pincode')) form.setValue('pincode', Number(a.pincode)) }} />
            {locError && <p role="alert" className="text-xs text-destructive">Set the site location before creating the job.</p>}
            <p className="text-xs text-muted-foreground">Use GPS, paste a Google Maps link, or drop the pin. Attendance is fenced to this point.</p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Job</CardTitle></CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="type">Job type</Label>
            <Select value={type} onValueChange={(v) => form.setValue('type', v as Values['type'])}>
              <SelectTrigger id="type"><SelectValue /></SelectTrigger>
              <SelectContent>{JOB_TYPES.map((t) => <SelectItem key={t} value={t}>{jobTypeLabel(t)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          {!SLOTLESS.has(type) && (
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1.5"><Label htmlFor="slot_start">Slot start</Label><Input id="slot_start" type="time" {...inv('slot_start')} {...form.register('slot_start')} />{err('slot_start')}</div>
              <div className="space-y-1.5"><Label htmlFor="slot_end">Slot end</Label><Input id="slot_end" type="time" {...inv('slot_end')} {...form.register('slot_end')} />{err('slot_end')}</div>
            </div>
          )}
          <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="drawing">Drawing link {DRAWING_REQUIRED.has(type) && <span className="text-destructive">*</span>}</Label><Input id="drawing" type="url" placeholder="https://" {...inv('drawing_document_link')} {...form.register('drawing_document_link')} />{err('drawing_document_link')}</div>
          {me.kind === 'manager' && (
            <div className="space-y-1.5"><Label htmlFor="admin_assigned">Supervisor ID</Label><Input id="admin_assigned" inputMode="numeric" {...inv('admin_assigned')} {...form.register('admin_assigned')} />{err('admin_assigned')}<p className="text-xs text-muted-foreground">Managers must name the owning supervisor.</p></div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Installation partner</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2" role="group" aria-label="IP source">
            {(['none', 'internal', 'external'] as const).map((m) => (
              <Button key={m} type="button" variant={ipMode === m ? 'default' : 'outline'} size="sm" aria-pressed={ipMode === m} onClick={() => { form.setValue('ipMode', m); form.setValue('assigned_ip_id', undefined); form.setValue('external_name', undefined); form.setValue('external_phone', undefined) }}>{m === 'none' ? 'No IP yet' : m === 'internal' ? 'From my IPs' : 'External IP'}</Button>
            ))}
          </div>
          {ipMode === 'internal' && (
            <div className="space-y-1.5">
              {ips.isError && <PartialBanner what="Your IP list" onRetry={() => void ips.refetch()} />}
              {ips.data?.length === 0 ? <p className="text-sm text-muted-foreground">No IPs mapped to you yet — add an external IP.</p> : (
              <Select value={assignedIpId ? String(assignedIpId) : ''} onValueChange={(v) => form.setValue('assigned_ip_id', Number(v), { shouldValidate: true })}>
                <SelectTrigger aria-label="IP"><SelectValue placeholder={ips.isLoading ? 'Loading…' : 'Pick an IP'} /></SelectTrigger>
                <SelectContent>{(ips.data ?? []).map((i) => <SelectItem key={i.id} value={String(i.id)}>{ipName(i)} · {i.is_internal ? 'internal' : 'external'}</SelectItem>)}</SelectContent>
              </Select>
              )}
              {err('assigned_ip_id')}
            </div>
          )}
          {ipMode === 'external' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5"><Label htmlFor="external_name">Name</Label><Input id="external_name" {...inv('external_name')} {...form.register('external_name')} />{err('external_name')}</div>
              <div className="space-y-1.5"><Label htmlFor="external_phone">Mobile</Label><Input id="external_phone" inputMode="numeric" {...inv('external_phone')} {...form.register('external_phone')} />{err('external_phone')}</div>
            </div>
          )}
        </CardContent>
      </Card>

      <div className="sticky bottom-[calc(4rem+env(safe-area-inset-bottom))] flex justify-end gap-2 border-t bg-background py-3 md:static md:border-0">
        <Button asChild variant="outline"><Link to="/jobs">Cancel</Link></Button>
        <Button type="submit" disabled={create.isPending}>{create.isPending ? 'Creating…' : 'Create job'}</Button>
      </div>

      <Dialog open={dupes !== null} onOpenChange={(o) => !o && setDupes(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>A job already exists</DialogTitle>
            <DialogDescription>An open job matches this customer or CRM lead.</DialogDescription>
          </DialogHeader>
          <ul className="divide-y rounded-lg border text-sm">
            {(dupes ?? []).map((d) => (
              <li key={d.id} className="flex items-center justify-between px-3 py-2">
                <Link to={`/jobs/${d.id}`} className="underline-offset-2 hover:underline">#{d.id} {d.customer_name} · {jobTypeLabel(d.type)}</Link>
                <span className="text-xs text-muted-foreground">{jobStatusMeta(d.status).label}{d.assigned_admin_name ? ` · ${d.assigned_admin_name}` : ''}</span>
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDupes(null)}>Go back</Button>
            {me.kind === 'manager' && <Button onClick={() => { setDupes(null); if (lastValues) create.mutate({ v: lastValues, force: true }) }} disabled={create.isPending}>Create anyway</Button>}
          </DialogFooter>
          {me.kind !== 'manager' && <p className="text-xs text-muted-foreground">Only a manager can create a duplicate.</p>}
        </DialogContent>
      </Dialog>
    </form>
  )
}
