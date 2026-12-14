import React, { Suspense, useRef } from 'react';
import { useRouteFocus } from '@/hooks/useRouteFocus';
import { BrowserRouter as Router, Routes, Route, Navigate, NavLink, Outlet } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Toaster } from "@/components/ui/sonner"
import { InstallPrompt } from "@/components/InstallPrompt"
import { authAPI } from "@/api/services"
import { SidebarProvider, SidebarInset, SidebarTrigger, useSidebar } from "@/components/ui/sidebar"
import { AppSidebar } from "@/components/app-sidebar"
import { Separator } from "@/components/ui/separator"
import { BreadcrumbNav } from "@/components/BreadcrumbNav"
import { Briefcase, CalendarCheck, House, Loader2, Menu } from "lucide-react"
import { ThemeToggle } from "@/components/theme-toggle"
import { Button } from "@/components/ui/button"
import axios from 'axios';

import { RequisiteProvider } from '@/context/RequisiteContext';
import './App.css';

// Lazy load pages for better performance
const Login = React.lazy(() => import('@/pages/Login'));
const Dashboard = React.lazy(() => import('@/pages/Dashboard'));
const Jobs = React.lazy(() => import('@/pages/Jobs'));
const JobWorkspace = React.lazy(() => import('@/pages/JobWorkspace'));
const Workers = React.lazy(() => import('@/pages/Workers'));
const Mappings = React.lazy(() => import('@/pages/Mappings'));
const JobHistory = React.lazy(() => import('@/pages/JobHistory'));
const Checklists = React.lazy(() => import('@/pages/Checklist'));
const BOMHistory = React.lazy(() => import('@/pages/BOMHistory'));
const SiteRequisite = React.lazy(() => import('@/pages/SiteRequisite'));
const SiteRequisiteReview = React.lazy(() => import('@/pages/SiteRequisiteReview'));
const Attendance = React.lazy(() => import('@/pages/Attendance'));
const SundayRequests = React.lazy(() => import('@/pages/SundayRequests'));
const Roster = React.lazy(() => import('@/pages/Roster'));
const SiteGRN = React.lazy(() => import('@/pages/SiteGRN'));
const PurchaseOrders = React.lazy(() => import('@/pages/PurchaseOrders'));
const DocumentAutomation = React.lazy(() => import('@/pages/DocumentAutomation'));
const Profile = React.lazy(() => import('@/pages/Profile'));
const Dev = React.lazy(() => import('@/pages/Dev'));
const Team = React.lazy(() => import('@/pages/Team'));

// Loading Fallback
const PageLoader = () => (
  <div className="flex h-dvh w-full items-center justify-center">
    <Loader2 className="h-8 w-8 animate-spin text-primary" />
  </div>
);

