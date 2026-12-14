import React, { lazy, Suspense, useState, useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import {
  type Job,
  type JobUpdate,
  type Place,
  type SOCompanyMatch,
  type SOLookupResult,
  adminAPI,
  authAPI,
  jobAPI,
} from "@/api/services";
import {
  useCreateJob,
  useCreateJobRate,
  useJobRates,
  useUpdateJob,
} from "@/hooks/useJobs";
import { useApprovedIPUsers } from "@/hooks/useIPUsers";
import { formatDate, jobTypeLabel } from "@/lib/jobStatus";
import { useCustomers } from "@/hooks/useCustomers";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Trash2,
  Search,
  Loader2,
  CheckCircle2,
  Check,
  MapPin,
} from "lucide-react";
import type { ResolvedAddress } from "@/components/LocationPicker";
import { AddressSuggestions } from "@/components/AddressSuggestions";
import { usePlaceSearch } from "@/hooks/usePlaceSearch";
import { Skeleton } from "@/components/ui/skeleton";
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

// The map is most of this form's weight; load it beside the form instead of before it.
const LocationPicker = lazy(() => import("@/components/LocationPicker"));
import { getApiErrorMessage } from "@/lib/apiError";

// The drawing upload is offered for these types; it is optional for every job.
const DRAWING_TYPES = new Set(["site_validation", "installation"]);
// Mirrors app/schemas/job.py SLOT_EXCLUDED_JOB_TYPES: every other type must name a slot.
const SLOTLESS_TYPES = new Set(["installation", "grn"]);
const REQUIRED_LABEL = "after:text-primary after:content-['*']";
// What the rate multiplies: payouts are rate x size for installation, one flat rate per job otherwise.
const rateUnit = (type?: string | null) => ((type || "").trim().toLowerCase() === "installation" ? "per sq ft" : "per job");
const KNOWN_TYPES = new Set(["site_validation", "measurement", "site_readiness", "grn", "installation"]);

const jobSchema = z
  .object({
    customer_id: z.string().optional(),
    customer_name: z.string().min(1, "Enter the customer's name"),
    customer_phone: z
      .string()
      .optional()
      // Odoo and older customer rows carry "+91 98408 17991"; count digits only, and
      // strip the rest on submit.
      .refine((val) => !val || val.replace(/\D/g, "").length >= 10, {
        message: "Enter a phone number with at least 10 digits",
      }),
    address_line_1: z.string().min(1, "Enter the street address"),
    address_line_2: z.string().optional(),
    city: z.string().min(1, "Enter the city"),
    state: z.string().min(1, "Enter the state"),
    pincode: z
      .string()
      .min(6, "Enter a 6-digit pincode")
      .max(6, "Enter a 6-digit pincode")
      .regex(/^\d+$/, "Pincode can only contain numbers"),
    latitude: z.number().nullable().optional(),
    longitude: z.number().nullable().optional(),
    geofence_radius: z.number().nullable().optional(),
    // Empty means "no rate card, type the type and rate by hand".
    job_rate_id: z.string().optional(),
    // Jobs raised from the CRM webhook arrive without one, so it stays editable after creation.
    sales_order: z.string().optional(),
    type: z.string().min(1, "Choose what kind of job this is"),
    // Superadmin-only, like incentive: admins never see the field, and a superadmin can
    // price the job later by editing it.
    rate: z
      .string()
      .optional()
      .refine((val) => !val || (!isNaN(Number(val)) && Number(val) >= 0), {
        message: "Rate must be a positive number",
      }),
    // Superadmin-only; the server discards it from anyone else.
    incentive: z
      .string()
      .optional()
      .refine((val) => !val || (!isNaN(Number(val)) && Number(val) >= 0), {
        message: "Incentive must be a positive number",
      }),
    size: z
      .string()
      .optional()
      .refine((val) => !val || (!isNaN(Number(val)) && Number(val) >= 0), {
        message: "Size must be a positive number",
      }),
    // Regular admins choose their mapped IP here; superadmins choose the supervisor.
    assignee: z.string().optional(),
    ip_assignee: z.string().optional(),
    external_ip_name: z.string().optional(),
    external_ip_phone: z.string().optional(),
    start_date: z.string().min(1, "Choose the start date"),
    drawing_document_link: z.string().optional(),
    slot_start: z.string().optional(),
    slot_end: z.string().optional(),
  })
  .superRefine((values, ctx) => {
    if (values.ip_assignee === "external") {
      if (!values.external_ip_name?.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Enter the installer's name",
          path: ["external_ip_name"],
        });
      }
      const phone = values.external_ip_phone?.replace(/\D/g, "") || "";
      if (!(phone.length === 10 || (phone.length === 12 && phone.startsWith("91")))) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Enter a valid 10-digit Indian mobile number",
          path: ["external_ip_phone"],
        });
      }
    }
    // Ahead of the date guard below, which returns early.
    if (Boolean(values.slot_start) !== Boolean(values.slot_end)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Enter both a start and an end time",
        path: [values.slot_start ? "slot_end" : "slot_start"],
      });
    } else if (
      values.slot_start &&
      values.slot_end &&
      values.slot_end <= values.slot_start
    ) {
      // Zero-padded HH:MM, so a plain string compare is ordered correctly.
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "The end time must be later than the start time",
        path: ["slot_end"],
      });
    }
  });

type JobFormValues = z.infer<typeof jobSchema>;

// The three screens of the form, in the order a job is set up.
export type JobFormStep = "site" | "work" | "people";
const STEPS: { id: JobFormStep; label: string; fields: (keyof z.infer<typeof jobSchema>)[] }[] = [
  { id: "site", label: "Site", fields: ["customer_name", "customer_phone", "address_line_1", "address_line_2", "city", "state", "pincode"] },
  { id: "work", label: "Work", fields: ["type", "start_date", "slot_start", "slot_end", "drawing_document_link", "sales_order", "rate", "job_rate_id", "incentive", "size"] },
  { id: "people", label: "People", fields: ["assignee", "ip_assignee", "external_ip_name", "external_ip_phone"] },
];

interface JobFormModalProps {
  /** Open on this step. Used by "Choose installer" buttons to land on People. */
  initialStep?: JobFormStep;
  job?: Job;
  onClose: () => void;
  onSuccess: () => void;
  isSuperadmin?: boolean;
}

const ODOO_DOWN = "The office system (Odoo) is not answering. Try again in a minute, or fill in the details by hand.";

// 404 means no such order; no answer, a timeout or a 5xx means Odoo is unreachable.
const salesOrderError = (err: unknown, notFound: string) => {
  const status = (err as { response?: { status?: number } } | null)?.response?.status;
  if (status === 404) return notFound;
  if (!status || status >= 500) return ODOO_DOWN;
  return getApiErrorMessage(err, ODOO_DOWN);
};

