import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';


// After a deploy, an open tab asks for page files that no longer exist. One automatic
// reload fetches the new ones; the timestamp stops a reload loop if the file is truly gone.
const CHUNK_ERROR = /dynamically imported module|Importing a module script failed|Loading chunk/i;
const RELOADED_AT = 'chunk-reload-at';
const reloadOnceForChunkError = (error: Error) => {
  const last = Number(sessionStorage.getItem(RELOADED_AT) || 0);
  if (!CHUNK_ERROR.test(String(error?.message)) || Date.now() - last < 30_000) return false;
  sessionStorage.setItem(RELOADED_AT, String(Date.now()));
  window.location.reload();
  return true;
};

type Props = { children: ReactNode };
type State = { hasError: boolean };

/**
 * Last line of defence. Without this a render throw — or a lazy chunk that 404s
 * after a redeploy — unmounts the tree to a blank white page. The error itself
 * is only logged in dev; in production it would just hand a user internals.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    if (reloadOnceForChunkError(error)) return;
    if (import.meta.env.DEV) {
      console.error('Unhandled render error', error, info.componentStack);
    }
  }

  render() {
    if (!this.state.hasError) return this.props.children;

    return (
      <div className="flex min-h-svh flex-col items-center justify-center gap-4 p-6 text-center">
        <h1 className="text-lg font-semibold">Something went wrong</h1>
        <p className="max-w-sm text-sm text-muted-foreground">
          The page failed to load. Reloading usually fixes it — if it doesn't, contact support.
        </p>
        <Button onClick={() => globalThis.location.reload()}>Reload page</Button>
      </div>
    );
  }
}
