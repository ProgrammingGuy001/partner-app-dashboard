import { Suspense, useState } from 'react'
import { Link, Navigate, Outlet, useLocation, useNavigate, useOutletContext } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import axios from 'axios'
import { Loader2, LogOut, MoreHorizontal } from 'lucide-react'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { authAPI } from '@/api/auth'
import { useMe } from '@/hooks/useMe'
import { Button } from '@/components/ui/button'
import { ThemeToggle } from '@/components/theme-toggle'
import { ErrorState } from '@/components/QueryState'
import { NAV } from '@/components/nav'
import type { Me } from '@/api/types'
import { cn } from '@/lib/utils'

/** Index route: IPs land on Attendance, staff on Jobs. */
export function Home() {
  const me = useOutletContext<Me>()
  return <Navigate to={me.kind === 'ip' ? '/attendance' : '/jobs'} replace />
}

/** Staff-only routes send IPs to Attendance; `me` is forwarded to the pages below. */
export function StaffOnly() {
  const me = useOutletContext<Me>()
  return me.kind === 'ip' ? <Navigate to="/attendance" replace /> : <Outlet context={me} />
}

function Brand() {
  return (
    <Link to="/" className="inline-flex items-center rounded-lg border bg-card px-2.5 py-1.5 dark:bg-foreground">
      <img src="/logo.png" alt="Modula, a JSW Enterprise" className="h-7 w-auto sm:h-8" />
    </Link>
  )
}

export function AppShell() {
  const { data: me, isLoading, error, refetch, isFetching } = useMe()
  const location = useLocation()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [moreOpen, setMoreOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)

  if (isLoading) return <div className="flex h-svh items-center justify-center"><Loader2 className="size-8 animate-spin text-primary" /></div>
  const status = axios.isAxiosError(error) ? error.response?.status : undefined
  if (status === 401 || status === 403) return <Navigate to="/login" replace state={{ from: location.pathname }} />
  if (error || !me) return <main className="mx-auto max-w-md p-6"><ErrorState message="Could not reach the server." onRetry={() => void refetch()} retrying={isFetching} /></main>

  const items = NAV[me.kind]
  const active = (url: string) => location.pathname.startsWith(url)
  const primary = items.length <= 5 ? items : items.slice(0, 4)
  const overflow = items.length <= 5 ? [] : items.slice(4)
  const logout = async () => {
    setSigningOut(true)
    await authAPI.logout().catch(() => undefined)
    navigate('/login', { replace: true })
    qc.removeQueries()
  }

  return (
    <div className="flex min-h-svh bg-background text-foreground">
      <aside className="hidden w-60 shrink-0 flex-col border-r bg-sidebar p-4 md:flex">
        <Brand />
        <nav className="mt-6 flex flex-col gap-1" aria-label="Main">
          {items.map((i) => (
            <Link key={i.url} to={i.url} aria-current={active(i.url) ? 'page' : undefined}
              className={cn('flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-sm hover:bg-sidebar-accent/50', active(i.url) && 'bg-sidebar-accent text-sidebar-accent-foreground font-medium')}>
              <i.icon className="size-4 text-muted-foreground" /> {i.title}
            </Link>
          ))}
        </nav>
        <div className="mt-auto space-y-2 text-xs text-muted-foreground">
          <p className="truncate font-medium text-foreground">{me.name}</p>
          <p className="capitalize">{me.kind}</p>
          <Button variant="ghost" size="sm" className="w-full justify-start" onClick={logout} disabled={signingOut}><LogOut className="size-4" /> Sign out</Button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex h-14 items-center gap-2 border-b bg-background px-4">
          <span className="md:hidden"><Brand /></span>
          <div className="ml-auto flex items-center gap-1">
            <ThemeToggle />
            <Button variant="ghost" size="icon" aria-label="Sign out" className="md:hidden" onClick={logout} disabled={signingOut}><LogOut className="size-4" /></Button>
          </div>
        </header>
        <main className="flex-1 px-4 pb-24 pt-4 md:pb-8 md:px-6">
          <Suspense fallback={<Loader2 className="mx-auto mt-10 size-6 animate-spin text-muted-foreground" />}>
            <Outlet context={me} />
          </Suspense>
        </main>
        <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-10 grid border-t bg-background pb-[env(safe-area-inset-bottom)] md:hidden" style={{ gridTemplateColumns: `repeat(${Math.min(items.length, 5)}, 1fr)` }}>
          {primary.map((i) => (
            <Link key={i.url} to={i.url} aria-current={active(i.url) ? 'page' : undefined}
              className={cn('flex flex-col items-center gap-0.5 py-2 text-xs text-muted-foreground', active(i.url) && 'text-primary font-medium')}>
              <i.icon className="size-5" /> {i.title}
            </Link>
          ))}
          {overflow.length > 0 && (
            <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
              <SheetTrigger asChild>
                <button type="button" aria-label="More"
                  className={cn('flex flex-col items-center gap-0.5 py-2 text-xs text-muted-foreground', overflow.some((i) => active(i.url)) && 'text-primary font-medium')}>
                  <MoreHorizontal className="size-5" /> More
                </button>
              </SheetTrigger>
              <SheetContent side="bottom">
                <SheetHeader>
                  <SheetTitle>More</SheetTitle>
                  <SheetDescription className="sr-only">Other sections</SheetDescription>
                </SheetHeader>
                <div className="flex flex-col gap-1 px-4 pb-6">
                  {overflow.map((i) => (
                    <Link key={i.url} to={i.url} onClick={() => setMoreOpen(false)} aria-current={active(i.url) ? 'page' : undefined}
                      className={cn('flex h-11 items-center gap-2.5 rounded-lg px-2.5 text-sm hover:bg-accent', active(i.url) && 'bg-accent font-medium')}>
                      <i.icon className="size-4 text-muted-foreground" /> {i.title}
                    </Link>
                  ))}
                </div>
              </SheetContent>
            </Sheet>
          )}
        </nav>
      </div>
    </div>
  )
}
