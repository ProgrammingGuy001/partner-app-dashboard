import { lazy, Suspense } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { Toaster } from '@/components/ui/sonner'
import { AppShell, Home, StaffOnly } from '@/components/AppShell'

const Login = lazy(() => import('@/pages/Login'))
const Jobs = lazy(() => import('@/pages/Jobs'))
const JobCreate = lazy(() => import('@/pages/JobCreate'))
const JobDetail = lazy(() => import('@/pages/JobDetail'))

const Soon = ({ name }: { name: string }) => <p className="text-sm text-muted-foreground">{name} arrives in the next phase.</p>

export default function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={null}>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route element={<AppShell />}>
            <Route index element={<Home />} />
            <Route element={<StaffOnly />}>
              <Route path="jobs" element={<Jobs />} />
              <Route path="jobs/new" element={<JobCreate />} />
              <Route path="jobs/:jobId" element={<JobDetail />} />
              <Route path="documents" element={<Soon name="Documents" />} />
              <Route path="roster" element={<Soon name="Roster" />} />
              <Route path="ips" element={<Soon name="IPs" />} />
            </Route>
            <Route path="attendance" element={<Soon name="Attendance" />} />
            <Route path="requisite" element={<Soon name="Requisite" />} />
            <Route path="grn" element={<Soon name="GRN" />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
      <Toaster richColors position="top-center" />
    </BrowserRouter>
  )
}
