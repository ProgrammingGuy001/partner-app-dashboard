import client from './client'

export interface IPListItem { id: number; first_name?: string | null; last_name?: string | null; phone_number: string; is_internal: boolean; is_id_verified: boolean }

export const ipsAPI = {
  list: (params: { supervisor_id?: number } = {}) => client.get<IPListItem[]>('/ips', { params }).then((r) => r.data),
}
export const ipName = (i: IPListItem) => [i.first_name, i.last_name].filter(Boolean).join(' ') || i.phone_number
