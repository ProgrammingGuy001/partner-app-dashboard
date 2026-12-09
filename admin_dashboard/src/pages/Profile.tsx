import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { authAPI, type User } from '@/api/services';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { PageHeader } from '@/components/PageHeader';
import { Loader2, UserCircle2 } from 'lucide-react';

const Profile: React.FC = () => {
  const { data: currentUser, isLoading, isError, refetch } = useQuery({
    queryKey: ['auth', 'user'],
    queryFn: () => authAPI.getCurrentUser(),
  });

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-5 sm:gap-6">
      <PageHeader
        title="Profile"
        description="Installers see your name and phone number on their jobs, so they can call you."
      />

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-xl">
            <UserCircle2 className="h-5 w-5" /> Account
          </CardTitle>
          <CardDescription>Change the name and phone number installers see</CardDescription>
        </CardHeader>
        <CardContent>
          {isError && !currentUser ? (
            <div role="alert" className="space-y-3 text-sm">
              <p>Your details could not be loaded. Check your internet connection, then try again.</p>
              <Button variant="outline" onClick={() => refetch()}>Try again</Button>
            </div>
          ) : isLoading || !currentUser ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading your details…
            </div>
          ) : (
            <ProfileForm key={currentUser.id} currentUser={currentUser} />
          )}
        </CardContent>
      </Card>
    </div>
  );
};

const ProfileForm: React.FC<{ currentUser: User }> = ({ currentUser }) => {
  const queryClient = useQueryClient();
  const [name, setName] = useState(currentUser.name || '');
  const [phone, setPhone] = useState(currentUser.phone_number || '');

  const updateMutation = useMutation({
    // An empty phone is sent as '' so the backend clears it.
    mutationFn: () => authAPI.updateProfile({ name: name.trim(), phone_number: phone.trim() }),
    onSuccess: (updated) => {
      queryClient.setQueryData(['auth', 'user'], updated);
      toast.success('Details saved');
    },
    onError: () => toast.error('Your details were not saved. Check your internet connection and try again.'),
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      toast.error('Enter your name before saving');
      return;
    }
    if (phone.trim() && !/^\+?\d{10,15}$/.test(phone.trim().replace(/[\s-]/g, ''))) {
      toast.error('Enter a 10-digit mobile number, or leave it empty');
      return;
    }
    updateMutation.mutate();
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <div className="space-y-2">
        <Label>Email</Label>
        <Input value={currentUser.email || ''} disabled className="bg-muted opacity-70" />
      </div>

      <div className="space-y-2">
        <Label>Role</Label>
        <div>
          <Badge variant={currentUser.is_superadmin ? 'default' : 'secondary'}>
            {currentUser.is_dev ? 'Dev' : currentUser.is_city_ops ? 'City Ops' : currentUser.is_superadmin ? 'Superadmin' : 'Supervisor'}
          </Badge>
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="name">Name</Label>
        <Input
          id="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Your full name"
          maxLength={255}
          required
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="phone">Mobile number</Label>
        <Input
          id="phone"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="10-digit mobile number"
          maxLength={20}
        />
        <p className="text-sm text-muted-foreground">Installers on your jobs get a button to call this number.</p>
      </div>

      <Button type="submit" disabled={updateMutation.isPending}>
        {updateMutation.isPending ? (
          <>
            <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Saving…
          </>
        ) : (
          'Save changes'
        )}
      </Button>
    </form>
  );
};

export default Profile;
