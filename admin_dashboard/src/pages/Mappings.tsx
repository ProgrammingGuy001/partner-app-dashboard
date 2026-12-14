import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ChevronDown, Users } from "lucide-react";
import { toast } from "sonner";

import { adminAPI, authAPI, checklistAPI, devAPI, jobAPI, jobRateAPI } from "@/api/services";
import CityOpsMapping from "@/components/CityOpsMapping";
import { PageHeader } from "@/components/PageHeader";
import { Link } from "react-router-dom";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useChecklists } from "@/hooks/useChecklists";
import { IP_USERS_QUERY_KEY } from "@/hooks/useIPUsers";
import { getApiErrorMessage } from "@/lib/apiError";
import { normalizeJobType } from "@/lib/jobDocuments";

const DEFAULT_JOB_TYPES = [
  ["site_validation", "Site validation"],
  ["measurement", "Site measurement"],
  ["site_readiness", "Site readiness"],
  ["grn", "Materials received"],
  ["installation", "Installation"],
] as const;

export default function Mappings() {
  const queryClient = useQueryClient();
  const [supervisorId, setSupervisorId] = useState("");
  const [ipDraft, setIpDraft] = useState<{ supervisorId: string; ipIds: number[] } | null>(null);
  const [checklistDrafts, setChecklistDrafts] = useState<Record<string, number[]>>({});
  // Unsaved installer ticks are not lost silently when another supervisor is picked.
  const [switchTo, setSwitchTo] = useState<string | null>(null);
  // Asked before a checklist choice is saved: how many jobs it will change.
  const [confirmSave, setConfirmSave] = useState<{ key: string; label: string; ids: number[]; count: number | null; failed: boolean } | null>(null);

  const { data: user } = useQuery({
    queryKey: ["auth", "user"],
    queryFn: authAPI.getCurrentUser,
    staleTime: 5 * 60 * 1000,
  });
  const { data: admins = [], isError: adminsError, refetch: refetchAdmins } = useQuery({
    queryKey: ["admin-users"],
    queryFn: adminAPI.getAdminUsers,
    enabled: Boolean(user?.is_superadmin || user?.is_dev || user?.is_city_ops),
    staleTime: 5 * 60 * 1000,
  });
  const { data: accounts = [], isLoading: accountsLoading, isError: accountsError, refetch: refetchAccounts } = useQuery({
    queryKey: ["dev", "users"],
    queryFn: devAPI.listUsers,
    enabled: Boolean(user?.is_dev),
  });
  const { data: ips = [], isLoading: ipsLoading, isError: ipsError, refetch: refetchIps } = useQuery({
    queryKey: IP_USERS_QUERY_KEY,
    queryFn: adminAPI.getIPUsers,
    enabled: Boolean(user),
    staleTime: 5 * 60 * 1000,
  });
  const { data: jobRates = [] } = useQuery({
    queryKey: ["job-rates"],
    queryFn: jobRateAPI.getAll,
    staleTime: 5 * 60 * 1000,
  });
  const { data: jobTypeMappings = [], isError: mappingsError, refetch: refetchMappings } = useQuery({
    queryKey: ["job-type-checklist-mappings"],
    queryFn: checklistAPI.getJobTypeMappings,
    enabled: Boolean(user),
  });
  const { data: checklists = [], isError: checklistsError, refetch: refetchChecklists } = useChecklists();
  const failed = [
    adminsError && { what: "the supervisor list", retry: refetchAdmins },
    ipsError && { what: "the installer list", retry: refetchIps },
    mappingsError && { what: "the saved checklist choices", retry: refetchMappings },
    checklistsError && { what: "the checklists", retry: refetchChecklists },
  ].filter(Boolean) as { what: string; retry: () => unknown }[];

  const isManager = Boolean(user?.is_superadmin || user?.is_dev || user?.is_city_ops);
  const supervisors = useMemo(
    () => admins.filter((admin) => !admin.is_superadmin && !admin.is_city_ops && !admin.is_dev),
    [admins],
  );
  const verifiedIps = useMemo(() => ips.filter((ip) => ip.is_id_verified), [ips]);
  const activeSupervisorId = supervisorId || String(supervisors[0]?.id || "");
  const mappedIpIds = verifiedIps
    .filter((ip) => !isManager || ip.assigned_admin_ids?.includes(Number(activeSupervisorId)))
    .map((ip) => ip.id);
  const selectedIpIds = ipDraft?.supervisorId === activeSupervisorId ? ipDraft.ipIds : mappedIpIds;
  const jobTypes = useMemo(() => {
    const labels = new Map<string, string>(DEFAULT_JOB_TYPES);
    jobRates.forEach((rate) => {
      const key = normalizeJobType(rate.job_type_name);
      if (key && !labels.has(key)) labels.set(key, rate.job_type_name.trim());
    });
    return [...labels].map(([key, label]) => ({ key, label }));
  }, [jobRates]);
  const savedChecklistIds = useMemo(
    () => Object.fromEntries(jobTypeMappings.map((mapping) => [mapping.job_type, mapping.checklist_ids])),
    [jobTypeMappings],
  );

  const selectedSupervisor = supervisors.find((admin) => String(admin.id) === activeSupervisorId);
  const supervisorLabel = selectedSupervisor?.name || selectedSupervisor?.email || "The supervisor";
  const saveIpMapping = useMutation({
    mutationFn: () => adminAPI.assignIPsToAdmin(Number(activeSupervisorId), selectedIpIds),
    onSuccess: async () => {
      setIpDraft(null);
      await queryClient.invalidateQueries({ queryKey: IP_USERS_QUERY_KEY });
      toast.success(`Saved. ${supervisorLabel} can now give jobs to ${selectedIpIds.length} installer${selectedIpIds.length === 1 ? "" : "s"}.`);
    },
    onError: (error) => toast.error(getApiErrorMessage(error, "Could not save. Check your connection and try again.")),
  });
  const saveChecklistMapping = useMutation({
    mutationFn: ({ jobType, checklistIds }: { jobType: string; checklistIds: number[] }) =>
      checklistAPI.updateJobTypeMapping(jobType, checklistIds),
    onSuccess: async (mapping, variables) => {
      setChecklistDrafts((current) => {
        const next = { ...current };
        delete next[variables.jobType];
        return next;
      });
      await queryClient.invalidateQueries({ queryKey: ["job-type-checklist-mappings"] });
      await queryClient.invalidateQueries({ queryKey: ["jobs"] });
      toast.success(`Saved. ${mapping.updated_jobs} job${mapping.updated_jobs === 1 ? "" : "s"} that had not started now use these checklists, and new jobs of this type will too.`);
    },
    onError: (error) => toast.error(getApiErrorMessage(error, "Could not save. Check your connection and try again.")),
  });

  const checklistIds = (jobType: string) =>
    checklistDrafts[jobType] ?? savedChecklistIds[jobType] ?? [];
  const toggleChecklist = (jobType: string, checklistId: number) => {
    const current = checklistIds(jobType);
    setChecklistDrafts((drafts) => ({
      ...drafts,
      [jobType]: current.includes(checklistId)
        ? current.filter((id) => id !== checklistId)
        : [...current, checklistId],
    }));
  };
  // Only jobs waiting for approval or not started change; the count comes from the jobs themselves.
  const askSave = (key: string, label: string, ids: number[]) => {
    setConfirmSave({ key, label, ids, count: null, failed: false });
    void Promise.all([
      jobAPI.getAll({ type: key, status: "created", limit: 1000 }),
      jobAPI.getPendingApprovalJobs(),
    ]).then(([created, pending]) => {
      const list = (r: unknown) => (Array.isArray(r) ? r : []);
      const count = list(created).length + pending.filter((job) => normalizeJobType(job.type) === key).length;
      setConfirmSave((current) => (current?.key === key ? { ...current, count } : current));
    }).catch(() => setConfirmSave((current) => (current?.key === key ? { ...current, failed: true } : current)));
  };
  const missingCount = jobTypes.filter(({ key }) => !savedChecklistIds[key]?.length).length;

  return (
    <div className="mx-auto flex w-full max-w-[1500px] flex-col gap-6">
      <PageHeader
        title="Who works where"
        description="Choose which installers each supervisor can give jobs to, and which checklists each type of job needs."
      />

      {failed.map((f) => (
        <Alert key={f.what} variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-3">
            Could not load {f.what}. The rest of the page still works.
            <Button variant="outline" size="sm" onClick={() => f.retry()}>Try again</Button>
          </AlertDescription>
        </Alert>
      ))}

      {user?.is_dev && <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg"><Users className="size-5" />City ops and supervisors</CardTitle>
          <CardDescription>Press "Choose supervisors" next to a City ops person, tick the supervisors they look after, then save.</CardDescription>
        </CardHeader>
        <CardContent>
          {accountsLoading ? <p role="status" className="text-sm text-muted-foreground">Loading City ops accounts…</p>
            : accountsError ? <div role="alert" className="flex items-center gap-3 text-sm">Could not load the accounts. Check your connection and try again.<Button variant="outline" onClick={() => refetchAccounts()}>Try again</Button></div>
            : accounts.some(account => account.is_city_ops) ? <div className="divide-y">
              {accounts.filter(account => account.is_city_ops).map(account => <div key={account.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0"><p className="font-medium">{account.name || account.email}</p><p className="text-sm text-muted-foreground">{account.email}</p></div>
                <CityOpsMapping user={account} users={accounts} />
              </div>)}
            </div> : <p className="text-sm text-muted-foreground">No City ops accounts yet. <Link className="font-medium text-primary underline underline-offset-4" to="/dashboard/dev">Give someone the City ops role in Dev</Link>, then come back here.</p>}
        </CardContent>
      </Card>}

      <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg"><Users className="size-5" />{isManager ? "Installers for each supervisor" : "Your installers"}</CardTitle>
            <CardDescription>{isManager ? "Pick a supervisor, tick the installers they can give jobs to, then press Save." : "These verified installers can be given your jobs and appear in your work plan."}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
            <div className="space-y-2">
              <Label>{isManager ? "Supervisor" : "Supervisor"}</Label>
              {isManager ? (
                <Select value={activeSupervisorId} onValueChange={(value) => {
                  if (value === activeSupervisorId) return;
                  if (ipDraft) setSwitchTo(value);
                  else setSupervisorId(value);
                }}>
                  <SelectTrigger><SelectValue placeholder="Choose a supervisor" /></SelectTrigger>
                  <SelectContent>
                    {supervisors.map((admin) => (
                      <SelectItem key={admin.id} value={String(admin.id)}>{admin.name || admin.email}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <div className="rounded-md border bg-muted/30 px-3 py-2 text-sm font-medium">{user?.name || user?.email}</div>
              )}
              <p className="text-xs text-muted-foreground">{selectedIpIds.length} of {verifiedIps.length} verified installers ticked</p>
            </div>
            <div className="space-y-4">
              <div className="grid max-h-72 gap-2 overflow-y-auto rounded-lg border p-3 sm:grid-cols-2 xl:grid-cols-3">
                {verifiedIps.map((ip) => (
                  <Label key={ip.id} htmlFor={`mapping-ip-${ip.id}`} className="flex cursor-pointer items-start gap-3 rounded-md p-2 hover:bg-muted/50">
                    <Checkbox
                      id={`mapping-ip-${ip.id}`}
                      checked={selectedIpIds.includes(ip.id)}
                      disabled={!isManager}
                      onCheckedChange={() => setIpDraft({
                        supervisorId: activeSupervisorId,
                        ipIds: selectedIpIds.includes(ip.id)
                          ? selectedIpIds.filter((id) => id !== ip.id)
                          : [...selectedIpIds, ip.id],
                      })}
                    />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{ip.first_name} {ip.last_name}</span>
                      <span className="block truncate text-xs font-normal text-muted-foreground">{ip.phone_number}</span>
                    </span>
                  </Label>
                ))}
                {ipsLoading ? <p role="status" className="p-3 text-sm text-muted-foreground">Loading installers…</p> : null}
                {!ipsLoading && !ipsError && !verifiedIps.length ? <p className="p-3 text-sm text-muted-foreground">No verified installers yet. Approve new installers on the Installers page first.</p> : null}
              </div>
              {isManager ? <Button onClick={() => saveIpMapping.mutate()} disabled={!activeSupervisorId || !ipDraft || saveIpMapping.isPending}>
                {saveIpMapping.isPending ? "Saving…" : "Save installers"}
              </Button> : null}
            </div>
          </CardContent>
        </Card>

      <Card>
        <CardHeader className="gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <CardTitle className="text-lg">Checklists for each job type</CardTitle>
            <CardDescription className="mt-1">{user?.is_superadmin ? "Choose the checklists once for each type of job. Only jobs that are waiting for approval or not started change. Jobs that are already working keep their checklists." : "These are the checklists each type of job uses. Only a superadmin can change them."}</CardDescription>
          </div>
          <Badge variant={missingCount ? "destructive" : "secondary"} className="w-fit">
            {missingCount ? `${missingCount} job type${missingCount === 1 ? "" : "s"} still need checklists` : "All job types have checklists"}
          </Badge>
        </CardHeader>
        <CardContent>
          <div className="rounded-lg border">
            {/* On phones each row stacks into a card: job type, checklists, then Save. */}
            <Table className="max-md:block max-md:[&_tbody]:block max-md:[&_td]:block max-md:[&_thead]:hidden max-md:[&_tr]:flex max-md:[&_tr]:flex-col">
              <TableHeader className="bg-muted/60">
                <TableRow>
                  <TableHead>Job type</TableHead>
                  <TableHead>Checklists</TableHead>
                  {user?.is_superadmin ? <TableHead className="text-right">Save</TableHead> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {jobTypes.map(({ key, label }) => {
                  const selected = checklistIds(key);
                  const selectedChecklists = checklists.filter((checklist) => selected.includes(checklist.id));
                  const dirty = checklistDrafts[key] !== undefined;
                  return (
                    <TableRow key={key}>
                      <TableCell className="font-medium">{label}</TableCell>
                      <TableCell>
                        {user?.is_superadmin ? <div className="space-y-2"><DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="outline" className="w-full justify-between font-normal md:w-auto md:min-w-52">
                              <span>{selected.length ? `${selected.length} checklist${selected.length === 1 ? "" : "s"}` : "Choose checklists"}</span>
                              <ChevronDown className="size-4 opacity-60" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent className="max-h-72 w-72 overflow-y-auto" align="start">
                            <DropdownMenuLabel>Available checklists</DropdownMenuLabel>
                            <DropdownMenuSeparator />
                            {checklists.map((checklist) => (
                              <DropdownMenuCheckboxItem
                                key={checklist.id}
                                checked={selected.includes(checklist.id)}
                                onCheckedChange={() => toggleChecklist(key, checklist.id)}
                              >
                                {checklist.name}
                              </DropdownMenuCheckboxItem>
                            ))}
                          </DropdownMenuContent>
                        </DropdownMenu>
                        {selectedChecklists.length ? <div className="flex flex-wrap gap-1.5">{selectedChecklists.map((checklist) => <Badge key={checklist.id} variant="secondary" className="font-normal">{checklist.name}</Badge>)}</div> : null}
                        </div> : selectedChecklists.length ? (
                          <div className="flex flex-wrap gap-1.5">{selectedChecklists.map((checklist) => <Badge key={checklist.id} variant="secondary" className="font-normal">{checklist.name}</Badge>)}</div>
                        ) : <span className="text-sm text-destructive">None chosen yet</span>}
                      </TableCell>
                      {user?.is_superadmin ? <TableCell className="md:text-right">
                        {selected.length && !dirty ? (
                          <span className="inline-flex items-center gap-1 text-xs text-success"><CheckCircle2 className="size-4" />Saved</span>
                        ) : (
                          <Button
                            size="sm"
                            onClick={() => askSave(key, label, selected)}
                            disabled={!selected.length || saveChecklistMapping.isPending}
                          >
                            {saveChecklistMapping.isPending && saveChecklistMapping.variables?.jobType === key ? "Saving…" : "Save"}
                          </Button>
                        )}
                      </TableCell> : null}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <AlertDialog open={switchTo !== null} onOpenChange={(open) => { if (!open) setSwitchTo(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
            <AlertDialogDescription>You ticked installers for {supervisorLabel} and did not press Save. Switching supervisor throws those changes away.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Stay here</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (switchTo) setSupervisorId(switchTo); setIpDraft(null); setSwitchTo(null); }}>Switch and discard</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmSave !== null} onOpenChange={(open) => { if (!open) setConfirmSave(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Save checklists for {confirmSave?.label}?</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmSave?.failed
                ? "We could not count the jobs that will change. Only jobs waiting for approval or not started change."
                : confirmSave?.count == null
                  ? "Counting the jobs that will change…"
                  : confirmSave.count === 0
                    ? "No existing job changes. New jobs of this type will use these checklists."
                    : `${confirmSave.count} job${confirmSave.count === 1 ? "" : "s"} that ${confirmSave.count === 1 ? "is" : "are"} waiting for approval or not started will change. Jobs already working keep their checklists.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Not now</AlertDialogCancel>
            <AlertDialogAction onClick={() => confirmSave && saveChecklistMapping.mutate({ jobType: confirmSave.key, checklistIds: confirmSave.ids })}>Save</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
