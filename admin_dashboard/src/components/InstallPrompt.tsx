import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';

// Not in TypeScript's DOM lib yet (Chromium only).
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const KEY = 'install-prompt'; // "dismissed" or "installed"

const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches ||
  (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
// iPadOS reports itself as a Mac; touch points give it away.
const isIOS = () =>
  /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

// Count app opens once per page load: the prompt waits for a second visit, not the first.
let visits = 0;
try {
  visits = Number(localStorage.getItem(`${KEY}-visits`) || 0) + 1;
  localStorage.setItem(`${KEY}-visits`, String(visits));
} catch {
  // Private mode: no counter, no prompt.
}

/**
 * Chromium: our own Install button (the browser's mini-infobar is suppressed).
 * iOS has no install prompt, so Safari gets a one-time "Share → Add to Home Screen" hint.
 */
export function InstallPrompt() {
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [hidden, setHidden] = useState(() => isStandalone() || visits < 2 || Boolean(localStorage.getItem(KEY)));

  useEffect(() => {
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setInstallEvent(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      localStorage.setItem(KEY, 'installed');
      setHidden(true);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const ios = isIOS();
  if (hidden || (!installEvent && !ios)) return null;

  const dismiss = () => {
    localStorage.setItem(KEY, 'dismissed');
    setHidden(true);
  };
  const install = async () => {
    if (!installEvent) return;
    await installEvent.prompt();
    const { outcome } = await installEvent.userChoice;
    localStorage.setItem(KEY, outcome === 'accepted' ? 'installed' : 'dismissed');
    setHidden(true);
  };

  return (
    <div role="dialog" aria-label="Install the app" className="fixed inset-x-4 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-40 sm:inset-x-auto sm:right-6 md:bottom-6 sm:w-96">
      <Card>
        <CardContent className="space-y-3">
          <p className="text-base font-semibold">{ios ? 'Add Modula Admin to your home screen' : 'Install Modula Admin'}</p>
          <p className="text-sm text-muted-foreground">
            {ios
              ? 'Tap the Share button, then Add to Home Screen. It then opens full screen, like any other app.'
              : 'It then opens in its own window, from your home screen or dock, like any other app.'}
          </p>
          <div className="flex justify-end gap-3">
            {ios ? (
              <Button onClick={dismiss}>Got it</Button>
            ) : (
              <>
                <Button variant="outline" onClick={dismiss}>Not now</Button>
                <Button onClick={install}>Install</Button>
              </>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
