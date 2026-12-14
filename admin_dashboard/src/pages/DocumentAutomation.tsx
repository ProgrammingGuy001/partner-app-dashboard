import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  Download,
  FileText,
  FileSpreadsheet,
  Loader2,
  Plus,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

import {
  jobAPI,
  type MonthlyDocumentRequest,
  type MonthlyProjectRow,
  type NcrDocumentRow,
  type ProjectDocumentRequest,
} from "@/api/services";
import { useJob, useJobs } from "@/hooks/useJobs";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/PageHeader";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { getApiErrorMessage } from "@/lib/apiError";

const emptyNcrRow = (): NcrDocumentRow => ({
  sales_order: "",
  part_no: "",
  part_description: "",
  qty: "",
  issue_description: "",
  disposition: "",
});

const initialNcr: ProjectDocumentRequest = {
  data_source: "app",
  project_name: "",
  sales_order: "",
  ncr_document_number: "AYENA-QUA-QF-001",
  ncr_revision: "02-06-2026/Rev-00",
  city_operation_in_charge: "",
  project_marshal: "",
  customer_quality_lead: "",
  no_ncr_reported: false,
  ncr_rows: [emptyNcrRow()],
};

const emptyMonthlyProject = (): MonthlyProjectRow => ({
  job_id: null,
  project_id: "",
  project_name: "",
  handover_date: "",
  days_taken: "",
  learning: "",
});

// F42: the file reached the user's computer but not the job.
const NOT_ATTACHED = "Saved to your computer only. It was not attached to the job. Try again.";

const now = new Date();
const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
const initialMonthly: MonthlyDocumentRequest = {
  data_source: "app",
  month_year: currentMonth,
  experience_centre: "",
  ops_manager: "",
  team_needed: "",
  trained_team: "",
  training_needed: "",
  projects: [emptyMonthlyProject()],
};

