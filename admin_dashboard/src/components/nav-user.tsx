import { CircleUser, EllipsisVertical, KeyRound, Languages, LogOut } from "lucide-react"
import { toast } from "sonner"

import {
  Avatar,
  AvatarFallback,
} from "@/components/ui/avatar"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar"
import { Link, useNavigate } from "react-router-dom"
import { useQueryClient } from "@tanstack/react-query"
import { authAPI } from "@/api/services"
import { chosenLang, switchLanguage } from "@/lib/i18n"

export function NavUser({
  user,
}: Readonly<{
  user: {
    name: string
    email: string
    is_superadmin?: boolean
    is_dev?: boolean
    is_city_ops?: boolean
  }
}>) {
  const { isMobile } = useSidebar()
  const navigate = useNavigate()
  const queryClient = useQueryClient()


  const handleLogout = async () => {
    try {
      await authAPI.logout()
    } catch {
      toast.error('Could not sign out. Check your internet connection, then try again.')
      return
    }
    queryClient.clear()
    navigate('/login')
  }

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              size="lg"
              className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
            >
              <Avatar className="size-8 rounded-full">
                <AvatarFallback className="rounded-full bg-secondary text-xs font-semibold text-secondary-foreground">
                  {user.name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || '?'}
                </AvatarFallback>
              </Avatar>
              <div className="grid flex-1 text-left text-sm leading-tight ml-0.5">
                <span className="truncate font-medium flex items-center gap-2">
                  {user.name}
                  
                </span>
                <span className="text-muted-foreground truncate text-xs">
                  {user.email}
                </span>
              </div>
              <EllipsisVertical className="ml-auto size-4" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg"
            side={isMobile ? "bottom" : "right"}
            align="end"
            sideOffset={4}
          >
            <DropdownMenuLabel className="p-0 font-normal">
              <div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
                <Avatar className="h-8 w-8 rounded-lg">
                  <AvatarFallback className="rounded-lg">
                    {user.name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || '?'}
                  </AvatarFallback>
                </Avatar>
                <div className="grid flex-1 text-left text-sm leading-tight">
                  <span className="text-muted-foreground truncate text-xs">
                    {user.email}
                  </span>
                </div>
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <Link to="/dashboard/profile">
                <CircleUser />
                Profile
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => switchLanguage(chosenLang() === "hi" ? "en" : "hi")}>
              <Languages />
              <span translate="no">{chosenLang() === "hi" ? "Switch to English" : "हिंदी में बदलें"}</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {(user.is_superadmin || user.is_dev || user.is_city_ops) && (
              <>
                <DropdownMenuItem asChild>
                  <Link to="/dashboard/team">
                    <KeyRound />
                    Reset admin password
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuItem onClick={handleLogout}>
              <LogOut />
              Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
