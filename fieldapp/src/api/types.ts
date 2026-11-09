export type Kind = 'ip' | 'supervisor' | 'manager'

export interface Me {
  kind: Kind
  id: number
  name: string
  email?: string | null
  phone_number?: string | null
  is_internal?: boolean | null
  supervisor_ids?: number[] | null
}

export interface AssignedIP { id: number; first_name: string; last_name: string; phone_number: string; is_internal: boolean }

export interface Job {
  id: number
  crm_lead_id?: number | null
  name?: string | null
  customer_name?: string | null
  customer_phone?: string | null
  address_line_1?: string | null
  address_line_2?: string | null
  city?: string | null
  state?: string | null
  pincode?: number | null
  type?: string | null
  status: string
  assigned_ip_id?: number | null
  assigned_ip?: AssignedIP | null
  assigned_admin_name?: string | null
  supervisor_id?: number | null
  latitude?: number | null
  longitude?: number | null
  geofence_radius?: number | null
  google_map_link?: string | null
  start_date?: string | null
  slot_start?: string | null
  slot_end?: string | null
  drawing_document_link?: string | null
  sales_order?: string | null
  active_today: boolean
  man_days: number
}

export interface DuplicateMatch { id: number; customer_name?: string | null; status: string; type?: string | null; crm_lead_id?: number | null; assigned_admin_name?: string | null }

export interface JobCreateBody {
  crm_lead_id?: number
  customer_name: string
  customer_phone?: string
  address_line_1: string
  address_line_2?: string
  city: string
  state: string
  pincode: number
  type: string
  latitude: number
  longitude: number
  geofence_radius?: number
  assigned_ip_id?: number | null
  external_ip?: { name: string; phone_number: string }
  admin_assigned?: number
  slot_start?: string
  slot_end?: string
  drawing_document_link?: string
  force?: boolean
}

export interface LeadLookup {
  crm_lead_id: number
  customer_name: string
  phone: string
  address_line_1: string
  address_line_2: string
  city: string
  state: string
  pincode: number | null
  stage_id: number | null
  suggested_type: string | null
}

export interface ActiveDayJob { job_id: number; customer_name?: string | null; city?: string | null; type?: string | null; status: string; has_location: boolean; active: boolean; active_yesterday: boolean }
export interface ActiveDays { work_date: string; done: boolean; jobs: ActiveDayJob[] }
