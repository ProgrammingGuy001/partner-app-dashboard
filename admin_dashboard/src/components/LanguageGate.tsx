import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { applyLanguage, chosenLang } from '@/lib/i18n';

// Asked once per app session; a reload in the same tab keeps the choice.
export function LanguageGate({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(() => chosenLang() !== null);
  const [busy, setBusy] = useState(false);

  if (ready) return <>{children}</>;

  const pick = (lang: 'en' | 'hi') => {
    setBusy(true);
    // If the Hindi file fails to load, the app still opens in English.
    applyLanguage(lang).catch(() => undefined).finally(() => setReady(true));
  };

  return (
    <main className="grid min-h-svh place-items-center bg-background p-4" translate="no">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>Choose your language · अपनी भाषा चुनें</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3">
          <Button size="lg" disabled={busy} onClick={() => pick('en')}>English</Button>
          <Button size="lg" variant="outline" disabled={busy} onClick={() => pick('hi')}>हिंदी</Button>
        </CardContent>
      </Card>
    </main>
  );
}
