import type { LucideIcon } from "lucide-react"
import { Link, useLocation } from "react-router-dom"

import {
  useSidebar,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar"

interface NavGroup {
  label: string
  items: {
    title: string
    url: string
    icon?: LucideIcon
  }[]
}

export function NavMain({
  groups,
}: Readonly<{
  groups: NavGroup[]
}>) {
  const location = useLocation()
  const { setOpenMobile } = useSidebar()

  const isActive = (url: string) => {
    if (url === '/dashboard') {
      return location.pathname === '/dashboard'
    }
    return location.pathname.startsWith(url)
  }

  return (
    <>
      {groups.map((group) => (
        <SidebarGroup key={group.label}>
          <SidebarGroupLabel className="px-2.5 text-xs font-medium text-muted-foreground">
            {group.label}
          </SidebarGroupLabel>
          <SidebarGroupContent className="flex flex-col gap-1">
            <SidebarMenu className="gap-0.5">
              {group.items.map((item) => (
                <SidebarMenuItem key={item.title}>
                  <SidebarMenuButton
                    asChild
                    tooltip={item.title}
                    isActive={isActive(item.url)}
                    className="h-9 rounded-lg px-2.5 hover:bg-sidebar-accent/50 data-[active=true]:hover:bg-sidebar-accent [&>svg]:text-muted-foreground data-[active=true]:[&>svg]:text-sidebar-accent-foreground"
                  >
                    <Link to={item.url} onClick={() => setOpenMobile(false)} className="flex items-center gap-2.5">
                      {item.icon && <item.icon />}
                      <span>{item.title}</span>
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      ))}
    </>
  )
}
