import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { authAPI } from '@/api/services';
import { LoginForm } from '@/components/login-form';
import { ThemeToggle } from '@/components/theme-toggle';
import { toast } from 'sonner';
import { getApiErrorMessage } from '@/lib/apiError';

const Login: React.FC = () => {
  const [error, setError] = useState('');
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
      toast.error(message);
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

          <LoginForm
            onSubmit={handleLogin}
            loading={loading}
            error={error}
          />
        </div>
      </div>
    </div>
  );
};

export default Login;
