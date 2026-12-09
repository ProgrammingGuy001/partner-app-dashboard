import {
  palette,
  radii,
  shadowTokens,
  spacing,
  typography,
} from "../theme/designSystem";

const rawApiBaseUrl = process.env.EXPO_PUBLIC_API_BASE_URL;
if (__DEV__) console.info(`[Config] API Base URL: ${rawApiBaseUrl}`);
if (!rawApiBaseUrl) {
  throw new Error(
    "[Config] EXPO_PUBLIC_API_BASE_URL environment variable is required",
  );
}
const normalizedBaseUrl = rawApiBaseUrl.replace(/\/+$/, "");
if (__DEV__)
  console.info(`[Config] Normalized API Base URL: ${normalizedBaseUrl}`);

export const API_BASE_URL = normalizedBaseUrl.endsWith("/api/v1")
  ? normalizedBaseUrl
  : `${normalizedBaseUrl}/api/v1`;
export const APP_NAME = process.env.EXPO_PUBLIC_APP_NAME || "Modula Partner";

export const JOB_STATUS = {
  CREATED: "created",
  IN_PROGRESS: "in_progress",
  COMPLETED: "completed",
  PAUSED: "paused",
};

export const JOB_STATUS_LABELS = {
  [JOB_STATUS.CREATED]: "Not started",
  pending_approval: "Waiting for approval",
  creation_rejected: "Rejected",
  [JOB_STATUS.IN_PROGRESS]: "Working",
  [JOB_STATUS.COMPLETED]: "Done",
  [JOB_STATUS.PAUSED]: "Paused",
};

// Status roles, resolved against whichever palette is active — a badge should never
// carry a hardcoded shade that only works on one background.
export const JOB_STATUS_ROLE = {
  [JOB_STATUS.CREATED]: "neutral",
  [JOB_STATUS.IN_PROGRESS]: "info",
  [JOB_STATUS.COMPLETED]: "success",
  [JOB_STATUS.PAUSED]: "warning",
};

// Roster day states, as computed by the backend (app/routes/roster.py::_entry_status).
export const ROSTER_STATUS_LABEL = {
  blocked: "Not started",
  scheduled: "Scheduled",
  check_in_open: "Check in open",
  checked_in: "On site",
  report_due: "Report due",
  completed: "Checked out",
  auto_closed: "Auto closed",
  missed: "Missed",
};

export const VERIFICATION_STEPS = {
  PAN: "pan",
  BANK: "bank",
  DOCUMENT: "document",
};

export const MAX_FILE_SIZE = 5 * 1024 * 1024;

export const ALLOWED_FILE_TYPES = [
  "image/jpeg",
  "image/jpg",
  "image/png",
  "application/pdf",
];

export const STORAGE_KEYS = {
  AUTH_TOKEN: "auth-token",
  REFRESH_TOKEN: "refresh-token",
};

export const ROUTES = {
  SPLASH: "Splash",
  LOGIN: "Login",
  REGISTER: "Register",
  OTP: "OTP",
  VERIFICATION: "Verification",
  MAIN_TABS: "MainTabs",
  DASHBOARD: "Dashboard",
  SITE_REQUISITE: "SiteRequisite",
  HISTORY: "History",
  ACCOUNT: "Account",
  JOB_DETAIL: "JobDetail",
  CHECKLIST: "Checklist",
  BUCKET: "Bucket",
  SUBMIT: "Submit",
  REVIEW: "Review",
  NOT_FOUND: "NotFound",
  SITE_GRN: "SiteGRN",
  ROSTER: "Roster",
  CHECK_IN: "CheckIn",
};

// Placeholder text for form inputs
export const PLACEHOLDERS = {
  PHONE: "9876543210",
  FIRST_NAME: "First name",
  LAST_NAME: "Last name",
  CITY: "City",
  PINCODE: "Pincode",
  SALES_ORDER: "SO-XXXXX",
  CABINET_POSITION: "Cabinet position",
  SEARCH_HISTORY: "SO-XXXXX or POC Name",
  ACCOUNT_NUMBER: "0000 0000 0000",
  IFSC: "HDFC0001234",
  PAN: "ABCDE1234F",
  OTP: "Enter 6-digit OTP",
  COMMENTS: "Add comments...",
};

export const THEME = palette.light;

// The app is light-only; the dark palette was removed as dead code.
export const getColors = () => {
  const theme = THEME;
  const shadows = shadowTokens.light;

  return {
    ...theme,
    accentForeground: theme.text,
    primaryForeground: theme.background,
    spacing,
    radii,
    typography,
    shadowSm: shadows.sm,
    shadowMd: shadows.md,
    shadowLg: shadows.lg,
  };
};

// Legacy support — light theme only
export const BRAND_COLORS = getColors("light");
