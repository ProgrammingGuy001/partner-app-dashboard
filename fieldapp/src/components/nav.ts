import { Briefcase, CalendarCheck, ClipboardCheck, FileText, Map, Package, Users, type LucideIcon } from 'lucide-react'
import type { Kind } from '@/api/types'

export interface NavItem { title: string; url: string; icon: LucideIcon }

const STAFF: NavItem[] = [
  { title: 'Jobs', url: '/jobs', icon: Briefcase },
  { title: 'Documents', url: '/documents', icon: FileText },
  { title: 'Roster', url: '/roster', icon: Map },
  { title: 'Attendance', url: '/attendance', icon: CalendarCheck },
  { title: 'IPs', url: '/ips', icon: Users },
  { title: 'Requisite', url: '/requisite', icon: ClipboardCheck },
  { title: 'GRN', url: '/grn', icon: Package },
]
const IP: NavItem[] = STAFF.filter((i) => ['/attendance', '/requisite', '/grn'].includes(i.url))

export const NAV: Record<Kind, NavItem[]> = { ip: IP, supervisor: STAFF, manager: STAFF }
