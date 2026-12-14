import React, { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { authAPI } from '@/api/services';
import { API_BASE_URL } from '@/api/axios';
import { Button } from '@/components/ui/button';
import { AlertCircle, ChevronDown } from 'lucide-react';
import { LoginForm } from '@/components/login-form';
import { ThemeToggle } from '@/components/theme-toggle';
import { getApiErrorMessage } from '@/lib/apiError';

// Why a Google sign-in came back to this page (?sso= from the API's callback).
const SSO_MESSAGES: Record<string, string> = {
  cancelled: 'Google sign-in was cancelled.',
  no_access: 'Your Google account has no access to this dashboard yet. Ask a manager to give you access.',
  not_workspace: 'Use your company Google account (@ayena.in or @modula.in), not a personal one.',
  inactive: 'Your account here is switched off. Ask a manager to turn it back on.',
  conflict: 'This email is linked to a different Google account. Ask a manager for help.',
  unavailable: 'Google sign-in is not available right now. Try again shortly, or use your password.',
  failed: 'Google sign-in did not finish. Try again.',
};

const Login: React.FC = () => {
  const [searchParams] = useSearchParams();
  const sso = searchParams.get('sso');
  const sessionEnded = searchParams.get('session') === 'ended';
  const ssoError = sso ? SSO_MESSAGES[sso] ?? SSO_MESSAGES.failed : '';
  const [error, setError] = useState('');
  const { data: hub } = useQuery({ queryKey: ['hub-enabled'], queryFn: authAPI.hubEnabled, retry: false, staleTime: Infinity });
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const handleLogin = async (data: { email: string; password: string }) => {
    setError('');
    setLoading(true);

    try {
      await authAPI.login(data);
      // A different person may sign in after expiry on this shared device.
      await queryClient.cancelQueries();
      queryClient.clear();
      navigate('/dashboard');
    } catch (err: unknown) {
      // Every credential failure reads the same, whatever the backend says — a
      // distinct "no such user" reply is free account enumeration.
      const status = (err as { response?: { status?: number } })?.response?.status;
      const message = status === 401
        ? 'The email or password is not right. Check both and try again.'
        : getApiErrorMessage(err, 'Could not sign you in. Check your internet connection and try again.');
      setError(message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative min-h-svh bg-background">
      <div className="absolute right-4 top-4 z-10 rounded-full border bg-card p-1 sm:right-6 sm:top-6">
        <ThemeToggle />
      </div>

      <div className="relative mx-auto flex min-h-svh max-w-6xl items-center justify-center px-4 py-10 sm:px-6 lg:px-8">
        <div className="w-full max-w-lg space-y-8">
          <div className="space-y-5 text-center">
            {/* The lockup has dark lettering, so it sits on a light plate in both themes. */}
            <a
              href="https://www.modula.in/"
              className="mx-auto inline-flex items-center rounded-xl border bg-card px-6 py-4"
            >
              <img src="/logo-light.svg" alt="Modula, a JSW Enterprise" className="h-auto w-48 dark:hidden" />
              <img src="/logo-dark.svg" alt="Modula, a JSW Enterprise" className="hidden h-auto w-48 dark:block" />
            </a>
          </div>

          {/* Google first; password login stays for anyone without it. */}
          {hub?.enabled && (
            <div className="space-y-3">
              <Button asChild className="h-12 w-full rounded-xl text-sm font-semibold shadow-lg shadow-primary/15">
                <a href={`${API_BASE_URL}/auth/hub/start`}>Continue with Google</a>
              </Button>
              <p className="text-center text-sm text-muted-foreground">
                Supervisors: sign in with your <span className="font-medium text-foreground">@ayena.in</span> or <span className="font-medium text-foreground">@modula.in</span> Google account.
              </p>
              {ssoError && (
                <div role="alert" className="flex items-start gap-3 rounded-2xl border border-destructive/20 bg-destructive/8 px-4 py-3 text-sm text-destructive">
                  <AlertCircle className="mt-0.5 size-4 shrink-0" />
                  <p>{ssoError}</p>
                </div>
              )}
            </div>
          )}

          {sessionEnded && (
            <div role="status" className="flex items-start gap-3 rounded-2xl border bg-card px-4 py-3 text-sm text-foreground">
              <AlertCircle className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <p>Your session ended. Sign in again.</p>
            </div>
          )}

          {/* Closed while Google is offered; open when it is the only way in. */}
          <details open={!hub?.enabled || undefined} className="group rounded-xl border bg-card">
            <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between px-5 text-sm font-medium text-foreground">
              Sign in with email and password
              <ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180" />
            </summary>
            <div className="px-1 pb-1">
              <LoginForm onSubmit={handleLogin} loading={loading} error={error} />
            </div>
          </details>
        </div>
      </div>
    </div>
  );
};

export default Login;
