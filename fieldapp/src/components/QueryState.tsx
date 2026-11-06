import { AlertCircle, Inbox } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

export function LoadingList({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-3" aria-busy="true" role="status">
      <span className="sr-only">Loading</span>
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-20 w-full rounded-lg" />
      ))}
    </div>
  )
}

export function EmptyState({ title, hint, action }: { title: string; hint?: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-6 py-12 text-center">
      <Inbox className="size-8 text-muted-foreground" aria-hidden="true" />
      <p className="text-sm font-medium">{title}</p>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {action}
    </div>
  )
}

export function ErrorState({ message, onRetry, retrying }: { message: string; onRetry?: () => void; retrying?: boolean }) {
  return (
    <Alert variant="destructive" role="alert">
      <AlertCircle className="size-4" />
      <AlertTitle>Something went wrong</AlertTitle>
      <AlertDescription className="flex flex-wrap items-center gap-3">
        <span>{message}</span>
        {onRetry && (
          <Button size="sm" variant="outline" onClick={onRetry} disabled={retrying}>
            {retrying ? 'Retrying…' : 'Retry'}
          </Button>
        )}
      </AlertDescription>
    </Alert>
  )
}

/** Shown above data that is still usable while one dependent request failed. */
export function PartialBanner({ what, onRetry }: { what: string; onRetry?: () => void }) {
  return (
    <Alert className="border-warning/30 bg-warning/10 text-warning">
      <AlertCircle className="size-4" />
      <AlertDescription className="flex flex-wrap items-center gap-3 text-warning">
        <span>{what} could not be loaded. Showing what we have.</span>
        {onRetry && <Button size="sm" variant="ghost" onClick={onRetry}>Retry</Button>}
      </AlertDescription>
    </Alert>
  )
}