const JobFormModal: React.FC<JobFormModalProps> = ({
  initialStep,
  job,
  onClose,
  onSuccess,
  isSuperadmin = false,
}) => {
  const navigate = useNavigate();
  const [stepIndex, setStepIndex] = useState(() =>
    Math.max(0, STEPS.findIndex((s) => s.id === initialStep)),
  );
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>("");
  const [submitError, setSubmitError] = useState("");
  const [isUploadingDrawing, setIsUploadingDrawing] = useState(false);
  const [soLoading, setSoLoading] = useState(false);
  const [soError, setSoError] = useState("");
  const [soResult, setSoResult] = useState<SOLookupResult | null>(null);
  const [soMatches, setSoMatches] = useState<SOCompanyMatch[]>([]);
  const [soCompanyId, setSoCompanyId] = useState("");
  const [soLookup, setSoLookup] = useState("");

  const [showNewRate, setShowNewRate] = useState(false);
  const [newRate, setNewRate] = useState({
    job_type_name: "",
    location: "",
    base_rate: "",
    description: "",
  });

  const createJobMutation = useCreateJob();
  const updateJobMutation = useUpdateJob();
  const { data: jobRates = [] } = useJobRates();
  const createJobRateMutation = useCreateJobRate();

  // Use React Query hooks instead of direct API calls - enables caching and deduplication
  const { data: ipUsers = [] } = useApprovedIPUsers();
  const { data: customers = [], isLoading: loadingCustomers, isError: customersError } = useCustomers();
  // Rate cards: the backend allows only real superadmins, not dev or city ops.
  const { data: me } = useQuery({
    queryKey: ["auth", "user"],
    queryFn: () => authAPI.getCurrentUser(),
    staleTime: 1000 * 60 * 5,
  });
  const isRateAdmin = Boolean(me?.is_superadmin);
  const { data: admins } = useQuery({
    queryKey: ["admin-users"],
    queryFn: () => adminAPI.getAdminUsers(),
    staleTime: 1000 * 60 * 5,
  });
  // Superadmins never run a site, so they aren't offerable as the assignee.
  const supervisors = useMemo(
    () => (admins ?? []).filter((a) => !a.is_superadmin && !a.is_city_ops && !a.is_dev),
    [admins],
  );

  const {
    register,
    handleSubmit,
    setValue,
    getValues,
    trigger,
    setError,
    clearErrors,
    formState: { errors, isDirty },
    reset,
    watch,
  } = useForm<JobFormValues>({
    resolver: zodResolver(jobSchema),
    defaultValues: {
      customer_id: "",
      customer_name: "",
      customer_phone: "",
      address_line_1: "",
      address_line_2: "",
      city: "",
      state: "",
      pincode: "",
      latitude: null,
      longitude: null,
      geofence_radius: 100,
      job_rate_id: "",
      sales_order: "",
      type: "",
      rate: "",
      incentive: "",
      size: "",
      assignee: "",
      ip_assignee: "",
      external_ip_name: "",
      external_ip_phone: "",
      start_date: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }),
      drawing_document_link: "",
      slot_start: "",
      slot_end: "",
    },
  });

  // Once a field has shown an error, check it again on every change so the error clears as it is fixed.
  useEffect(() => {
    const sub = watch((_, { name }) => {
      if (name && errors[name]) void trigger(name);
      if (name === "job_rate_id" || name === "rate") clearErrors("job_rate_id");
    });
    return () => sub.unsubscribe();
  }, [watch, trigger, errors, clearErrors]);

  const assignee = watch("assignee");
  const ipAssignee = watch("ip_assignee");
  const selectedSupervisorId = (assignee || "").startsWith("admin:")
    ? Number(assignee?.slice(6))
    : null;
  const mappedIpUsers = selectedSupervisorId
    ? ipUsers.filter((ipUser) =>
        ipUser.assigned_admin_ids?.includes(selectedSupervisorId),
      )
    : [];
  const jobType = watch("type");
  const startDate = watch("start_date");
  const latitude = watch("latitude");
  const longitude = watch("longitude");
  const geofenceRadius = watch("geofence_radius");
  const pincode = watch("pincode");
  const normalizedJobType = (jobType || "").trim().toLowerCase();
  const jobRateId = watch("job_rate_id");
  const selectedRateCard = useMemo(
    () => jobRates.find((r) => r.id.toString() === jobRateId),
    [jobRates, jobRateId],
  );
  // A picked card is the source of truth for type and rate; mirror it into the
  // inputs so what's submitted matches what the server will stamp on.
  useEffect(() => {
    if (!selectedRateCard) return;
    setValue("type", selectedRateCard.job_type_name, { shouldValidate: true });
    setValue("rate", selectedRateCard.base_rate.toString(), {
      shouldValidate: true,
    });
  }, [selectedRateCard, setValue]);

  useEffect(() => {
    if (jobType && normalizedJobType !== "installation") {
      setValue("size", "1");
    }
    if (!DRAWING_TYPES.has(normalizedJobType)) {
      setValue("drawing_document_link", "", { shouldValidate: true });
    }
    // Installation spans the day and GRN is not a timed job: neither is slotted.
    if (SLOTLESS_TYPES.has(normalizedJobType)) {
      setValue("slot_start", "", { shouldValidate: true });
      setValue("slot_end", "", { shouldValidate: true });
    }
  }, [jobType, normalizedJobType, setValue]);

  useEffect(() => {
    if (job) {
      const editCustomerId = job.customer_id?.toString() || "";
      reset({
        customer_id: editCustomerId,
        customer_name: job.customer_name || "",
        customer_phone: job.customer_phone || "",
        address_line_1: job.address_line_1 || "",
        address_line_2: job.address_line_2 || "",
        city: job.city || "",
        state: job.state || "",
        pincode: (job.pincode ?? "").toString(),
        latitude: job.latitude ?? null,
        longitude: job.longitude ?? null,
        geofence_radius: job.geofence_radius ?? 100,
        job_rate_id: job.job_rate_id?.toString() || "",
        sales_order: job.sales_order || "",
        type: job.type || "",
        rate: (job.rate ?? "").toString(),
        incentive: (job.incentive ?? "").toString(),
        size: job.size?.toString() || "",
        assignee: isSuperadmin
          ? (job.user_id && supervisors.some((admin) => admin.id === job.user_id)
              ? `admin:${job.user_id}`
              : "")
          : (job.assigned_ip_id ? `ip:${job.assigned_ip_id}` : ""),
        ip_assignee: isSuperadmin && job.assigned_ip_id
          ? `ip:${job.assigned_ip_id}`
          : "",
        external_ip_name: "",
        external_ip_phone: "",
        start_date: job.start_date || "",
        drawing_document_link: job.drawing_document_link || "",
        // The API sends HH:MM:SS; <input type="time"> wants HH:MM.
        slot_start: job.slot_start?.slice(0, 5) || "",
        slot_end: job.slot_end?.slice(0, 5) || "",
      });
      setSelectedCustomerId(editCustomerId);
    }
  }, [isSuperadmin, job, reset, supervisors]);

  const [customerSearch, setCustomerSearch] = useState("");
  const search = customerSearch.trim().toLowerCase();
  const digits = search.replace(/\D/g, "");
  const localMatches = search ? customers.filter((c) =>
    c.name.toLowerCase().includes(search) ||
    (digits && c.phone_number?.replace(/\D/g, "").includes(digits))
  ).slice(0, 6) : [];

  const older = useQuery({
    queryKey: ["customers", "search", search],
    queryFn: () => jobAPI.getCustomers({ search, limit: 6 }),
    enabled: customers.length === 500 && search.length >= 3 && !localMatches.length,
  });
  const matches = localMatches.length ? localMatches : older.data ?? [];

  const handleCustomerChange = (value: string) => {
    if (value === "__new__") {
      setSelectedCustomerId("");
      setValue("customer_id", "", { shouldDirty: true });
      setValue("customer_name", "", { shouldValidate: true });
      setValue("customer_phone", "", { shouldValidate: true });
      setValue("address_line_1", "", { shouldValidate: true });
      setValue("address_line_2", "", { shouldValidate: true });
      setValue("city", "", { shouldValidate: true });
      setValue("state", "", { shouldValidate: true });
      setValue("pincode", "", { shouldValidate: true });
      setSoResult(null);
      setSoError("");
      return;
    }

    setSelectedCustomerId(value);
    setValue("customer_id", value, { shouldDirty: true });
    setSoResult(null);

    const selectedCustomer = customers.find((c) => c.id.toString() === value) ?? matches.find((c) => c.id.toString() === value);
    if (!selectedCustomer) return;

    setValue("customer_name", selectedCustomer.name || "", {
      shouldValidate: true,
    });
    setValue("customer_phone", selectedCustomer.phone_number || "", {
      shouldValidate: true,
    });
    setValue("address_line_1", selectedCustomer.address_line_1 || "", {
      shouldValidate: true,
    });
    setValue("address_line_2", selectedCustomer.address_line_2 || "", {
      shouldValidate: true,
    });
    setValue("city", selectedCustomer.city || "", { shouldValidate: true });
    setValue("state", selectedCustomer.state || "", { shouldValidate: true });
    setValue(
      "pincode",
      selectedCustomer.pincode ? String(selectedCustomer.pincode) : "",
      { shouldValidate: true },
    );
  };

  const [leadLookup, setLeadLookup] = useState("");
  const [loadedLeadId, setLoadedLeadId] = useState<number>();
  const [leadLoading, setLeadLoading] = useState(false);
  const [leadError, setLeadError] = useState("");
  const [leadMatches, setLeadMatches] = useState<{ id: number; name: string; contact_name: string | false }[]>([]);
  const handleLeadLookup = async (leadId?: number) => {
    const term = leadLookup.trim();
    const id = leadId ?? (/^\d+$/.test(term) ? Number(term) : NaN);
    setLeadLoading(true);
    setLeadError("");
    setLoadedLeadId(undefined);
    setLeadMatches([]);
    try {
      if (!Number.isSafeInteger(id) || id <= 0) {
        const matches = await jobAPI.searchCrmLeads(term);
        if (!matches.length) setLeadError("No CRM lead matches that name");
        setLeadMatches(matches);
        return;
      }
      const result = await jobAPI.lookupCrmLead(id);
      applySalesOrder("", result);
      setSoResult(null);
      setLoadedLeadId(result.crm_lead_id);
    } catch (error) {
      setLeadError(getApiErrorMessage(error, "Could not load CRM lead"));
    } finally {
      setLeadLoading(false);
    }
  };

  const applySalesOrder = (soNumber: string, result: SOLookupResult) => {
    setSoResult(result);
    setValue("sales_order", soNumber, { shouldValidate: true });
    setSelectedCustomerId("");
    setValue("customer_id", "", { shouldDirty: true });
    if (result.customer_name)
      setValue("customer_name", result.customer_name, { shouldValidate: true });
    if (result.phone)
      setValue("customer_phone", result.phone.replace(/[\s\-+]/g, "").slice(-10), {
        shouldValidate: true,
      });
    if (result.address_line_1)
      setValue("address_line_1", result.address_line_1, { shouldValidate: true });
    if (result.address_line_2)
      setValue("address_line_2", result.address_line_2, { shouldValidate: true });
    if (result.city) setValue("city", result.city, { shouldValidate: true });
    if (result.state) setValue("state", result.state, { shouldValidate: true });
    if (result.pincode) setValue("pincode", result.pincode, { shouldValidate: true });
  };

  const loadSalesOrder = async (soNumber: string, companyId: number) => {
    const result = await jobAPI.lookupSalesOrder(soNumber, companyId);
    applySalesOrder(soNumber, result);
  };

  const handleSOLookup = async () => {
    const soNumber = soLookup.trim();
    if (!soNumber) return;
    setSoLoading(true);
    setSoError("");
    setSoResult(null);
    setSoMatches([]);
    setSoCompanyId("");
    try {
      const matches = (await jobAPI.findSalesOrders(soNumber)).filter(
        (match) => match.company_id !== null,
      );
      if (!matches.length) {
        setSoError(`Sales Order '${soNumber}' was not found`);
        return;
      }
      setSoMatches(matches);
      if (matches.length === 1) {
        const companyId = matches[0].company_id!;
        setSoCompanyId(String(companyId));
        await loadSalesOrder(soNumber, companyId);
      }
    } catch (err: unknown) {
      setSoError(salesOrderError(err, `Sales Order '${soNumber}' was not found`));
    } finally {
      setSoLoading(false);
    }
  };

  const handleSOCompanyChange = async (value: string) => {
    setSoCompanyId(value);
    setSoLoading(true);
    setSoError("");
    setSoResult(null);
    try {
      await loadSalesOrder(soLookup.trim(), Number(value));
    } catch (err: unknown) {
      setSoError(salesOrderError(err, "That Sales Order was not found"));
    } finally {
      setSoLoading(false);
    }
  };

  // Reverse-geocoded address from a pasted Maps link. It only fills gaps — whatever
  // the SO lookup, the customer record, or the admin already typed always wins.
  const fillEmptyAddress = (address: ResolvedAddress) => {
    (
      ["address_line_1", "address_line_2", "city", "state", "pincode"] as const
    ).forEach((field) => {
      const value = address[field];
      if (value && !getValues(field)?.trim()) {
        setValue(field, value, { shouldValidate: true });
      }
    });
  };

  const handleDrawingUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsUploadingDrawing(true);
    try {
      const response = await jobAPI.uploadFile(file);
      setValue("drawing_document_link", response.url, { shouldValidate: true, shouldDirty: true });
    } catch (error) {
      setSubmitError(getApiErrorMessage(error, "Drawing upload failed"));
    } finally {
      setIsUploadingDrawing(false);
    }
  };

  // A new job needs a price: supervisors pick a rate card, managers a card or a typed rate.
  const rateProblem = (values: { job_rate_id?: string; rate?: string }) => {
    if (job || values.job_rate_id) return null;
    if (!isSuperadmin) return "Choose a rate card for this job.";
    return values.rate ? null : "Choose a rate card or enter a rate.";
  };
  const flagRate = (values: { job_rate_id?: string; rate?: string }) => {
    const message = rateProblem(values);
    if (message) setError("job_rate_id", { type: "required", message });
    return message;
  };

  const onSubmit = async (data: JobFormValues) => {
    setSubmitError("");
    if (flagRate(data)) {
      setStepIndex(1);
      return;
    }
    if (isSuperadmin && !data.assignee) {
      setStepIndex(2);
      setSubmitError(`Choose ${isSuperadmin ? "a supervisor" : "an installer"} before saving`);
      return;
    }
    try {
      const payload: JobUpdate = {
        ...(!job && loadedLeadId ? { crm_lead_id: loadedLeadId } : {}),
        customer_id: data.customer_id
          ? parseInt(data.customer_id, 10)
          : undefined,
        customer_name: data.customer_name,
        customer_phone: data.customer_phone?.replace(/\D/g, "") || undefined,
        address_line_1: data.address_line_1,
        address_line_2: data.address_line_2 || undefined,
        city: data.city,
        state: data.state,
        pincode: parseInt(data.pincode, 10),
        type: data.type,
        // Explicit null, not undefined: clearing the SO has to reach the server.
        sales_order: data.sales_order?.trim() || null,
        // Left unset when blank so an unpriced job stays unpriced instead of becoming 0.
        // Supervisors get rates from a rate card only; the server refuses a typed one.
        rate: isSuperadmin && data.rate ? parseFloat(data.rate) : undefined,
        size: data.size ? parseInt(data.size, 10) : undefined,
        assigned_ip_id: isSuperadmin
          ? (data.ip_assignee?.startsWith("ip:")
              ? parseInt(data.ip_assignee.slice(3), 10)
              : null)
          : (data.assignee?.startsWith("ip:")
              ? parseInt(data.assignee.slice(3), 10)
              : undefined),
        external_ip: isSuperadmin && data.ip_assignee === "external"
          ? {
              name: data.external_ip_name!.trim(),
              phone_number: data.external_ip_phone!.trim(),
            }
          : undefined,
        admin_assigned: isSuperadmin && data.assignee?.startsWith("admin:")
          ? parseInt(data.assignee.slice(6), 10)
          : undefined,
        start_date: data.start_date,
        latitude: data.latitude ?? undefined,
        longitude: data.longitude ?? undefined,
        geofence_radius: data.geofence_radius ?? undefined,
        // Explicit null, not undefined: clearing the slot has to reach the server.
        slot_start: data.slot_start || null,
        slot_end: data.slot_end || null,
      };

      // A picked card wins server-side, but don't send a stale hand-typed rate with it.
      if (data.job_rate_id)
        payload.job_rate_id = parseInt(data.job_rate_id, 10);
      // The server drops this for non-superadmins; the field isn't rendered for them either.
      if (isSuperadmin && data.incentive)
        payload.incentive = parseFloat(data.incentive);
      if (data.drawing_document_link)
        payload.drawing_document_link = data.drawing_document_link;

      const saved = job?.id
        ? await updateJobMutation.mutateAsync({ id: job.id, data: payload })
        : await createJobMutation.mutateAsync(payload as Omit<Job, "id">);
      // The mutation hooks already toast for updates and for jobs sent for approval; a new
      // approved job gets its one toast here, with the shortcut to plan its work.
      if (!job && saved?.id && saved.status !== "pending_approval") {
        toast.success("Job created", {
          action: { label: "Plan work", onClick: () => navigate(`/dashboard/roster?job=${saved.id}&date_from=${data.start_date}`) },
        });
      }
      onSuccess();
    } catch (err: unknown) {
      setSubmitError(
        getApiErrorMessage(
          err,
          Object.keys(errors).length
            ? "The job was not saved. Check the fields marked in red, then try again."
            : "The job was not saved. Try again in a minute.",
        ),
      );
    }
  };

  const onInvalid = (errs: typeof errors) => {
    const bad = STEPS.findIndex((s) => s.fields.some((f) => errs[f]) || (s.id === "work" && errs.job_rate_id));
    if (bad >= 0) setStepIndex(bad);
  };

  // Check this step's fields before moving on; an existing job may jump anywhere.
  const goTo = async (index: number) => {
    if (!job && index > stepIndex) {
      const valid = await trigger(STEPS[stepIndex].fields);
      if (STEPS[stepIndex].id === "work" && flagRate(getValues())) return;
      if (!valid) return;
    }
    setStepIndex(index);
  };
  const step = STEPS[stepIndex].id;
  const isLastStep = stepIndex === STEPS.length - 1;

  const isLoading = createJobMutation.isPending || updateJobMutation.isPending;
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [showMap, setShowMap] = useState(false);
  const requestClose = () => {
    if (isLoading) return;
    if (isDirty) setConfirmDiscard(true);
    else onClose();
  };
  const isExistingCustomerSelected = !!selectedCustomerId;
  const customerFieldsReadOnly = isExistingCustomerSelected && !(job && isSuperadmin);

  // Suggestions follow only what the admin types: a value filled in by the sales order,
  // the customer record or a picked suggestion never triggers a paid search.
  const [addressSearch, setAddressSearch] = useState("");
  const [addressOpen, setAddressOpen] = useState(false);
  const addressSuggest = usePlaceSearch(addressSearch, addressOpen && !customerFieldsReadOnly);
  const pickAddress = async (place: Place) => {
    setAddressOpen(false);
    setAddressSearch("");
    const picked = place.address;
    setValue("address_line_1", picked.address_line_1 || place.label, { shouldValidate: true, shouldDirty: true });
    (["address_line_2", "city", "state", "pincode"] as const).forEach((field) => {
      const value = picked[field];
      if (value) setValue(field, value, { shouldValidate: true });
    });
    // The suggestion is the exact site: pin it with the tight default radius.
    setValue("latitude", place.lat, { shouldValidate: true });
    setValue("longitude", place.lng, { shouldValidate: true });
    setValue("geofence_radius", 100, { shouldValidate: true });
    // One extra call only when the suggestion left city, state or pincode unknown.
    if (picked.city && picked.state && picked.pincode) return;
    const full = await jobAPI.reversePlace(place.lat, place.lng).catch(() => null);
    (["city", "state", "pincode"] as const).forEach((field) => {
      const value = full?.address[field];
      if (!picked[field] && value) setValue(field, value, { shouldValidate: true });
    });
  };

  return (
    <Dialog open={true} onOpenChange={requestClose}>
      <DialogContent className="flex max-h-[94dvh] w-[calc(100%-1rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl">
        <DialogHeader className="shrink-0 border-b p-4 sm:p-6">
          <DialogTitle>{job ? "Edit job" : "New job"}</DialogTitle>
          <DialogDescription>
            {job
              ? "Change the details below, then save."
              : "Fields marked * are required."}
          </DialogDescription>
        </DialogHeader>

        <ol aria-label="Steps" className="flex shrink-0 gap-2 border-b px-4 py-3 sm:px-6">
          {STEPS.map((s, i) => (
            <li key={s.id} className="flex-1">
              <button
                type="button"
                disabled={!job && i > stepIndex + 1}
                onClick={() => void goTo(i)}
                aria-current={i === stepIndex ? "step" : undefined}
                className={`flex min-h-11 w-full items-center justify-center gap-1 rounded-md border px-1 py-2 text-sm font-medium disabled:opacity-50 sm:gap-2 sm:px-3 ${
                  i === stepIndex ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted"
                }`}
              >
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full border text-xs">
                  {i < stepIndex ? <Check className="size-3" aria-hidden="true" /> : i + 1}
                </span>
                {s.label}
              </button>
            </li>
          ))}
        </ol>

        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
          <form
            id="job-form"
            onSubmit={(event) => {
              if (!job && !isLastStep) {
                event.preventDefault();
                void goTo(stepIndex + 1);
                return;
              }
              void handleSubmit(onSubmit, onInvalid)(event);
            }}
            className="space-y-6 max-md:[&_input]:min-h-11 max-md:[&_[role=combobox]]:min-h-11"
          >
            {submitError && (
              <Alert variant="destructive">
                <AlertDescription>{submitError}</AlertDescription>
              </Alert>
            )}

            {!job && !isSuperadmin && (
              <Alert>
                <AlertDescription>
                  A manager must approve this job before work can start.
                </AlertDescription>
              </Alert>
            )}
            <div hidden={step !== "work"} className="space-y-6">
            <section className="space-y-4">
              <h3 className="text-base font-semibold">What needs doing?</h3>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="type" className={REQUIRED_LABEL}>Kind of job</Label>
                <Select
                  value={normalizedJobType}
                  disabled={!!selectedRateCard}
                  onValueChange={(value) =>
                    setValue("type", value, { shouldValidate: true, shouldDirty: true })
                  }
                >
                  <SelectTrigger id="type" aria-required="true" aria-invalid={!!errors.type}>
                    <SelectValue placeholder="Choose a kind of job" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="site_validation">
                      Site validation
                    </SelectItem>
                    <SelectItem value="measurement">
                      Site measurement
                    </SelectItem>
                    <SelectItem value="site_readiness">
                      Site readiness
                    </SelectItem>
                    <SelectItem value="grn">Materials received</SelectItem>
                    <SelectItem value="installation">Installation</SelectItem>
                    {/* A type outside the list (older job, rate card) still shows instead of going blank. */}
                    {normalizedJobType && !KNOWN_TYPES.has(normalizedJobType) && (
                      <SelectItem value={normalizedJobType}>{jobType}</SelectItem>
                    )}
                  </SelectContent>
                </Select>
                {errors.type && (
                  <p className="text-xs text-destructive">
                    {errors.type.message}
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  Checklists are added automatically for this kind of job.
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="start_date" className={REQUIRED_LABEL}>Start date</Label>
                <Input
                  id="start_date" aria-required="true"
                  type="date"
                  {...register("start_date")}
                  aria-invalid={!!errors.start_date}
                />
                {errors.start_date && (
                  <p className="text-xs text-destructive">
                    {errors.start_date.message}
                  </p>
                )}
              </div>
              {normalizedJobType && !SLOTLESS_TYPES.has(normalizedJobType) && (
                <div className="space-y-2 md:col-span-2">
                  <Label htmlFor="slot_start">
                    Suggested work hours (optional)
                  </Label>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <Input
                      id="slot_start"
                      type="time"
                      aria-label="Work starts"
                      aria-invalid={!!errors.slot_start}
                      {...register("slot_start")}
                    />
                    <span className="text-sm text-muted-foreground">to</span>
                    <Input
                      id="slot_end"
                      type="time"
                      aria-label="Work ends"
                      aria-invalid={!!errors.slot_end}
                      {...register("slot_end")}
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Set the actual hours and crew for each day in the work plan.
                  </p>
                  {(errors.slot_start || errors.slot_end) && (
                    <p className="text-xs text-destructive">
                      {errors.slot_start?.message || errors.slot_end?.message}
                    </p>
                  )}
                </div>
              )}
              {DRAWING_TYPES.has(normalizedJobType) && (
                <div className="space-y-2 md:col-span-2">
                  <Label htmlFor="drawing-upload">
                    Drawing{" "}
                    <span className="font-normal text-xs text-muted-foreground">
                      (optional)
                    </span>
                  </Label>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <Input
                      id="drawing-upload"
                      type="file"
                      onChange={handleDrawingUpload}
                      disabled={isUploadingDrawing}
                      className="cursor-pointer"
                      aria-label="Upload drawing (PDF, JPG, PNG or DOCX)"
                      accept=".pdf,.jpg,.jpeg,.png,.docx"
                    />
                    {isUploadingDrawing && (
                      <span className="text-sm text-muted-foreground animate-pulse">
                        Uploading...
                      </span>
                    )}
                  </div>

                  <input type="hidden" {...register("drawing_document_link")} />

                  {watch("drawing_document_link") && (
                    <div className="mt-1 flex items-center gap-2 rounded-md border bg-muted p-2">
                      <span className="text-sm font-medium">Uploaded:</span>
                      <a
                        href={watch("drawing_document_link")}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-sm text-info hover:underline truncate max-w-full sm:max-w-[300px]"
                      >
                        View Drawing
                      </a>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 w-6 p-0 ml-auto"
                        onClick={() =>
                          setValue("drawing_document_link", "", {
                            shouldValidate: true, shouldDirty: true,
                          })
                        }
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                  )}
                  {errors.drawing_document_link && (
                    <p className="text-xs text-destructive">
                      {errors.drawing_document_link.message}
                    </p>
                  )}
                </div>
              )}
              </div>
            </section>
            </div>

            <div hidden={step !== "site"} className="space-y-6">
            <section className="space-y-4">
              <h3 className="text-base font-semibold">Customer</h3>
              {!job && <div className="space-y-2">
                <Label htmlFor="customer-search">Find a saved customer by name or phone</Label>
                <Input id="customer-search" type="search" value={customerSearch}
                  onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
                  onChange={(event) => setCustomerSearch(event.target.value)} />
                {search && !matches.length && <p role="status" className="text-sm">
                  {loadingCustomers || older.isLoading ? "Searching..." : customersError || older.isError
                    ? "Saved customers could not be loaded." : "No match. Enter the new customer below."}
                </p>}
                {isExistingCustomerSelected && <Button type="button" variant="outline" onClick={() => handleCustomerChange("__new__")}>New customer</Button>}
                {matches.map((customer) => (
                  <Button key={customer.id} type="button" variant="outline"
                    className="h-auto w-full justify-start whitespace-normal text-left"
                    onClick={() => {
                      handleCustomerChange(String(customer.id));
                      setCustomerSearch("");
                    }}>
                    {[customer.name, customer.phone_number, customer.city].filter(Boolean).join(" · ")}
                  </Button>
                ))}
              </div>}
              {!job && (
                <details className="rounded-lg border p-4">
                  <summary className="cursor-pointer text-sm font-medium">Fill in from Odoo (optional)</summary>
                  <div className="mt-4 space-y-4">
            {!job && <div className="space-y-2 rounded-lg border p-4">
              <Label htmlFor="crm-lead-id">Odoo CRM lead ID or name</Label>
              <div className="flex gap-2">
                <Input id="crm-lead-id" placeholder="e.g. 1234 or customer name" value={leadLookup}
                  onChange={e => { setLeadLookup(e.target.value); setLoadedLeadId(undefined); setLeadMatches([]); }}
                  onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); if (leadLookup.trim().length >= 2 || /^\d+$/.test(leadLookup.trim())) handleLeadLookup(); } }} />
                <Button type="button" variant="outline"
                  disabled={leadLoading || !(leadLookup.trim().length >= 2 || /^\d+$/.test(leadLookup.trim()))}
                  onClick={() => handleLeadLookup()}>{leadLoading ? "Loading…" : "Find lead"}</Button>
              </div>
              {leadMatches.length > 0 && (
                <div className="flex flex-col gap-1">
                  {leadMatches.map(lead => (
                    <Button key={lead.id} type="button" variant="ghost" className="justify-start"
                      onClick={() => handleLeadLookup(lead.id)}>
                      #{lead.id} · {lead.name}{lead.contact_name ? ` — ${lead.contact_name}` : ""}
                    </Button>
                  ))}
                </div>
              )}
              {loadedLeadId && <p role="status" className="text-sm text-primary">Lead #{loadedLeadId} loaded. Fill in the job details below.</p>}
              {leadError && <p role="alert" className="text-sm text-destructive">{leadError}</p>}
            </div>}
            {/* Its own box and its own state: this one searches Odoo, it is not the
                field above. A hit fills the field above along with the customer. */}
            <div className="rounded-lg border border-dashed border-info/30 bg-info/10 p-4 space-y-3">
                <Label htmlFor="so_lookup" className="text-sm font-semibold text-info">
                  Look up a Sales Order in Odoo
                </Label>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="so_lookup">SO number</Label>
                    <Input
                      id="so_lookup"
                      placeholder="e.g. S00311"
                      value={soLookup}
                      onChange={(e) => {
                        setSoLookup(e.target.value);
                        setSoMatches([]);
                        setSoCompanyId("");
                        setSoResult(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleSOLookup();
                        }
                      }}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="so_company">Company</Label>
                    <Select
                      value={soCompanyId}
                      onValueChange={handleSOCompanyChange}
                      disabled={!soMatches.length || soLoading}
                    >
                      <SelectTrigger id="so_company">
                        <SelectValue placeholder={soMatches.length ? "Select company" : "Find the SO first"} />
                      </SelectTrigger>
                      <SelectContent>
                        {soMatches.map((match) => (
                          <SelectItem key={match.company_id} value={String(match.company_id)}>
                            {match.company_name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleSOLookup}
                    disabled={soLoading || !soLookup.trim()}
                    className="w-full sm:col-span-2 sm:w-auto sm:justify-self-start"
                  >
                    {soLoading ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Search className="h-4 w-4" />
                    )}
                    {soLoading ? "Searching..." : "Find SO"}
                  </Button>
                </div>
                {soMatches.length > 1 && !soResult && !soError && (
                  <p className="text-xs text-muted-foreground">
                    This SO exists in more than one company. Select the company to load its details.
                  </p>
                )}
                {soError && (
                  <p role="alert" className="text-xs text-destructive">{soError}</p>
                )}
                {soResult && (
                  <div className="flex items-center gap-2 text-sm text-success">
                    <CheckCircle2 className="h-4 w-4" />
                    Found in {soMatches.find((match) => String(match.company_id) === soCompanyId)?.company_name}: {soResult.customer_name} — fields auto-filled below
                  </div>
                )}
              </div>
                  </div>
                </details>
              )}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <input type="hidden" {...register("customer_id")} />
              {job && <div className="space-y-2">
                <Label htmlFor="customer_select">Customer</Label>
                <Select
                  value={selectedCustomerId || "__new__"}
                  onValueChange={handleCustomerChange}
                >
                  <SelectTrigger id="customer_select">
                    <SelectValue placeholder="Pick a saved customer, or type a new one below" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__new__">New customer</SelectItem>
                    {customers.map((customer) => (
                      <SelectItem
                        key={customer.id}
                        value={customer.id.toString()}
                      >
                        {customer.name}{" "}
                        {customer.phone_number
                          ? `(${customer.phone_number})`
                          : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {isSuperadmin && isExistingCustomerSelected && (
                  <p className="text-xs text-muted-foreground">
                    Changes below update this customer anywhere they are used.
                  </p>
                )}
              </div>}
              <div className="space-y-2">
                <Label htmlFor="customer_name" className={REQUIRED_LABEL}>Customer name</Label>
                <Input
                  id="customer_name" aria-required="true"
                  {...register("customer_name")}
                  readOnly={customerFieldsReadOnly}
                  className={customerFieldsReadOnly ? "bg-muted" : ""}
                  aria-invalid={!!errors.customer_name}
                />
                {errors.customer_name && (
                  <p className="text-xs text-destructive">
                    {errors.customer_name.message}
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="customer_phone">Customer phone</Label>
                <Input
                  id="customer_phone"
                  type="tel"
                  placeholder="10-digit phone number"
                  {...register("customer_phone")}
                  readOnly={customerFieldsReadOnly}
                  className={customerFieldsReadOnly ? "bg-muted" : ""}
                  aria-invalid={!!errors.customer_phone}
                />
                {errors.customer_phone && (
                  <p className="text-xs text-destructive">
                    {errors.customer_phone.message}
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  The customer gets WhatsApp messages about the work on this number. No code is needed.
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="address_line_1" className={REQUIRED_LABEL}>Street address</Label>
                <AddressSuggestions
                  places={addressSuggest.places}
                  error={addressSuggest.error}
                  searched={addressSuggest.searched}
                  open={addressOpen && !customerFieldsReadOnly}
                  onPick={pickAddress}
                  onClose={() => setAddressOpen(false)}
                >
                  <div className="relative">
                    <Input
                      id="address_line_1" aria-required="true"
                      {...register("address_line_1", {
                        onChange: (e) => {
                          setAddressSearch(e.target.value);
                          setAddressOpen(true);
                        },
                      })}
                      readOnly={customerFieldsReadOnly}
                      className={customerFieldsReadOnly ? "bg-muted" : "pr-8"}
                      aria-invalid={!!errors.address_line_1}
                      autoComplete="off"
                      placeholder="Start typing: building, street or area"
                    />
                    {addressSuggest.searching && (
                      <Loader2 className="absolute right-2 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground" />
                    )}
                  </div>
                </AddressSuggestions>
                {errors.address_line_1 && (
                  <p className="text-xs text-destructive">
                    {errors.address_line_1.message}
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="city" className={REQUIRED_LABEL}>City</Label>
                <Input
                  id="city" aria-required="true"
                  {...register("city")}
                  readOnly={customerFieldsReadOnly}
                  className={customerFieldsReadOnly ? "bg-muted" : ""}
                  aria-invalid={!!errors.city}
                />
                {errors.city && (
                  <p className="text-xs text-destructive">
                    {errors.city.message}
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="state" className={REQUIRED_LABEL}>State</Label>
                <Input
                  id="state" aria-required="true"
                  {...register("state")}
                  readOnly={customerFieldsReadOnly}
                  className={customerFieldsReadOnly ? "bg-muted" : ""}
                  aria-invalid={!!errors.state}
                  placeholder="State"
                />
                {errors.state && (
                  <p className="text-xs text-destructive">
                    {errors.state.message}
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="pincode" className={REQUIRED_LABEL}>Pincode</Label>
                <Input
                  id="pincode" aria-required="true"
                  inputMode="numeric" maxLength={6}
                  {...register("pincode")}
                  readOnly={customerFieldsReadOnly}
                  className={customerFieldsReadOnly ? "bg-muted" : ""}
                  aria-invalid={!!errors.pincode}
                />
                {errors.pincode && (
                  <p className="text-xs text-destructive">
                    {errors.pincode.message}
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="address_line_2">Landmark or area (optional)</Label>
                <Input
                  id="address_line_2"
                  {...register("address_line_2")}
                  readOnly={customerFieldsReadOnly}
                  className={customerFieldsReadOnly ? "bg-muted" : ""}
                  aria-invalid={!!errors.address_line_2}
                  placeholder="Landmark, Area (Optional)"
                />
                {errors.address_line_2 && (
                  <p className="text-xs text-destructive">
                    {errors.address_line_2.message}
                  </p>
                )}
              </div>
              </div>
            </section>
              {/* The map (a large chunk) loads only when someone asks for it. */}
              {step === "site" && !showMap && (
                <Button type="button" variant="outline" className="w-fit" onClick={() => setShowMap(true)}>
                  <MapPin className="size-4" />{latitude != null ? "Show the pin on the map" : "Pick on map"}
                </Button>
              )}
              {step === "site" && showMap && <div className="space-y-2">
                <Suspense fallback={<Skeleton className="h-72 w-full" />}>
                <LocationPicker
                  value={{
                    latitude: latitude ?? null,
                    longitude: longitude ?? null,
                    geofenceRadius: geofenceRadius ?? null,
                  }}
                  onChange={(v) => {
                    setValue("latitude", v.latitude, { shouldValidate: true, shouldDirty: true });
                    setValue("longitude", v.longitude, {
                      shouldValidate: true,
                    });
                    setValue("geofence_radius", v.geofenceRadius, {
                      shouldValidate: true, shouldDirty: true,
                    });
                  }}
                  onAddress={fillEmptyAddress}
                  pincode={pincode}
                />
                </Suspense>
              </div>}
            </div>
            <div hidden={step !== "people"}>
              {!job && <div className="mb-4 rounded-lg bg-muted p-4 text-sm">
                <p className="font-semibold">{watch("customer_name")} · {watch("city")}</p>
                <p><span>{jobTypeLabel(jobType)}</span> · {startDate && formatDate(startDate)}</p>
              </div>}
            <section className="space-y-4">
              <h3 className="text-base font-semibold">Who will do it?</h3>
              <p className="text-sm text-muted-foreground">Add more installers, supervisors and vendors for each work day in the work plan.</p>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="assignee" className={isSuperadmin ? REQUIRED_LABEL : undefined}>
                  {isSuperadmin ? "Primary supervisor" : "Default installer (optional)"}
                </Label>
                <Select
                  value={assignee}
                  onValueChange={(value) => {
                    setValue("assignee", value, { shouldDirty: true });
                    if (isSuperadmin) setValue("ip_assignee", "");
                  }}
                >
                  <SelectTrigger id="assignee" aria-required={isSuperadmin}>
                    <SelectValue placeholder={`Choose ${isSuperadmin ? "a supervisor" : "an installer"}`} />
                  </SelectTrigger>
                  <SelectContent>
                    {isSuperadmin
                      ? supervisors.map((admin) => (
                          <SelectItem
                            key={`admin:${admin.id}`}
                            value={`admin:${admin.id}`}
                          >
                            {admin.name || admin.email}
                          </SelectItem>
                        ))
                      : ipUsers.map((ipUser) => (
                          <SelectItem
                            key={`ip:${ipUser.id}`}
                            value={`ip:${ipUser.id}`}
                          >
                            {ipUser.first_name} {ipUser.last_name}
                          </SelectItem>
                        ))}
                  </SelectContent>
                </Select>
                {!isSuperadmin && !ipUsers.length && (
                  <p className="text-xs text-warning">No installers are linked to you yet. Ask a manager to link one, then reopen this form.</p>
                )}
                {!isSuperadmin && ipUsers.length ? (
                  <p className="text-xs text-muted-foreground">We check they are free when you save.</p>
                ) : null}
              </div>
              {isSuperadmin && (
                <div className="space-y-2">
                  <Label htmlFor="ip-assignee">Installer <span className="font-normal text-muted-foreground">(optional)</span></Label>
                  <Select
                    value={ipAssignee || ""}
                    onValueChange={(value) => setValue("ip_assignee", value, { shouldDirty: true })}
                    disabled={!(assignee || "").startsWith("admin:")}
                  >
                    <SelectTrigger id="ip-assignee">
                      <SelectValue placeholder={assignee ? "Choose an installer" : "Choose a supervisor first"} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unassigned">Not assigned yet</SelectItem>
                      <SelectItem value="external">Add an outside installer</SelectItem>
                      {!mappedIpUsers.length ? (
                        <SelectItem value="no-mapped-ip" disabled>
                          No installers linked to this supervisor
                        </SelectItem>
                      ) : null}
                      {mappedIpUsers.map((ipUser) => (
                        <SelectItem
                          key={`ip:${ipUser.id}`}
                          value={`ip:${ipUser.id}`}
                        >
                          {ipUser.first_name} {ipUser.last_name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {ipAssignee === "external" && (
                    <div className="grid gap-3 rounded-md border bg-muted/30 p-3 sm:grid-cols-2">
                      <div className="space-y-2">
                        <Label className={REQUIRED_LABEL} htmlFor="external-ip-name">Installer name</Label>
                        <Input
                          id="external-ip-name" aria-required="true"
                          placeholder="e.g. Ravi Kumar"
                          {...register("external_ip_name")}
                          aria-invalid={!!errors.external_ip_name}
                        />
                        {errors.external_ip_name && (
                          <p className="text-xs text-destructive">
                            {errors.external_ip_name.message}
                          </p>
                        )}
                      </div>
                      <div className="space-y-2">
                        <Label className={REQUIRED_LABEL} htmlFor="external-ip-phone">Phone number</Label>
                        <Input
                          id="external-ip-phone" aria-required="true"
                          type="tel"
                          placeholder="10-digit mobile number"
                          {...register("external_ip_phone")}
                          aria-invalid={!!errors.external_ip_phone}
                        />
                        {errors.external_ip_phone && (
                          <p className="text-xs text-destructive">
                            {errors.external_ip_phone.message}
                          </p>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground sm:col-span-2">
                        This installer will be linked to the chosen supervisor and assigned to this job.
                      </p>
                    </div>
                  )}
                  {ipAssignee !== "external" && (
                    <p className="text-xs text-muted-foreground">Only verified installers linked to this supervisor are shown. We check they are free when you save.</p>
                  )}
                </div>
              )}
              </div>
            </section>
            </div>

            <section hidden={step !== "work"} className="space-y-2">
            <h3 className="text-base font-semibold">Price</h3>
              {/* The card writes both type and rate. Supervisors must pick one; managers may type a rate instead. */}
              {(
              <div className="space-y-2 md:col-span-2">
                <div className="flex items-center justify-between">
                  <Label htmlFor="job_rate_id" className={job ? undefined : REQUIRED_LABEL}>Rate card</Label>
                  {isRateAdmin && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setShowNewRate((v) => !v)}
                    >
                      {showNewRate ? "Cancel" : "+ New rate card"}
                    </Button>
                  )}
                </div>
                <Select
                  value={jobRateId || (isSuperadmin ? "__none__" : "")}
                  onValueChange={(value) =>
                    setValue("job_rate_id", value === "__none__" ? "" : value, { shouldDirty: true })
                  }
                >
                  <SelectTrigger id="job_rate_id">
                    <SelectValue placeholder={isSuperadmin ? "Pick a rate card, or enter the rate yourself" : "Choose a rate card"} />
                  </SelectTrigger>
                  <SelectContent>
                    {isSuperadmin && (
                      <SelectItem value="__none__">
                        Enter the rate myself
                      </SelectItem>
                    )}
                    {jobRates.map((card) => (
                      <SelectItem key={card.id} value={card.id.toString()}>
                        {card.job_type_name}
                        {card.location ? ` — ${card.location}` : ""} (₹
                        {card.base_rate} {rateUnit(card.job_type_name)})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {errors.job_rate_id && (
                  <p role="alert" className="text-xs text-destructive">{errors.job_rate_id.message}</p>
                )}
                {selectedRateCard?.description && (
                  <p className="text-xs text-muted-foreground">
                    {selectedRateCard.description}
                  </p>
                )}

                {showNewRate && (
                  <div className="grid grid-cols-1 gap-2 rounded-md border p-3 sm:grid-cols-2">
                    <Input
                      placeholder="Job type (e.g. installation)"
                      value={newRate.job_type_name}
                      onChange={(e) =>
                        setNewRate({
                          ...newRate,
                          job_type_name: e.target.value,
                        })
                      }
                    />
                    <Input
                      placeholder="Location (e.g. Pune)"
                      value={newRate.location}
                      onChange={(e) =>
                        setNewRate({ ...newRate, location: e.target.value })
                      }
                    />
                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      placeholder="Base rate"
                      value={newRate.base_rate}
                      onChange={(e) =>
                        setNewRate({ ...newRate, base_rate: e.target.value })
                      }
                    />
                    <Input
                      placeholder="Description (optional)"
                      value={newRate.description}
                      onChange={(e) =>
                        setNewRate({ ...newRate, description: e.target.value })
                      }
                    />
                    <Button
                      type="button"
                      size="sm"
                      className="sm:col-span-2"
                      disabled={
                        !newRate.job_type_name ||
                        !newRate.base_rate ||
                        createJobRateMutation.isPending
                      }
                      onClick={async () => {
                        const card = await createJobRateMutation.mutateAsync({
                          job_type_name: newRate.job_type_name.trim(),
                          location: newRate.location.trim(),
                          base_rate: parseFloat(newRate.base_rate),
                          description: newRate.description.trim() || null,
                        });
                        setValue("job_rate_id", card.id.toString(), { shouldDirty: true });
                        setNewRate({
                          job_type_name: "",
                          location: "",
                          base_rate: "",
                          description: "",
                        });
                        setShowNewRate(false);
                      }}
                    >
                      {createJobRateMutation.isPending
                        ? "Saving…"
                        : "Save rate card"}
                    </Button>
                  </div>
                )}
              </div>
              )}
            </section>

            <details hidden={step !== "work"} className="rounded-lg border p-4" open={Boolean(job) || Boolean(errors.rate || errors.incentive || errors.size)}>
              <summary className="cursor-pointer text-sm font-medium">More options (sales order, rate, size)</summary>
              <div className="mt-4 space-y-4">
            {/* Saved on the job: GRN creation prefills its source document from it, and
                jobs raised by the CRM webhook arrive without one. */}
            <div className="space-y-2">
              <Label htmlFor="sales_order" className="text-sm font-semibold">
                Sales order (SO) number
              </Label>
              <Input
                id="sales_order"
                placeholder="e.g. S00311"
                {...register("sales_order")}
              />
            </div>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {isSuperadmin && (
                <div className="space-y-2">
                  <Label htmlFor="rate">{`Rate (₹ ${rateUnit(selectedRateCard?.job_type_name ?? jobType)})`}</Label>
                  <Input
                    id="rate"
                    type="number"
                    step="0.01"
                    min="0"
                    readOnly={!!selectedRateCard}
                    placeholder="Enter agreed job rate"
                    {...register("rate")}
                    aria-invalid={!!errors.rate}
                  />
                  {selectedRateCard && (
                    <p className="text-xs text-muted-foreground">
                      Set by the rate card. Clear it to type a rate.
                    </p>
                  )}
                  {errors.rate && (
                    <p className="text-xs text-destructive">
                      {errors.rate.message}
                    </p>
                  )}
                </div>
              )}
              {isSuperadmin && (
                <div className="space-y-2">
                  <Label htmlFor="incentive">Incentive</Label>
                  <Input
                    id="incentive"
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="0.00"
                    {...register("incentive")}
                    aria-invalid={!!errors.incentive}
                  />
                  {errors.incentive && (
                    <p className="text-xs text-destructive">
                      {errors.incentive.message}
                    </p>
                  )}
                </div>
              )}
              {isSuperadmin && (
                <div className="space-y-2">
                  <Label htmlFor="size">
                    {normalizedJobType === "installation"
                      ? "Size (sq ft)"
                      : "Size (set to 1 for jobs that are not installation)"}
                  </Label>
                  <Input
                    id="size"
                    type="number"
                    {...register("size")}
                    disabled={normalizedJobType !== "installation"}
                    className={
                      normalizedJobType !== "installation"
                        ? "bg-muted cursor-not-allowed"
                        : ""
                    }
                    aria-invalid={!!errors.size}
                  />
                  {errors.size && (
                    <p className="text-xs text-destructive">
                      {errors.size.message}
                    </p>
                  )}
                </div>
              )}
                </div>
              </div>
            </details>

          </form>
        </div>

        <DialogFooter className="grid shrink-0 grid-cols-2 border-t p-3 sm:flex sm:p-6 max-sm:[&>button]:min-h-11">
          <Button
            variant="outline"
            onClick={requestClose}
            type="button"
            className="w-full sm:mr-auto sm:w-auto"
          >
            Cancel
          </Button>
          {stepIndex > 0 && (
            <Button
              variant="outline"
              type="button"
              onClick={() => setStepIndex(stepIndex - 1)}
              className="w-full sm:w-auto"
            >
              Back
            </Button>
          )}
          {!isLastStep && (
            <Button type="button" variant={job ? "outline" : "default"} onClick={() => void goTo(stepIndex + 1)} className="w-full last:odd:col-span-2 sm:w-auto">
              {step === "site" ? "Next: Work" : "Next: People"}
            </Button>
          )}
          {(isLastStep || job) && (
            <Button
              type="submit"
              form="job-form"
              disabled={isLoading}
              className="col-span-2 w-full sm:w-auto"
            >
              {isLoading ? "Saving..." : job ? "Save job" : isSuperadmin ? "Create job" : "Send for approval"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
      <AlertDialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard your changes?</AlertDialogTitle>
            <AlertDialogDescription>What you typed for this job will be lost.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction onClick={onClose}>Discard</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
};

export default JobFormModal;
