import { useState } from "react"
import { CircleUser, EllipsisVertical, KeyRound, Languages, Loader2, LogOut } from "lucide-react"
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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar"
import { Link, useNavigate } from "react-router-dom"
import { useQueryClient } from "@tanstack/react-query"
import { authAPI } from "@/api/services"
import { getApiErrorMessage } from "@/lib/apiError"
import { chosenLang, switchLanguage } from "@/lib/i18n"

export function NavUser({
  user,
}: Readonly<{
  user: {
    name: string
    email: string
    is_superadmin?: boolean
    is_dev?: boolean
  }
}>) {
  const { isMobile } = useSidebar()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const [resetOpen, setResetOpen] = useState(false)
  const [targetEmail, setTargetEmail] = useState("")
  const [newPassword, setNewPassword] = useState("")
  const [submitting, setSubmitting] = useState(false)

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

  const handleResetPassword = async () => {
    if (!targetEmail.trim() || newPassword.length < 8) {
      toast.error("Enter the admin's email and a new password with at least 8 characters")
      return
    }
    setSubmitting(true)
    try {
      await authAPI.resetPassword(targetEmail.trim(), newPassword)
      toast.success(`Password reset for ${targetEmail.trim()}`)
      setResetOpen(false)
      setTargetEmail("")
      setNewPassword("")
    } catch (error) {
      toast.error(getApiErrorMessage(error, "The password was not changed. Check the email and try again."))
    } finally {
      setSubmitting(false)
    }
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
                  {user.is_superadmin ? 'SA' : 'AD'}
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
                    {user.is_superadmin ? 'SA' : 'AD'}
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
            {(user.is_superadmin || user.is_dev) && (
              <>
                <DropdownMenuItem onClick={() => setResetOpen(true)}>
                  <KeyRound />
                  Reset admin password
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

      <Dialog open={resetOpen} onOpenChange={setResetOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Reset admin password</DialogTitle>
            <DialogDescription>
              Set a new password for another admin. They will need to use it the next time they sign in. Nothing else changes.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-2">
            <div className="grid gap-2">
              <Label htmlFor="reset-email">Admin email</Label>
              <Input
                id="reset-email"
                type="email"
                placeholder="admin@ayena.in"
                value={targetEmail}
                onChange={(e) => setTargetEmail(e.target.value)}
                autoComplete="off"
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="reset-password">New password</Label>
              <Input
                id="reset-password"
                type="password"
                placeholder="At least 8 characters"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                autoComplete="new-password"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResetOpen(false)} disabled={submitting}>
              Cancel
            </Button>
            <Button onClick={handleResetPassword} disabled={submitting}>
              {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Reset password
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SidebarMenu>
  )
}
