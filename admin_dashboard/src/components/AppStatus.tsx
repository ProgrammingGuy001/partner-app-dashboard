import { useSyncExternalStore } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { Button } from '@/components/ui/button';

const subscribe = (cb: () => void) => {
  window.addEventListener('online', cb);
  window.addEventListener('offline', cb);
  return () => {
    window.removeEventListener('online', cb);
    window.removeEventListener('offline', cb);
  };
};

/**
 * App-level strip: "offline" and "new version". The update never applies on its own,
 * so a supervisor halfway through a form is not reloaded out of it.
 */
export function AppStatus() {
  const online = useSyncExternalStore(subscribe, () => navigator.onLine);
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW();

  if (online && !needRefresh) return null;
  return (
    <div
      role="status"
      className="fixed inset-x-0 top-0 z-50 flex items-center justify-center gap-3 bg-muted px-4 py-2 pt-[max(env(safe-area-inset-top),0.5rem)] text-sm text-muted-foreground"
    >
      {!online ? (
        <span>You are offline. Changes will not save until you are back online.</span>
      ) : (
        <>
          <span>Update available</span>
          <Button size="sm" onClick={() => updateServiceWorker(true)}>
            Refresh
          </Button>
        </>
      )}
    </div>
  );
}
