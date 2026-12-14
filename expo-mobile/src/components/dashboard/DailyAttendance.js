// Check-in and check-out as a guided flow, one question at a time (same as the web app):
//   check in : selfie (front camera, no gallery) -> location + notes (then it sends)
//   check out: site photo -> report (optional) -> location + notes (then it sends)
// Closing the job is the supervisor's; the report here is the daily one, never required.
// Everything entered stays in state until the server accepts it, so a failed
// send never costs the user their photo or report.
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { View, Image, TextInput, Linking, Modal, ScrollView } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import * as Location from 'expo-location';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { useToast } from '../../hooks/useToast';
import { useProgressPhotos } from '../../hooks/useProgressPhotos';
import { todayISO } from '../../util/isoDate';
import { checkOutReportLabel, filesDailyInstallationReport } from '../../util/jobDocuments';
import { emptyReport, hasAccomplishment, normalizeReport } from '../../util/dailyReport';
import { ROSTER_STATUS_LABEL, ROUTES } from '../../util/constants';
import { useTheme } from '../../hooks/useTheme';
import { dashboardApi } from '../../api/dashboardApi';
import { compressImageUri, compressPickedImage, fileSizeBytes } from '../../util/image';
import Ionicons from '@react-native-vector-icons/ionicons';
import { useDashboardStore } from '../../store/dashboardStore';
import { Card, IconButton, Notice, StatusBadge } from '../common/Primitives';
import Loader from '../common/Loader';
import DailyReportForm from './DailyReportForm';
import { getApiErrorMessage, getApiFieldErrors } from '../../api/apiErrors';
import { typography } from '../../theme/designSystem';

const LOCATION_TIMEOUT_MS = 8000;
const LOCATION_FALLBACK_TIMEOUT_MS = 12000;
const MAX_ATTENDANCE_PHOTO_BYTES = 5 * 1024 * 1024;
const MAX_REPORT_FILE_BYTES = 10 * 1024 * 1024;
const MAX_NOTES = 500;
const INITIAL_VISIBLE_RECORDS = 7;
// Phone and server clocks differ; look back this far when checking a send was saved.
const SENT_LOOKBACK_MS = 5 * 60 * 1000;
const NOT_CONFIRMED = "We could not confirm it was sent. Check 'Your recent check-ins', then try again if it is missing.";

const DENIED_HELP = {
  camera: 'The camera is turned off for this app. Tap Open settings, choose Permissions, set Camera to Allow, then come back.',
  location: 'Location is turned off for this app. Tap Open settings, choose Permissions, set Location to Allow, then come back and tap Try again.',
};
const LOCATION_FAILED = 'We could not find your location. Turn on Location (GPS) in your phone settings, go near a window or outside, then tap Try again.';

function nextSundayISO() {
  const d = new Date();
  d.setDate(d.getDate() + ((7 - d.getDay()) % 7 || 7));
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

// weeksAhead 0 = this Sunday (today when it is Sunday), 1 = the one after.
function upcomingSundayISO(weeksAhead = 0) {
  const d = new Date();
  d.setDate(d.getDate() + ((7 - d.getDay()) % 7) + weeksAhead * 7);
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

// A real calendar date in YYYY-MM-DD — rejects both bad formats and 2026-02-31.
function isValidISODate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
  if (!match) return false;
  const [, year, month, day] = match;
  const date = new Date(Number(year), Number(month) - 1, Number(day));
  return date.getFullYear() === Number(year)
    && date.getMonth() === Number(month) - 1
    && date.getDate() === Number(day);
}
const withTimeout = (promise, timeoutMs) => {
  let timeoutId;
  const timeout = new Promise((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error('Location request timed out')), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timeoutId));
};

const getAttendanceLocation = async () => {
  try {
    return await withTimeout(
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
      LOCATION_TIMEOUT_MS
    );
  } catch {
    return withTimeout(
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
      LOCATION_FALLBACK_TIMEOUT_MS
    );
  }
};

// One IP on one job for one day is a single visit however many slots it spans:
// attendance is marked once, in the first half, and runs to the last slot's end.
const collapseRosterVisits = (entries) => {
  const byJob = new Map();
  entries.forEach((entry) => {
    const current = byJob.get(entry.job_id);
    if (!current || (entry.slot_start ?? entry.slot_number) < (current.slot_start ?? current.slot_number)) byJob.set(entry.job_id, entry);
  });
  return [...byJob.values()].map((entry) => {
    const slots = entries.filter((item) => item.job_id === entry.job_id);
    return {
      ...entry,
      span_end: slots.reduce((latest, item) => (item.slot_end > latest ? item.slot_end : latest), entry.slot_end),
      span_slots: slots.length,
      entry_ids: slots.map((item) => String(item.id)),
    };
  });
};