// Protected Route wrapper
const ProtectedRoute = ({ children }: { children: React.ReactNode }) => {
  const { data: user, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ['auth', 'user'],
    queryFn: () => authAPI.getCurrentUser(),
    retry: false,
    staleTime: 1000 * 60 * 5,   // keep successful responses fresh for 5 min
    refetchOnMount: 'always',    // always re-verify on navigation to a protected page
  });

  if (isLoading) {
    return (
      <div className="flex h-dvh w-full items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  const status = axios.isAxiosError(error) ? error.response?.status : undefined;
  if (status === 401 || status === 403) {
    // A user we had already loaded lost the session; a first visit goes to plain sign-in.
    return <Navigate to={user ? '/login?session=ended' : '/login'} replace />;
  }

  if (error || !user) {
    return (
      <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 p-6" role="alert">
        <h1 className="text-xl font-semibold">Could not connect</h1>
        <p className="text-muted-foreground">Check your internet connection, then try again. Your work has not been submitted again.</p>
        <Button onClick={() => void refetch()} disabled={isFetching}>
          {isFetching ? 'Connecting…' : 'Try again'}
        </Button>
      </main>
    );
  }

  return <>{children}</>;
};

function MobileNavigation() {
  const { setOpenMobile, openMobile } = useSidebar();
  return (
    <nav aria-label="Main navigation" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 border-t bg-background pb-[env(safe-area-inset-bottom)] text-xs font-medium text-muted-foreground md:hidden">
      {[
        { to: '/dashboard', label: 'Home', icon: House },
        { to: '/dashboard/jobs', label: 'Jobs', icon: Briefcase },
        { to: '/dashboard/attendance', label: 'Attendance', icon: CalendarCheck },
      ].map(({ to, label, icon: Icon }) => (
        <NavLink key={to} to={to} end={to === '/dashboard'}
          className="flex min-h-16 flex-col items-center justify-center gap-1 border-t-2 border-transparent aria-[current=page]:border-primary aria-[current=page]:text-primary">
          <Icon className="size-5" />{label}
        </NavLink>
      ))}
      <button type="button" aria-expanded={openMobile} className="flex flex-col items-center justify-center gap-1" onClick={() => setOpenMobile(true)}>
        <Menu className="size-5" />More
      </button>
    </nav>
  );
}

const DashboardLayout = () => {
  const mainRef = useRef<HTMLElement>(null);
  useRouteFocus(mainRef);
  return (
    <ProtectedRoute>
      <SidebarProvider>
        <AppSidebar />
        <SidebarInset className="min-w-0">
          <header className="sticky top-0 z-10 flex min-h-14 shrink-0 items-center gap-2 border-b bg-background px-3 pt-[env(safe-area-inset-top)] sm:px-6">
            <SidebarTrigger className="-ml-1 size-9" />
            <Separator orientation="vertical" className="mr-2 hidden h-4 sm:block" />
            <div className="hidden min-w-0 flex-1 sm:block">
              <BreadcrumbNav />
            </div>
            <div className="ml-auto flex items-center">
              <ThemeToggle />
            </div>
          </header>
          <main ref={mainRef} tabIndex={-1} className="flex min-w-0 flex-1 flex-col gap-4 px-4 py-6 max-md:pb-[calc(5rem+env(safe-area-inset-bottom))] outline-none sm:px-6 lg:py-8">
            <Suspense fallback={<div className="flex items-center justify-center h-full min-h-[400px]"><Loader2 className="h-8 w-8 animate-spin text-muted-foreground" /></div>}>
              <Outlet />
            </Suspense>
          </main>
          <MobileNavigation />
        </SidebarInset>
      </SidebarProvider>
    </ProtectedRoute>
  );
};

function App() {
  return (
    <>
      <Router>
        <Suspense fallback={<PageLoader />}>
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route path="/" element={<Navigate to="/dashboard" replace />} />
            <Route path="/dashboard" element={<DashboardLayout />}>
              <Route index element={<Dashboard />} />
              <Route path="jobs" element={<Jobs />} />
              <Route path="jobs/:jobId" element={<JobWorkspace />} />
              <Route path="workers" element={<Workers />} />
              <Route path="mappings" element={<Mappings />} />
              <Route path="jobs/:jobId/history" element={<JobHistory />} />
              <Route path="checklists" element={<Checklists />} />
              <Route path="bom" element={<BOMHistory />} />
              <Route path="site-requisite" element={
                <RequisiteProvider>
                  <Outlet />
                </RequisiteProvider>
              }>
                <Route index element={<SiteRequisite />} />
                <Route path="review" element={<SiteRequisiteReview />} />
              </Route>
              <Route path="attendance" element={<Attendance />} />
              <Route path="sunday-requests" element={<SundayRequests />} />
              <Route path="roster" element={<Roster />} />
              <Route path="site-grn" element={<SiteGRN />} />
              <Route path="purchase-orders" element={<PurchaseOrders />} />
              <Route path="document-automation" element={<DocumentAutomation />} />
              <Route path="profile" element={<Profile />} />
              <Route path="dev" element={<Dev />} />
              <Route path="team" element={<Team />} />
              <Route path="admin" element={<Navigate to="/dashboard/workers" replace />} />
            </Route>

            {/* Catch all route */}
            <Route path="*" element={<Navigate to="/dashboard" replace />} />
          </Routes>
        </Suspense>
      </Router>

      <InstallPrompt />
      <Toaster
        position="top-right"
        toastOptions={{
          duration: 3000,
          className: 'toast group',
        }}
      />
    </>
  );
}

export default App;
