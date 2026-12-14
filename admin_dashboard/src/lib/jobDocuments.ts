/**
 * Mirror of app/utils/job_documents.py — what each job type files at closure.
 *
 * Installation runs over many days: its history is a Daily Installation Report per
 * visit, and closing it needs handover, project report and NCR. Measurement, site
 * readiness and site validation each file one report on site that serves as both the
 * visit record and the closure document.
 */
export const SITE_REPORT_SLOTS: Record<string, string> = {
  measurement: 'measurement_report',
  site_readiness: 'readiness_report',
  site_validation: 'validation_report',
};

export const DOCUMENT_LABELS: Record<string, string> = {
  handover: 'Handover document',
  ncr: 'Quality issues report (NCR)',
  project_report: 'Project report',
  measurement_report: 'Measurement report',
  readiness_report: 'Site readiness report',
  validation_report: 'Site validation report',
};

// Rate cards carry display names ("Site Readiness"); jobs carry keys.
export const normalizeJobType = (jobType?: string | null): string => {
  const normalized = (jobType || '').trim().toLowerCase().replace(/-/g, ' ').split(/\s+/).filter(Boolean).join('_');
  return normalized === 'site_measurement' ? 'measurement' : normalized;
};

export const siteReportSlot = (jobType?: string | null): string | null =>
  SITE_REPORT_SLOTS[normalizeJobType(jobType)] ?? null;

/** Where "Create now" goes for the documents the app can generate; the rest are uploaded. */
export const CREATE_ATTACH: Record<string, string> = { project_report: 'project-report', ncr: 'ncr' };

/** A grn job files no document: one created GRN is its closure record. Unknown and legacy types keep the three-document rule. */
export const closureDocuments = (jobType?: string | null): string[] => {
  if (normalizeJobType(jobType) === 'grn') return [];
  const slot = siteReportSlot(jobType);
  return slot ? [slot] : ['handover', 'ncr', 'project_report'];
};

export const filesDailyInstallationReport = (jobType?: string | null): boolean =>
  siteReportSlot(jobType) === null;