// With a link, the named visit; otherwise the one most in need of attention.
const PRIORITY = ['report_due', 'checked_in', 'check_in_open', 'blocked', 'scheduled', 'missed', 'completed', 'auto_closed'];
const pickVisit = (visits, entryId = '', jobId = '') =>
  entryId || jobId
    ? visits.find((visit) => (entryId ? visit.entry_ids.includes(String(entryId)) : String(visit.job_id) === String(jobId)))
    : [...visits].sort((a, b) => {
      const rank = (status) => (PRIORITY.includes(status) ? PRIORITY.indexOf(status) : PRIORITY.length);
      return rank(a.status) - rank(b.status) || String(a.slot_start ?? a.slot_number).localeCompare(String(b.slot_start ?? b.slot_number));
    })[0];
const visitAttendanceType = (visit) => (['checked_in', 'report_due'].includes(visit?.status) ? 'check_out' : 'check_in');
// The server starts or resumes the job on check in, so the roster status alone decides.
const visitCanRecord = (visit) => ['check_in_open', 'checked_in', 'report_due'].includes(visit?.status);

const formatTime = (date) => date.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase();
const formatDateTime = (iso) => new Date(iso).toLocaleString('en-IN', {
  day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

const Title = ({ children }) => (
  <Text style={{ fontSize: typography.title3.fontSize, lineHeight: typography.title3.lineHeight }} className="font-bold text-foreground">{children}</Text>
);
const Big = ({ className = '', ...props }) => <Button size="lg" className={`w-full ${className}`} {...props} />;

const DailyAttendance = ({ openWith = null }) => {
  const toast = useToast();
  const navigation = useNavigation();
  const { colors } = useTheme();
  const jobs = useDashboardStore((state) => state.jobs);
  const bumpAttendanceVersion = useDashboardStore((state) => state.bumpAttendanceVersion);
  const progressPhotos = useProgressPhotos();

  const [expanded, setExpanded] = useState(false);
  const [link, setLink] = useState(null);
  const [selectedVisitId, setSelectedVisitId] = useState(null);
  const [generalType, setGeneralType] = useState('check_in');
  const [stepIndex, setStepIndex] = useState(0);
  const [photoUri, setPhotoUri] = useState(null);
  const [reportData, setReportData] = useState(emptyReport);
  const [reportFile, setReportFile] = useState(null);
  const [notes, setNotes] = useState('');
  const [done, setDone] = useState(null);
  const [todayRoster, setTodayRoster] = useState([]);
  const [locating, setLocating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [denied, setDenied] = useState(null);
  const [locationError, setLocationError] = useState('');
  const [records, setRecords] = useState([]);
  const [missingReports, setMissingReports] = useState([]);
  const [loadingRecords, setLoadingRecords] = useState(true);
  const [loadingRoster, setLoadingRoster] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMoreRecords, setHasMoreRecords] = useState(false);
  const [showAllRecords, setShowAllRecords] = useState(false);
  const [recordsError, setRecordsError] = useState('');
  const [rosterError, setRosterError] = useState('');
  const [formError, setFormError] = useState('');
  const [notConfirmed, setNotConfirmed] = useState(false);
  const [fieldErrors, setFieldErrors] = useState({});
  const [sundayError, setSundayError] = useState('');
  const [sundayBlocked, setSundayBlocked] = useState(false);
  const [sundayModalVisible, setSundayModalVisible] = useState(false);
  const [sundayRequests, setSundayRequests] = useState([]);
  const [requestDate, setRequestDate] = useState(nextSundayISO());
  const [requestDateError, setRequestDateError] = useState('');
  const [sundayRequest, setSundayRequest] = useState(null);
  const [sundayReason, setSundayReason] = useState('');
  const [sundaySubmitting, setSundaySubmitting] = useState(false);

  const fetchSundayRequests = useCallback(async () => {
    try {
      const requests = (await dashboardApi.getSundayRequests()) || [];
      const today = requests.find((request) => request.request_date === todayISO()) || null;
      setSundayRequests(requests);
      setSundayError('');
      setSundayRequest(today);
      if (new Date().getDay() === 0) setSundayBlocked(!today || today.status !== 'approved');
    } catch (error) {
      setSundayError(getApiErrorMessage(error));
    }
  }, []);

  const fetchRecords = useCallback(async (offset = 0) => {
    const loadingNextPage = offset > 0;
    if (loadingNextPage) setLoadingMore(true);
    else {
      setLoadingRecords(true);
      setRecordsError('');
    }
    try {
      const data = await dashboardApi.getAttendance(offset, 50);
      const nextRecords = data.records || [];
      setRecords((current) => loadingNextPage ? [...current, ...nextRecords] : nextRecords);
      setHasMoreRecords(nextRecords.length === 50);
      setMissingReports(data.missing_reports || []);
    } catch (error) {
      const message = getApiErrorMessage(error);
      if (!loadingNextPage) setRecordsError(message);
      else toast.error(message);
    } finally {
      if (loadingNextPage) setLoadingMore(false);
      else setLoadingRecords(false);
    }
  }, [toast]);

  const fetchRoster = useCallback(async () => {
    setLoadingRoster(true);
    try {
      const data = await dashboardApi.getRoster({ dateFrom: todayISO(), dateTo: todayISO() });
      setTodayRoster(data.entries || []);
      setRosterError('');
    } catch (error) {
      setRosterError(getApiErrorMessage(error));
    } finally {
      setLoadingRoster(false);
    }
  }, []);

  useEffect(() => {
    fetchRecords();
    fetchRoster();
  }, [fetchRecords, fetchRoster]);

  useEffect(() => {
    if (new Date().getDay() === 0) fetchSundayRequests();
  }, [fetchSundayRequests]);

  const resetFlow = () => {
    setPhotoUri(null);
    setReportFile(null);
    setReportData(emptyReport());
    setNotes('');
    progressPhotos.reset();
    setStepIndex(0);
    setFormError('');
    setNotConfirmed(false);
    setLocationError('');
    setDenied(null);
    setFieldErrors({});
  };

  // Arriving from the Today card: open, and go straight to the visit it named.
  useEffect(() => {
    if (!openWith) return;
    resetFlow();
    setDone(null);
    setSelectedVisitId(null);
    setLink(openWith);
    setExpanded(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openWith]);

  const visits = useMemo(() => collapseRosterVisits(todayRoster), [todayRoster]);
  const hasLink = Boolean(link);
  const suggestedEntry = pickVisit(visits, link?.rosterEntryId, link?.jobId);
  // With a link, or exactly one visit today, there is nothing to choose.
  const autoChosen = hasLink || visits.length === 1;
  const rosterEntryId = selectedVisitId ?? (autoChosen ? String(suggestedEntry?.id || '') : null);
  const choosing = rosterEntryId === null && !loadingRoster;
  const selectedEntry = visits.find((entry) => String(entry.id) === rosterEntryId);
  const requestedVisitMissing = !selectedEntry && (Boolean(rosterEntryId) || (hasLink && !loadingRoster && !suggestedEntry && selectedVisitId === null));
  const visitBlocked = (selectedEntry && !visitCanRecord(selectedEntry)) || requestedVisitMissing;
  const attendanceType = selectedEntry ? visitAttendanceType(selectedEntry) : generalType;
  const reportLabel = checkOutReportLabel(selectedEntry?.job?.type);
  const inlineReport = Boolean(selectedEntry) && filesDailyInstallationReport(selectedEntry.job?.type);
  // Check-in is a selfie; check-out photographs the site.
  const selfie = attendanceType === 'check_in';
  // The report is optional, and a check-out without a job has none to file.
  const sendingReport = attendanceType === 'check_out' && Boolean(selectedEntry)
    && (inlineReport ? hasAccomplishment(reportData) : Boolean(reportFile));
  const steps = attendanceType === 'check_out' && selectedEntry ? ['photo', 'report', 'location'] : ['photo', 'location'];
  const step = steps[stepIndex];
  const jobId = selectedEntry ? String(selectedEntry.job_id) : '';
  // The server needs a location label; the job already knows it, so nobody types it.
  const manualLocation = selectedEntry?.job?.service_location || selectedEntry?.job?.customer_city || selectedEntry?.job?.name || 'On site';
  const verb = attendanceType === 'check_in' ? 'check in' : 'check out';
  const kept = sendingReport ? 'photo and report are' : 'photo is';

  const choose = (id, type) => {
    resetFlow();
    if (type) setGeneralType(type);
    setSelectedVisitId(id);
  };

  const handleCapturePhoto = async () => {
    const { status } = await ImagePicker.requestCameraPermissionsAsync();
    if (status !== 'granted') {
      setDenied('camera');
      return;
    }
    setDenied(null);
    const result = await ImagePicker.launchCameraAsync({
      mediaTypes: ['images'], quality: 0.65, allowsEditing: false, exif: false,
      // ponytail: a hint; a few Android camera apps open the back camera anyway.
      cameraType: selfie ? ImagePicker.CameraType.front : ImagePicker.CameraType.back,
    });
    if (result.canceled || !result.assets?.[0]?.uri) return;
    const uri = await compressImageUri(result.assets[0].uri);
    if ((fileSizeBytes(uri) ?? 0) > MAX_ATTENDANCE_PHOTO_BYTES) {
      setFieldErrors({ photo: 'That photo is too big. Take the photo again.' });
      return;
    }
    setFieldErrors({});
    setPhotoUri(uri);
  };

  const handlePickReport = async () => {
    const result = await DocumentPicker.getDocumentAsync({
      type: [
        'image/jpeg',
        'image/png',
        'application/pdf',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ],
      copyToCacheDirectory: true,
    });
    if (result.canceled) return;
    // An uploaded report is often a photo of a paper form — compress it like any other image.
    const file = await compressPickedImage(result.assets?.[0]);
    if ((file?.size ?? fileSizeBytes(file?.uri) ?? 0) > MAX_REPORT_FILE_BYTES) {
      setReportFile(null);
      setFieldErrors({ report_file: 'That file is too big. Choose a file under 10 MB.' });
      return;
    }
    setFieldErrors({});
    setReportFile(file || null);
  };

  const next = () => {
    if (step === 'photo' && !photoUri) return setFieldErrors({ photo: selfie ? 'Take a selfie to continue.' : 'Take a photo of the site to continue.' });
    // Photos only go out inside a filled report; say so rather than dropping them.
    if (step === 'report' && inlineReport && progressPhotos.photos.length && !hasAccomplishment(reportData)) {
      return setFieldErrors({ report_data: 'Write what you finished today, or remove the photos.' });
    }
    setFieldErrors({});
    setStepIndex((index) => index + 1);
  };

  const handleSubmit = async () => {
    if (submitting || locating) return;
    setFormError('');
    setLocationError('');
    setDenied(null);
    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status !== 'granted') {
      setDenied('location');
      return;
    }
    setLocating(true);
    let loc;
    try {
      loc = await getAttendanceLocation();
    } catch {
      setLocationError(LOCATION_FAILED);
      return;
    } finally {
      setLocating(false);
    }

    setSubmitting(true);
    const startedAt = Date.now();
    const finish = (result) => {
      // Sunday: filed for approval instead of recorded.
      if (result?.status === 'pending_approval') {
        setSundayReason('');
        setSundayBlocked(true);
        fetchSundayRequests();
        setDone({ kind: 'pending', message: result.message });
      } else {
        setDone({ kind: attendanceType, time: new Date(), warning: result?.warning, withReport: sendingReport });
      }
      resetFlow();
      fetchRecords();
      fetchRoster();
      // Tell the Today card its roster state is stale.
      bumpAttendanceVersion();
    };
    try {
      finish(await dashboardApi.recordAttendance({
        jobId,
        rosterEntryId,
        latitude: loc.coords.latitude,
        longitude: loc.coords.longitude,
        manualLocation,
        photoUri,
        attendanceType,
        reportFile: sendingReport && !inlineReport ? reportFile : null,
        reportData: sendingReport && inlineReport ? normalizeReport(reportData) : undefined,
        progressPhotos: sendingReport && inlineReport ? progressPhotos.photos : [],
        sundayReason: sundayReason.trim() || undefined,
        notes: notes.trim() || undefined,
      }));
    } catch (err) {
      // No status means the answer never reached us (patchy network): it may still have been saved.
      if (!err.status) {
        try {
          const data = await dashboardApi.getAttendance(0, 50);
          const latest = data.records || [];
          setRecords(latest);
          setMissingReports(data.missing_reports || []);
          const saved = latest.some((record) => record.attendance_type === attendanceType
            && (record.job_id || null) === (jobId ? Number(jobId) : null)
            && new Date(record.recorded_at).getTime() >= startedAt - SENT_LOOKBACK_MS);
          if (saved) {
            finish(undefined);
            return;
          }
        } catch {
          // Could not check either: fall through to the not-confirmed message.
        }
        setNotConfirmed(true);
        return;
      }
      // 409 covers a request already waiting on your supervisor, 403 a rejected one.
      if ((err.status === 403 || err.status === 409) && /sunday/i.test(err.message || '')) {
        setSundayBlocked(true);
        await fetchSundayRequests();
      }
      setFormError(getApiErrorMessage(err));
      setFieldErrors(getApiFieldErrors(err));
    } finally {
      setSubmitting(false);
    }
  };

  const submitSundayRequest = async (isModal = false) => {
    if (isModal && !isValidISODate(requestDate)) {
      setRequestDateError('Enter a valid date as YYYY-MM-DD, e.g. 2026-10-25');
      return;
    }
    const selectedDate = isModal ? requestDate : todayISO();
    setSundaySubmitting(true);
    try {
      const created = await dashboardApi.createSundayRequest({ requestDate: selectedDate, reason: sundayReason });
      setSundayRequests((current) => [created, ...current.filter((request) => request.id !== created.id)]);
      if (selectedDate === todayISO()) {
        setSundayRequest(created);
        setSundayBlocked(created.status !== 'approved');
      }
      setSundayReason('');
      toast.success('Request sent for approval');
    } catch (err) {
      toast.error(getApiErrorMessage(err));
    } finally {
      setSundaySubmitting(false);
    }
  };

  const backToHome = () => {
    setDone(null);
    setLink(null);
    setSelectedVisitId(null);
    setExpanded(false);
  };

  const selectedSundayRequest = sundayRequests.find((request) => request.request_date === requestDate);

  const sundayPanel = sundayBlocked ? (
    <View className="gap-3 rounded-xl border border-destructive/40 p-4">
      <Text className="text-base font-semibold text-destructive">Sunday work needs approval</Text>
      {sundayRequest ? (
        <Text className="text-base text-muted-foreground">
          {sundayRequest.status === 'pending' ? 'Your request for today is waiting for approval.' : `Your request for today was ${sundayRequest.status}.`}
        </Text>
      ) : (
        <>
          <Text className="text-base text-muted-foreground">Send a request for today. Your supervisor will review it.</Text>
          <TextInput
            accessibilityLabel="Reason"
            value={sundayReason}
            onChangeText={setSundayReason}
            placeholder="Reason (optional)"
            placeholderTextColor={colors.textMuted}
            maxLength={500}
            className="h-12 rounded-xl border border-border bg-background px-3 text-base text-foreground"
          />
          <Big disabled={sundaySubmitting} onPress={() => submitSundayRequest(false)}>
            <Text>{sundaySubmitting ? 'Sending…' : 'Ask to work today'}</Text>
          </Big>
        </>
      )}
    </View>
  ) : null;

  // ---- screens ----
  let body;
  if (done) {
    body = (
      <View className="items-center gap-4" accessibilityRole="summary">
        <Ionicons name="checkmark-circle" size={64} color={colors.success} />
        <Text style={{ fontSize: typography.title2.fontSize, lineHeight: typography.title2.lineHeight }} className="text-center font-bold text-foreground">
          {done.kind === 'pending' ? 'Request sent' : `You are checked ${done.kind === 'check_in' ? 'in' : 'out'} at ${formatTime(done.time)}`}
        </Text>
        <Text className="text-center text-base text-muted-foreground">
          {done.kind === 'pending' ? (done.message || 'Your photo and location were saved. Your supervisor will approve it.') : done.withReport ? 'Your report was sent.' : 'Your photo and location were saved.'}
        </Text>
        {done.warning ? <Notice tone="warning" title="Please check" message={done.warning} /> : null}
        <Big onPress={backToHome}><Text>Back to home</Text></Big>
      </View>
    );
  } else if (loadingRoster && visits.length === 0) {
    body = <Loader text="Loading today's work" />;
  } else if (rosterError && visits.length === 0) {
    body = (
      <View className="gap-3">
        <Notice tone="danger" title="Your schedule did not load" message={rosterError} />
        <Big onPress={fetchRoster}><Text>Try again</Text></Big>
      </View>
    );
  } else if (choosing) {
    body = (
      <View className="gap-3">
        <Title>{visits.length ? 'Which job are you at?' : 'No job on your schedule today'}</Title>
        {visits.map((entry) => (
          <Button key={entry.id} variant="outline" onPress={() => choose(String(entry.id))} className="h-auto min-h-12 w-full flex-col items-start gap-1 py-3">
            <Text className="font-semibold text-foreground">{entry.job.name}</Text>
            <View className="flex-row flex-wrap items-center gap-2">
              <Text className="text-sm font-normal text-muted-foreground">{entry.span_slots > 1 ? 'First to last visit' : 'Visit'} {entry.slot_start}–{entry.span_end}</Text>
              <StatusBadge label={ROSTER_STATUS_LABEL[entry.status] || entry.status} />
            </View>
          </Button>
        ))}
        <Text className="pt-2 text-base text-muted-foreground">Not for a job?</Text>
        <Big variant="secondary" onPress={() => choose('', 'check_in')}><Text>Check in without a job</Text></Big>
        <Big variant="secondary" onPress={() => choose('', 'check_out')}><Text>Check out without a job</Text></Big>
      </View>
    );
  } else if (visitBlocked) {
    body = (
      <View className="gap-3" accessibilityRole="summary">
        <Title>{`You cannot ${verb} yet`}</Title>
        <Text className="text-base text-foreground">
          {requestedVisitMissing ? 'This job is not on your schedule for today. Ask your supervisor.'
            : selectedEntry.status === 'blocked' ? 'You cannot check in to this job yet. Ask your supervisor.'
            : selectedEntry.status === 'scheduled' ? `Check in opens at ${selectedEntry.slot_start}.`
            : ['completed', 'auto_closed'].includes(selectedEntry.status) ? 'This job is done for today. There is nothing more to do.'
            : 'Check in is closed for this job. Ask your supervisor.'}
        </Text>
        {selectedEntry ? <Big variant="outline" onPress={() => navigation.navigate(ROUTES.JOB_DETAIL, { id: selectedEntry.job_id })}><Text>Open this job</Text></Big> : null}
        <Big variant="secondary" onPress={fetchRoster}><Text>Try again</Text></Big>
        <Big variant="ghost" onPress={backToHome}><Text>Back to home</Text></Big>
      </View>
    );
  } else {
    const title = {
      photo: selfie ? 'Take a selfie' : 'Take a photo of the site before you leave',
      report: inlineReport ? 'Tell us about today’s work (optional)' : `Add your ${reportLabel} (optional)`,
      location: 'Allow location so we know you are on site',
    }[step];
    const last = step === 'location';
    const busy = locating || submitting;
    body = (
      <View className="gap-5">
        <View className="gap-2">
          <Text className="text-sm font-semibold text-muted-foreground">
            Step {stepIndex + 1} of {steps.length}{selectedEntry ? ` · ${selectedEntry.job.name}` : ''}
          </Text>
          <View className="h-2 rounded-full bg-surface-alt" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <View className="h-2 rounded-full bg-primary" style={{ width: `${((stepIndex + 1) / steps.length) * 100}%` }} />
          </View>
          <Title>{title}</Title>
        </View>

        {step === 'photo' ? (
          <View className="gap-3">
            {photoUri ? (
              <>
                <Image source={{ uri: photoUri }} accessibilityLabel={selfie ? 'Your selfie' : 'Your site photo'} className="h-64 w-full rounded-xl border border-border" resizeMode="cover" />
                <Big variant="outline" onPress={handleCapturePhoto}><Ionicons name="camera-outline" size={20} color={colors.primary} /><Text>{selfie ? 'Retake selfie' : 'Retake photo'}</Text></Big>
              </>
            ) : (
              <Button variant="outline" onPress={handleCapturePhoto} className="h-40 w-full flex-col rounded-xl border-2 border-dashed">
                <Ionicons name="camera-outline" size={40} color={colors.primary} />
                <Text>{selfie ? 'Open front camera' : 'Open camera'}</Text>
              </Button>
            )}
            {denied === 'camera' ? (
              <>
                <Notice tone="danger" title="Camera is off" message={DENIED_HELP.camera} />
                <Big variant="secondary" onPress={() => Linking.openSettings()}><Text>Open settings</Text></Big>
              </>
            ) : null}
            {fieldErrors.photo ? <Notice tone="danger" title="Photo problem" message={fieldErrors.photo} /> : null}
          </View>
        ) : null}

        {step === 'report' ? <Text className="text-base text-muted-foreground">You can skip this and check out.</Text> : null}
        {step === 'report' && inlineReport ? (
          <View className="gap-5">
            <DailyReportForm reportData={reportData} setReportData={setReportData} progressPhotos={progressPhotos.photos} onPickPhotos={progressPhotos.pick} onRemovePhoto={progressPhotos.remove} />
            {fieldErrors.report_data ? <Notice tone="danger" title="Report problem" message={fieldErrors.report_data} /> : null}
          </View>
        ) : null}

        {step === 'report' && !inlineReport ? (
          <View className="gap-3">
            <Text className="text-base text-muted-foreground">Choose the filled report: PDF, photo or Word file, up to 10 MB.</Text>
            <Big variant="outline" onPress={handlePickReport} accessibilityLabel={`Choose ${reportLabel}`}>
              <Ionicons name="document-attach-outline" size={20} color={colors.primary} />
              <Text>{reportFile ? 'Choose a different file' : `Choose ${reportLabel}`}</Text>
            </Big>
            {reportFile ? <Text className="text-base text-success">Chosen: {reportFile.name}</Text> : null}
            {fieldErrors.report_file ? <Notice tone="danger" title="File problem" message={fieldErrors.report_file} /> : null}
          </View>
        ) : null}

        {last ? (
          <View className="gap-3">
            <Text nativeID="attendance-notes-label" className="text-base font-semibold text-foreground">Notes (optional)</Text>
            <TextInput
              accessibilityLabelledBy="attendance-notes-label"
              value={notes}
              onChangeText={setNotes}
              placeholder="Anything your supervisor should know"
              placeholderTextColor={colors.textMuted}
              maxLength={MAX_NOTES}
              multiline
              textAlignVertical="top"
              className="min-h-24 rounded-xl border border-border bg-background px-3 py-3 text-base text-foreground"
            />
            <Text className="text-base text-muted-foreground">Your phone will ask to share your location. Tap Allow. Your {kept} ready.</Text>
            {denied === 'location' ? (
              <>
                <Notice tone="danger" title="Location is off" message={DENIED_HELP.location} />
                <Big variant="secondary" onPress={() => Linking.openSettings()}><Text>Open settings</Text></Big>
              </>
            ) : null}
            {locationError ? <Notice tone="danger" title="Location not found" message={locationError} /> : null}
            {notConfirmed ? <Notice tone="warning" title="Not confirmed" message={NOT_CONFIRMED} /> : null}
            {formError ? <Notice tone="danger" title="Not sent" message={`${formError} Your ${kept} still here. Tap Try again.`} /> : null}
          </View>
        ) : null}

        {sundayPanel}

        {last ? (
          <Big loading={busy} onPress={handleSubmit}>
            {busy ? <Text>{locating ? 'Finding your location…' : 'Sending…'}</Text>
              : <><Ionicons name="location-outline" size={18} color={colors.primaryForeground} /><Text>{denied || locationError || formError ? 'Try again' : `Allow location and ${verb}`}</Text></>}
          </Big>
        ) : (
          step === 'photo' && !photoUri
            ? <Big onPress={handleCapturePhoto}><Ionicons name="camera-outline" size={20} color={colors.primaryForeground} /><Text>{selfie ? 'Take selfie' : 'Take photo'}</Text></Big>
            : <Big onPress={next}><Text>{step === 'report' && !sendingReport ? 'Skip' : 'Next'}</Text></Big>
        )}
        {stepIndex > 0 && !busy ? (
          <Big variant="ghost" onPress={() => { setFieldErrors({}); setStepIndex(stepIndex - 1); }}><Text>Back</Text></Big>
        ) : null}
      </View>
    );
  }

  const showHistory = done || choosing || visitBlocked || notConfirmed || (rosterError && visits.length === 0);

  return (
    <Card padded={false} className="overflow-hidden bg-surface">
      <Button
        variant="ghost"
        onPress={() => setExpanded((e) => !e)}
        accessibilityRole="button"
        accessibilityLabel="Check in or check out"
        accessibilityState={{ expanded }}
        className="h-auto w-full flex-row justify-between rounded-none p-4"
      >
        <View className="flex-row items-center gap-3 flex-1">
          <View className="w-9 h-9 rounded-xl bg-primary-light items-center justify-center">
            <Ionicons name="finger-print-outline" size={18} color={colors.primary} />
          </View>
          <View className="flex-1">
            <Text style={{ fontSize: typography.callout.fontSize, lineHeight: typography.callout.lineHeight }} className="font-bold text-foreground">Check in or check out</Text>
            <Text className="text-sm text-muted-foreground">{expanded ? 'Tap to close' : 'Tap to start'}</Text>
          </View>
        </View>
        <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={20} color={colors.textMuted} />
      </Button>

      {expanded ? (
      <>
      <View className="gap-5 px-5 pb-5">
        {rosterError && visits.length > 0 ? <Notice tone="warning" title="Schedule may be old" message="Your schedule could not refresh. Showing the last saved schedule." /> : null}
        {sundayError ? <Notice tone="warning" title="Sunday work requests did not load" message={sundayError} /> : null}
        {body}

        {showHistory ? (
          <View className="gap-3">
            <Title>Your recent check-ins</Title>
            {missingReports.length > 0 ? (
              <Notice tone="danger" title="Report missing" message={missingReports.map((item) => `${item.job_id ? (jobs.find((job) => job.id === item.job_id)?.name || `job ${item.job_id}`) : 'no-job day'} (${item.attendance_date})`).join(', ')} />
            ) : null}
            {loadingRecords ? (
              <Loader text="Loading your check-ins" />
            ) : recordsError && records.length === 0 ? (
              <View className="gap-3">
                <Notice tone="danger" title="Your check-ins did not load" message={recordsError} />
                <Big variant="secondary" onPress={() => fetchRecords(0)}><Text>Try again</Text></Big>
              </View>
            ) : records.length === 0 ? (
              <Text className="text-base text-muted-foreground">No check-ins yet.</Text>
            ) : (
              <View className="gap-2">
                {recordsError ? <Notice tone="warning" title="Showing saved check-ins" message="The latest ones did not load." /> : null}
                {(showAllRecords ? records : records.slice(0, INITIAL_VISIBLE_RECORDS)).map((r) => (
                  <Card key={r.id} className="gap-1 bg-background p-3">
                    <Text className="text-base font-semibold text-foreground">{r.attendance_type === 'check_out' ? 'Checked out' : 'Checked in'} · {formatDateTime(r.recorded_at)}</Text>
                    <Text className="text-base text-muted-foreground">{r.job_id ? (jobs.find((job) => job.id === r.job_id)?.name || `Job ${r.job_id}`) : 'No job'}</Text>
                    {r.report_status === 'submitted_late' ? <Text className="text-base font-semibold text-destructive">Report sent late</Text> : null}
                    {r.report_document_url ? (
                      <Button variant="link" className="h-auto self-start px-0" onPress={() => Linking.openURL(r.report_document_url)}>
                        <Text>View report</Text>
                      </Button>
                    ) : null}
                  </Card>
                ))}
                {records.length > INITIAL_VISIBLE_RECORDS ? (
                  <Big variant="outline" onPress={() => setShowAllRecords((current) => !current)}>
                    <Text>{showAllRecords ? `Show latest ${INITIAL_VISIBLE_RECORDS} only` : `Show all (${records.length})`}</Text>
                  </Big>
                ) : null}
                {showAllRecords && hasMoreRecords ? (
                  <Big variant="outline" loading={loadingMore} onPress={() => fetchRecords(records.length)}>
                    <Text>{loadingMore ? 'Loading…' : 'Show 50 more'}</Text>
                  </Big>
                ) : null}
              </View>
            )}
            <Big
              variant="outline"
              onPress={() => {
                setRequestDate(nextSundayISO());
                setRequestDateError('');
                fetchSundayRequests();
                setSundayModalVisible(true);
              }}
            >
              <Text>Sunday work requests</Text>
            </Big>
          </View>
        ) : null}
      </View>
      <Modal
        visible={sundayModalVisible}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setSundayModalVisible(false)}
      >
        <View className="flex-1 bg-background pt-12 px-5">
          <View className="flex-row items-center justify-between mb-5">
            <Text className="text-lg font-bold text-foreground">Sunday work requests</Text>
            <IconButton icon="close" label="Close Sunday requests" onPress={() => setSundayModalVisible(false)} />
          </View>
          <ScrollView className="flex-1">
            {sundayError ? (
              <View className="gap-2 mb-4">
                <Notice tone="danger" title="Your requests did not load" message={sundayError} />
                <Button variant="outline" size="sm" className="self-start" onPress={fetchSundayRequests}>
                  <Text>Try again</Text>
                </Button>
              </View>
            ) : null}
            <View className="gap-2 mb-6">
              <Text className="text-sm font-semibold text-foreground">Date (YYYY-MM-DD)</Text>
              <View className="flex-row gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="flex-1"
                  onPress={() => { setRequestDate(upcomingSundayISO(0)); setRequestDateError(''); }}
                >
                  <Text>This Sunday</Text>
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="flex-1"
                  onPress={() => { setRequestDate(upcomingSundayISO(1)); setRequestDateError(''); }}
                >
                  <Text>Next Sunday</Text>
                </Button>
              </View>
              <TextInput
                value={requestDate}
                onChangeText={(value) => { setRequestDate(value); setRequestDateError(''); }}
                onBlur={() => setRequestDateError(isValidISODate(requestDate) ? '' : 'Enter a valid date as YYYY-MM-DD, e.g. 2026-10-25')}
                placeholder="YYYY-MM-DD"
                placeholderTextColor={colors.textMuted}
                keyboardType="numbers-and-punctuation"
                maxLength={10}
                className="h-12 rounded-lg border border-border p-2.5 text-foreground"
              />
              {requestDateError ? (
                <Text accessibilityRole="alert" className="text-xs text-destructive">{requestDateError}</Text>
              ) : null}
              {selectedSundayRequest ? (
                <Text className="text-sm text-muted-foreground">
                  A request for this date is already {selectedSundayRequest.status}.
                </Text>
              ) : (
                <>
                  <TextInput
                    value={sundayReason}
                    onChangeText={setSundayReason}
                    placeholder="Reason (optional)"
                    placeholderTextColor={colors.textMuted}
                    maxLength={500}
                    className="h-12 rounded-lg border border-border p-2.5 text-foreground"
                  />
                  <Button disabled={sundaySubmitting} onPress={() => submitSundayRequest(true)}>
                    <Text>{sundaySubmitting ? 'Sending...' : 'Ask to work this day'}</Text>
                  </Button>
                </>
              )}
            </View>

            <Text className="text-sm font-semibold text-foreground mb-3">Earlier requests</Text>
            {sundayRequests.length === 0 ? (
              <Text className="text-sm text-muted-foreground">No requests yet.</Text>
            ) : (
              <View className="gap-3 pb-8">
                {sundayRequests.map((req) => (
                  <Card key={req.id} className="gap-1 p-3">
                    <View className="flex-row items-center justify-between">
                      <Text className="text-sm font-semibold text-foreground">{req.request_date}</Text>
                      <StatusBadge label={req.status} tone={req.status === 'approved' ? 'success' : req.status === 'rejected' ? 'danger' : 'warning'} />
                    </View>
                    {req.reason ? <Text className="text-xs text-muted-foreground mt-1">Reason: {req.reason}</Text> : null}
                    {req.review_notes ? <Text className="text-xs text-muted-foreground mt-1">Notes: {req.review_notes}</Text> : null}
                  </Card>
                ))}
              </View>
            )}
          </ScrollView>
        </View>
      </Modal>
      </>
      ) : null}
    </Card>
  );
};

export default DailyAttendance;
