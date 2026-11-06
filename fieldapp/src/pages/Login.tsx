import { useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { toast } from 'sonner'
import { authAPI } from '@/api/auth'
import { ME_KEY } from '@/hooks/useMe'
import { getApiErrorMessage } from '@/lib/apiError'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ThemeToggle } from '@/components/theme-toggle'

const emailSchema = z.object({ email: z.string().email('Enter a valid email'), password: z.string().min(1, 'Password is required') })
const phoneSchema = z.object({ phone_number: z.string().regex(/^(\+?91)?[6-9]\d{9}$/, 'Enter a 10-digit mobile number') })
const otpSchema = z.object({ otp: z.string().regex(/^\d{4,8}$/, 'Enter the OTP') })

export default function Login() {
  const navigate = useNavigate()
  const location = useLocation()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [phone, setPhone] = useState<string | null>(null)
  const dest = (location.state as { from?: string } | null)?.from ?? '/'

  const done = async () => { qc.clear(); await qc.invalidateQueries({ queryKey: ME_KEY }); navigate(dest, { replace: true }) }
  const run = async (fn: () => Promise<unknown>, fallback: string) => {
    setBusy(true)
    try { await fn() } catch (e) { toast.error(getApiErrorMessage(e, fallback)) } finally { setBusy(false) }
  }

  const emailForm = useForm<z.infer<typeof emailSchema>>({ resolver: zodResolver(emailSchema), defaultValues: { email: '', password: '' } })
  const phoneForm = useForm<z.infer<typeof phoneSchema>>({ resolver: zodResolver(phoneSchema), defaultValues: { phone_number: '' } })
  const otpForm = useForm<z.infer<typeof otpSchema>>({ resolver: zodResolver(otpSchema), defaultValues: { otp: '' } })

  return (
    <div className="relative min-h-svh bg-background">
      <div className="absolute right-4 top-4"><ThemeToggle /></div>
      <div className="mx-auto flex min-h-svh max-w-md flex-col justify-center gap-6 px-4 py-10">
        <div className="mx-auto rounded-xl border bg-card px-6 py-4 dark:bg-foreground">
          <img src="/logo.png" alt="Modula, a JSW Enterprise" className="h-auto w-48" />
        </div>
        <Card>
          <CardHeader>
            <CardTitle className="text-2xl">Sign in</CardTitle>
            <CardDescription>Supervisors use email. Installation partners use their mobile number.</CardDescription>
          </CardHeader>
          <CardContent>
            <Tabs defaultValue="email">
              <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger value="email">Email</TabsTrigger>
                <TabsTrigger value="phone">Mobile</TabsTrigger>
              </TabsList>

              <TabsContent value="email">
                <form className="mt-4 space-y-4" noValidate onSubmit={emailForm.handleSubmit((v) => run(async () => { await authAPI.login(v); await done() }, 'Invalid email or password'))}>
                  <div className="space-y-1.5">
                    <Label htmlFor="email">Work email</Label>
                    <Input id="email" type="email" autoComplete="email" {...emailForm.register('email')} aria-invalid={!!emailForm.formState.errors.email} />
                    <p className="text-xs text-destructive">{emailForm.formState.errors.email?.message}</p>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="password">Password</Label>
                    <Input id="password" type="password" autoComplete="current-password" {...emailForm.register('password')} aria-invalid={!!emailForm.formState.errors.password} />
                    <p className="text-xs text-destructive">{emailForm.formState.errors.password?.message}</p>
                  </div>
                  <Button type="submit" className="h-11 w-full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</Button>
                </form>
              </TabsContent>

              <TabsContent value="phone">
                {phone === null ? (
                  <form className="mt-4 space-y-4" noValidate onSubmit={phoneForm.handleSubmit((v) => run(async () => { await authAPI.sendOtp(v.phone_number); setPhone(v.phone_number); toast.success('OTP sent if the number is registered') }, 'Could not send OTP'))}>
                    <div className="space-y-1.5">
                      <Label htmlFor="phone">Mobile number</Label>
                      <Input id="phone" type="tel" inputMode="numeric" autoComplete="tel" placeholder="10-digit number" {...phoneForm.register('phone_number')} aria-invalid={!!phoneForm.formState.errors.phone_number} />
                      <p className="text-xs text-destructive">{phoneForm.formState.errors.phone_number?.message}</p>
                    </div>
                    <Button type="submit" className="h-11 w-full" disabled={busy}>{busy ? 'Sending…' : 'Send OTP'}</Button>
                  </form>
                ) : (
                  <form className="mt-4 space-y-4" noValidate onSubmit={otpForm.handleSubmit((v) => run(async () => { await authAPI.verifyOtp({ phone_number: phone, otp: v.otp }); await done() }, 'Invalid or expired OTP'))}>
                    <div className="space-y-1.5">
                      <Label htmlFor="otp">OTP sent to {phone}</Label>
                      <Input id="otp" inputMode="numeric" autoComplete="one-time-code" {...otpForm.register('otp')} aria-invalid={!!otpForm.formState.errors.otp} />
                      <p className="text-xs text-destructive">{otpForm.formState.errors.otp?.message}</p>
                    </div>
                    <Button type="submit" className="h-11 w-full" disabled={busy}>{busy ? 'Verifying…' : 'Verify'}</Button>
                    <Button type="button" variant="ghost" className="w-full" onClick={() => setPhone(null)}>Use a different number</Button>
                  </form>
                )}
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
