import { StrictMode } from 'react';
import reactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactQueryDevtools } from '@tanstack/react-query-devtools';
import { ThemeProvider } from 'next-themes';
import './index.css';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { LanguageGate } from './components/LanguageGate.tsx';
import { AppStatus } from './components/AppStatus.tsx';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5 * 60 * 1000, // 5 minutes
      gcTime: 10 * 60 * 1000, // 10 minutes
      retry: 1,
      refetchOnWindowFocus: false,
      refetchOnReconnect: true,
      throwOnError: false,
    },
    mutations: { retry: false },
  },
});

const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("Root container missing in index.html");
}

reactDOM.createRoot(rootElement).render(
  <StrictMode>
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <QueryClientProvider client={queryClient}>
        {/* Outside the language gate: it registers the service worker, which must not wait for a first-visit choice. */}
        <AppStatus />
        <ErrorBoundary>
          <LanguageGate>
            <App />
          </LanguageGate>
        </ErrorBoundary>
        {/* Dev only: the devtools panel exposes every cached API payload. */}
        {import.meta.env.DEV && <div className="hidden md:block"><ReactQueryDevtools initialIsOpen={false} /></div>}
      </QueryClientProvider>
    </ThemeProvider>
  </StrictMode>
);