export default function DocumentAutomation() {
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const { data: jobs = [], isLoading, isError: jobsError, refetch: refetchJobs } = useJobs({ limit: 1000 });
  const completedJobs = jobs.filter((job) => job.status === "completed");
  const requestedJobId = searchParams.get("job") || "";
  // Links from Mark as done: ?job=ID&attach=project-report or &attach=ncr.
  const attachParam = searchParams.get("attach");
  const attachProjectReport =
    attachParam === "project-report" &&
    Boolean(Number(requestedJobId));
  const [jobId, setJobId] = useState(requestedJobId);
  const { data: jobDetails } = useJob(Number(jobId) || undefined);
  const [ncr, setNcr] = useState(initialNcr);
  const [monthly, setMonthly] = useState<MonthlyDocumentRequest>(() => ({
    ...initialMonthly,
    projects: attachProjectReport
      ? [{ ...emptyMonthlyProject(), job_id: Number(requestedJobId) }]
      : [emptyMonthlyProject()],
  }));
  const [ncrLoading, setNcrLoading] = useState(false);
  const [monthlyLoading, setMonthlyLoading] = useState(false);
  const [generatedNcr, setGeneratedNcr] = useState<{
    url: string;
    filename: string;
    attached: boolean;
    jobId: number;
  } | null>(null);
  const [generatedProjectReport, setGeneratedProjectReport] = useState<{
    url: string;
    filename: string;
  } | null>(null);
  const [notAttached, setNotAttached] = useState(false);

  const selectedJob = jobDetails || jobs.find((job) => job.id === Number(jobId));
  const ncrDownload = generatedNcr?.jobId === Number(jobId) ? generatedNcr : selectedJob?.ncr_document_link
    ? { url: selectedJob.ncr_document_link, filename: `level-2-ncr-job-${jobId}.pdf` } : null;
  useEffect(() => () => {
    if (generatedNcr?.url.startsWith("blob:")) URL.revokeObjectURL(generatedNcr.url);
  }, [generatedNcr]);
  const setNcrField = (name: keyof ProjectDocumentRequest, value: string) =>
    setNcr((current) => ({ ...current, [name]: value }));
  const setNcrRow = (
    index: number,
    name: keyof NcrDocumentRow,
    value: string,
  ) =>
    setNcr((current) => ({
      ...current,
      ncr_rows: current.ncr_rows.map((row, rowIndex) =>
        rowIndex === index ? { ...row, [name]: value } : row,
      ),
    }));

  const submitNcr = async (event: FormEvent) => {
    event.preventDefault();
    if (!jobId) return toast.error("Choose a job first.");
    setNcrLoading(true);
    setNotAttached(false);
    try {
      const result = await jobAPI.generateNcr(Number(jobId), ncr);
      setGeneratedNcr({ ...result, jobId: Number(jobId) });
      if (result.attached) {
        void queryClient.invalidateQueries({ queryKey: ["jobs"] });
        toast.success("Report created and saved on the job");
      } else {
        setNotAttached(true);
        toast.warning(NOT_ATTACHED);
      }
    } catch (error) {
      toast.error(getApiErrorMessage(error, "The report was not created. Check the details and press the button again."));
    } finally {
      setNcrLoading(false);
    }
  };

  const setMonthlyProject = (
    index: number,
    name: keyof MonthlyProjectRow,
    value: string | number | null,
  ) =>
    setMonthly((current) => ({
      ...current,
      projects: current.projects.map((row, rowIndex) =>
        rowIndex === index ? { ...row, [name]: value } : row,
      ),
    }));

  const submitMonthly = async (event: FormEvent) => {
    event.preventDefault();
    if (
      monthly.data_source === "app" &&
      monthly.projects.some((project) => !project.job_id)
    ) {
      return toast.error("Choose a project in every row, or switch to typing the details yourself.");
    }
    setMonthlyLoading(true);
    setNotAttached(false);
    try {
      if (attachProjectReport) {
        const result = await jobAPI.generateProjectReport(
          Number(requestedJobId),
          monthly,
        );
        setGeneratedProjectReport(result);
        if (result) {
          void queryClient.invalidateQueries({ queryKey: ["jobs"] });
          toast.success("Report created and saved on the job");
        } else {
          setNotAttached(true);
          toast.warning(NOT_ATTACHED);
        }
      } else {
        await jobAPI.downloadMonthlyProjects(monthly);
        toast.success("Monthly file created");
      }
    } catch (error) {
      toast.error(
        getApiErrorMessage(
          error,
          attachProjectReport
            ? "The report was not created. Check the details and press the button again."
            : "The monthly file was not created. Check the details and press the button again.",
        ),
      );
    } finally {
      setMonthlyLoading(false);
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <PageHeader
        title="Get a job's report"
        description="Pick the report you need, check the details, then create the file."
        actions={jobId && <Button asChild variant="link" className="px-0"><Link to={`/dashboard/jobs/${jobId}`}>Back to job</Link></Button>}
      />

      <Tabs
        defaultValue={searchParams.get("tab") === "monthly" || attachProjectReport ? "monthly" : "ncr"}
      >
        <TabsList className="grid w-full max-w-md grid-cols-2">
          <TabsTrigger value="ncr">
            <FileText /> <span className="max-sm:hidden">Quality issues report (NCR)</span><span className="sm:hidden">Quality issues</span>
          </TabsTrigger>
          <TabsTrigger value="monthly">
            <FileSpreadsheet /> <span className="max-sm:hidden">Monthly projects</span><span className="sm:hidden">Monthly</span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="ncr">
          <form onSubmit={submitNcr} className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle>Quality issues report (NCR) for one job</CardTitle>
                <CardDescription>Choose the job. Anything left blank is filled in from the job.</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-4 md:grid-cols-2">
                {jobsError && (
                  <p role="alert" className="text-sm text-destructive md:col-span-2">
                    The job list could not be loaded.{" "}
                    <Button type="button" variant="link" className="h-auto p-0" onClick={() => void refetchJobs()}>Try again</Button>
                  </p>
                )}
                <Field label="Which job?" wide>
                  <select
                    className="h-9 w-full rounded-md border border-input bg-card px-3 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
                    value={jobId}
                    onChange={(event) => {
                      setJobId(event.target.value);
                      setGeneratedNcr(null);
                    }}
                    required
                    disabled={isLoading || ncrLoading}
                  >
                    <option value="">{isLoading ? "Loading jobs..." : "Choose a job"}</option>
                    {jobs.map((job) => (
                      <option key={job.id} value={job.id}>
                        {job.name || `Job ${job.id}`} · ID {job.id}
                      </option>
                    ))}
                  </select>
                </Field>
                <label className="flex min-h-11 items-center gap-2 text-sm font-medium md:col-span-2">
                  <input
                    type="checkbox"
                    checked={ncr.no_ncr_reported}
                    onChange={(event) =>
                      setNcr((current) => ({
                        ...current,
                        no_ncr_reported: event.target.checked,
                      }))
                    }
                  />
                  There were no quality issues on this job
                </label>
                <details className="md:col-span-2">
                  <summary className="cursor-pointer text-sm text-muted-foreground">More options</summary>
                  <div className="mt-3 grid gap-4 md:grid-cols-2">
                <Field label="Sales order (SO) from the job">
                  <Input
                    value={selectedJob?.sales_order || ""}
                    readOnly
                    placeholder="Not on this job"
                  />
                </Field>
                <Field label="Document number">
                  <Input
                    value={ncr.ncr_document_number}
                    onChange={(event) =>
                      setNcrField("ncr_document_number", event.target.value)
                    }
                  />
                </Field>
                <Field label="Revision date / number">
                  <Input
                    value={ncr.ncr_revision}
                    onChange={(event) =>
                      setNcrField("ncr_revision", event.target.value)
                    }
                  />
                </Field>
                  </div>
                </details>
              </CardContent>
            </Card>

            {!ncr.no_ncr_reported && (
              <Card>
                <CardHeader>
                  <CardTitle>Quality issues</CardTitle>
                  <CardDescription>
                    Add one row for each part that had a problem.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  {ncr.ncr_rows.map((row, index) => (
                    <div
                      key={index}
                      className="grid gap-3 rounded-lg border p-4 md:grid-cols-2 lg:grid-cols-3"
                    >
                      <Field label="Sales order (SO)">
                        <Input
                          value={row.sales_order}
                          placeholder="Leave blank to use the job's SO"
                          onChange={(event) =>
                            setNcrRow(index, "sales_order", event.target.value)
                          }
                        />
                      </Field>
                      <Field label="Part number">
                        <Input
                          value={row.part_no}
                          onChange={(event) =>
                            setNcrRow(index, "part_no", event.target.value)
                          }
                        />
                      </Field>
                      <Field label="How many">
                        <Input
                          value={row.qty}
                          onChange={(event) =>
                            setNcrRow(index, "qty", event.target.value)
                          }
                        />
                      </Field>
                      <Field label="Part description">
                        <Textarea
                          value={row.part_description}
                          onChange={(event) =>
                            setNcrRow(
                              index,
                              "part_description",
                              event.target.value,
                            )
                          }
                        />
                      </Field>
                      <Field label="What was wrong">
                        <Textarea
                          value={row.issue_description}
                          onChange={(event) =>
                            setNcrRow(
                              index,
                              "issue_description",
                              event.target.value,
                            )
                          }
                        />
                      </Field>
                      <Field label="What was done about it">
                        <Textarea
                          value={row.disposition}
                          onChange={(event) =>
                            setNcrRow(index, "disposition", event.target.value)
                          }
                        />
                      </Field>
                      <Button
                        type="button"
                        variant="outline"
                        className="w-fit"
                        disabled={ncr.ncr_rows.length === 1}
                        onClick={() =>
                          setNcr((current) => ({
                            ...current,
                            ncr_rows: current.ncr_rows.filter(
                              (_, i) => i !== index,
                            ),
                          }))
                        }
                      >
                        <Trash2 /> Remove this row
                      </Button>
                    </div>
                  ))}
                  <Button
                    type="button"
                    variant="outline"
                    disabled={ncr.ncr_rows.length >= 21}
                    onClick={() =>
                      setNcr((current) => ({
                        ...current,
                        ncr_rows: [...current.ncr_rows, emptyNcrRow()],
                      }))
                    }
                  >
                    <Plus /> Add another part
                  </Button>
                </CardContent>
              </Card>
            )}

            <Card>
              <CardHeader>
                <CardTitle>Names for sign-off</CardTitle>
                <CardDescription>
                  Type the names to print on the report. Signatures are not collected.
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-4 md:grid-cols-3">
                <Field label="City operations in charge">
                  <Input
                    value={ncr.city_operation_in_charge}
                    onChange={(event) =>
                      setNcrField(
                        "city_operation_in_charge",
                        event.target.value,
                      )
                    }
                  />
                </Field>
                <Field label="Project marshal">
                  <Input
                    value={ncr.project_marshal}
                    onChange={(event) =>
                      setNcrField("project_marshal", event.target.value)
                    }
                  />
                </Field>
                <Field label="Customer quality lead">
                  <Input
                    value={ncr.customer_quality_lead}
                    onChange={(event) =>
                      setNcrField("customer_quality_lead", event.target.value)
                    }
                  />
                </Field>
              </CardContent>
            </Card>

            <div className="flex flex-wrap gap-3">
              <Button type="submit" disabled={ncrLoading}>
                {ncrLoading ? (
                  <Loader2 className="animate-spin" />
                ) : (
                  <FileText />
                )}{" "}
                Create report
              </Button>
              {ncrDownload && (
                <Button asChild variant="outline">
                  <a
                    href={ncrDownload.url}
                    download={ncrDownload.filename}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Download /> Download report
                  </a>
                </Button>
              )}
            </div>
            {notAttached && generatedNcr?.jobId === Number(jobId) && (
              <p role="status" className="text-sm text-destructive">{NOT_ATTACHED}</p>
            )}
          </form>
        </TabsContent>

        <TabsContent value="monthly">
          <form onSubmit={submitMonthly} className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle>
                  {attachProjectReport
                    ? "Project report"
                    : "Projects done this month"}
                </CardTitle>
                <CardDescription>
                  {attachProjectReport
                    ? "Check the details below, then create the report. It will be saved on the job."
                    : "Choose the month and add each project done in it (up to 8). Then create the file."}
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-4 md:grid-cols-2">
                <Field label="Month">
                  <Input
                    type="month"
                    value={monthly.month_year}
                    onChange={(event) =>
                      setMonthly((current) => ({
                        ...current,
                        month_year: event.target.value,
                      }))
                    }
                    required
                  />
                </Field>
                {!attachProjectReport && (
                  <Field label="Where do the project details come from?">
                    <select
                      className="h-9 w-full rounded-md border border-input bg-card px-3 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
                      value={monthly.data_source}
                      onChange={(event) => setMonthly((current) => ({
                        ...current,
                        data_source: event.target.value as 'app' | 'manual',
                        projects: current.projects.map((project) => ({ ...project, job_id: null })),
                      }))}
                    >
                      <option value="app">Pick from jobs marked as done</option>
                      <option value="manual">Type them myself</option>
                    </select>
                  </Field>
                )}
                <Field label="Experience centre">
                  <Input
                    value={monthly.experience_centre}
                    onChange={(event) =>
                      setMonthly((current) => ({
                        ...current,
                        experience_centre: event.target.value,
                      }))
                    }
                  />
                </Field>
                <Field label="Operations manager">
                  <Input
                    value={monthly.ops_manager}
                    onChange={(event) =>
                      setMonthly((current) => ({
                        ...current,
                        ops_manager: event.target.value,
                      }))
                    }
                  />
                </Field>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>
                  {attachProjectReport
                    ? "Project"
                    : "Projects done"}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                {monthly.projects.map((project, index) => (
                  <div
                    key={index}
                    className="grid gap-3 rounded-lg border p-4 md:grid-cols-2 lg:grid-cols-3"
                  >
                    {monthly.data_source === "app" ? <Field
                      label={
                        attachProjectReport ? "Project" : "Project done"
                      }
                    >
                      <select
                        className="h-9 w-full rounded-md border border-input bg-card px-3 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
                        value={project.job_id || ""}
                        onChange={(event) =>
                          setMonthlyProject(
                            index,
                            "job_id",
                            event.target.value
                              ? Number(event.target.value)
                              : null,
                          )
                        }
                        required
                        disabled={attachProjectReport}
                      >
                        <option value="">
                          Choose a project
                        </option>
                        {(attachProjectReport ? jobs : completedJobs).map(
                          (job) => (
                            <option key={job.id} value={job.id}>
                              {job.name || `Job ${job.id}`} · ID {job.id}
                            </option>
                          ),
                        )}
                      </select>
                    </Field> : (
                      <Field label="Project ID">
                        <Input value={project.project_id} onChange={(event) => setMonthlyProject(index, 'project_id', event.target.value)} />
                      </Field>
                    )}
                    <Field label="Project name">
                      <Input
                        value={project.project_name}
                        onChange={(event) =>
                          setMonthlyProject(
                            index,
                            "project_name",
                            event.target.value,
                          )
                        }
                      />
                    </Field>
                    <Field label="Handover date">
                      <Input
                        value={project.handover_date}
                        onChange={(event) =>
                          setMonthlyProject(
                            index,
                            "handover_date",
                            event.target.value,
                          )
                        }
                      />
                    </Field>
                    <Field label="Total days taken">
                      <Input
                        value={project.days_taken}
                        onChange={(event) =>
                          setMonthlyProject(
                            index,
                            "days_taken",
                            event.target.value,
                          )
                        }
                      />
                    </Field>
                    <Field label="Learning" wide>
                      <Textarea
                        value={project.learning}
                        onChange={(event) =>
                          setMonthlyProject(
                            index,
                            "learning",
                            event.target.value,
                          )
                        }
                      />
                    </Field>
                    {!attachProjectReport && (
                      <Button
                        type="button"
                        variant="outline"
                        className="w-fit"
                        disabled={monthly.projects.length === 1}
                        onClick={() =>
                          setMonthly((current) => ({
                            ...current,
                            projects: current.projects.filter(
                              (_, i) => i !== index,
                            ),
                          }))
                        }
                      >
                        <Trash2 /> Remove this project
                      </Button>
                    )}
                  </div>
                ))}
                {!attachProjectReport && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={monthly.projects.length >= 8}
                    onClick={() =>
                      setMonthly((current) => ({
                        ...current,
                        projects: [...current.projects, emptyMonthlyProject()],
                      }))
                    }
                  >
                    <Plus /> Add another project
                  </Button>
                )}
              </CardContent>
            </Card>

            <details>
              <summary className="cursor-pointer text-sm text-muted-foreground">More options: team planning</summary>
            <Card className="mt-3">
              <CardHeader>
                <CardTitle>Team planning</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-4 md:grid-cols-2">
                <Field label="Teams needed">
                  <Input
                    value={monthly.team_needed}
                    onChange={(event) =>
                      setMonthly((current) => ({
                        ...current,
                        team_needed: event.target.value,
                      }))
                    }
                  />
                </Field>
                <Field label="Trained teams">
                  <Input
                    value={monthly.trained_team}
                    onChange={(event) =>
                      setMonthly((current) => ({
                        ...current,
                        trained_team: event.target.value,
                      }))
                    }
                  />
                </Field>
                <Field label="Training needed for new vendors" wide>
                  <Textarea
                    value={monthly.training_needed}
                    onChange={(event) =>
                      setMonthly((current) => ({
                        ...current,
                        training_needed: event.target.value,
                      }))
                    }
                  />
                </Field>
              </CardContent>
            </Card>
            </details>
            <div className="flex flex-wrap gap-3">
              <Button type="submit" className="w-fit" disabled={monthlyLoading}>
                {monthlyLoading ? (
                  <Loader2 className="animate-spin" />
                ) : (
                  <FileSpreadsheet />
                )}{" "}
                {attachProjectReport
                  ? "Create report"
                  : "Create and download monthly file"}
              </Button>
              {generatedProjectReport && (
                <Button asChild variant="outline">
                  <a
                    href={generatedProjectReport.url}
                    download
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Download /> Download report
                  </a>
                </Button>
              )}
            </div>
            {notAttached && attachProjectReport && (
              <p role="status" className="text-sm text-destructive">{NOT_ATTACHED}</p>
            )}
          </form>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Field({
  label,
  wide = false,
  children,
}: Readonly<{
  label: string;
  wide?: boolean;
  children: ReactNode;
}>) {
  return (
    <label className={`block space-y-2 ${wide ? "md:col-span-2" : ""}`}>
      <span className="text-sm font-medium">{label}</span>
      {children}
    </label>
  );
}
