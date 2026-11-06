import type React from 'react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

export type Status = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

const STATUS_STYLE: Record<Status, string> = {
  success: 'border-success/30 bg-success/10 text-success',
  warning: 'border-warning/30 bg-warning/10 text-warning',
  danger: 'border-destructive/30 bg-destructive/10 text-destructive',
  info: 'border-info/30 bg-info/10 text-info',
  neutral: 'border-border bg-muted text-muted-foreground',
};

interface StatusBadgeProps extends React.ComponentProps<typeof Badge> {
  status: Status;
}

// The dot is decorative; the text label carries the meaning so colour is never the only cue.
export function StatusBadge({ status, className, children, ...props }: StatusBadgeProps) {
  return (
    <Badge variant="outline" className={cn('gap-1.5 rounded-full', STATUS_STYLE[status], className)} {...props}>
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
      {children}
    </Badge>
  );
}
