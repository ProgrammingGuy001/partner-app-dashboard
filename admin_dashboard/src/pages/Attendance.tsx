import React, { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { attendanceAPI, authAPI, devAPI, sundayWorkRequestAPI } from '@/api/services';
import {
  useAttendance,
  useMyAdminAttendance,
  useAllAdminAttendance,
  useMarkAdminAttendance,
} from '@/hooks/useAttendance';
import { StatusBadge, type Status } from '@/components/StatusBadge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import {
  IconCalendarCheck,
  IconAlertCircle,
  IconCamera,
  IconCameraRotate,
  IconDownload,
  IconMapPin,
  IconRefresh,
  IconSearch,
  IconTrash,
  IconUser,
  IconX,
} from '@tabler/icons-react';
import type {
  AdminAttendanceRecord,
  DailyAttendance,
} from '@/api/services';
import { toast } from 'sonner';
import {Label} from '@/components/ui/label';
import { getApiErrorMessage } from '@/lib/apiError';
import { captureVideoFrame } from '@/lib/image';

function formatDate(iso: string) {
  return new Date(iso).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDateOnly(iso: string) {
  return new Date(iso).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function formatCoordinates(record: Pick<AdminAttendanceRecord | DailyAttendance, 'latitude' | 'longitude'>) {
  if (record.latitude == null || record.longitude == null) return null;
  return `${record.latitude.toFixed(6)}, ${record.longitude.toFixed(6)}`;
}

function googleMapsUrl(record: Pick<AdminAttendanceRecord | DailyAttendance, 'latitude' | 'longitude'>) {
  if (record.latitude == null || record.longitude == null) return null;
  return `https://www.google.com/maps?q=${record.latitude},${record.longitude}`;
}

function CoordinateLink({
  record,
}: Readonly<{
  record: Pick<AdminAttendanceRecord | DailyAttendance, 'latitude' | 'longitude'>;
}>) {
  const coordinates = formatCoordinates(record);
  const url = googleMapsUrl(record);
  if (!coordinates || !url) return null;

  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="text-xs text-primary underline-offset-2 hover:underline"
    >
      {coordinates}
    </a>
  );
}

function DeleteAttendanceButton({
  subjectType,
  recordId,
  label,
}: Readonly<{
  subjectType: 'ip' | 'admin';
  recordId: number;
  label: string;
}>) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const deleteMutation = useMutation({
    mutationFn: () => devAPI.deleteAttendance(subjectType, recordId, reason.trim()),
    onSuccess: () => {
      toast.success('Attendance deleted');
      setOpen(false);
      setReason('');
      queryClient.invalidateQueries({ queryKey: ['admin-attendance'] });
      queryClient.invalidateQueries({ queryKey: ['ip-attendance'] });
      queryClient.invalidateQueries({ queryKey: ['dev', 'audit-log'] });
    },
    onError: (error) => toast.error(getApiErrorMessage(error, 'Failed to delete attendance')),
  });

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="text-destructive hover:text-destructive"
        onClick={() => setOpen(true)}
        aria-label={`Delete attendance for ${label}`}
      >
        <IconTrash className="h-4 w-4" />
      </Button>
      <Dialog open={open} onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen && !deleteMutation.isPending) setReason('');
      }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete attendance?</DialogTitle>
            <DialogDescription>
              This removes the attendance for {label}. The reason and deleted record are retained in the Dev audit log.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor={`delete-attendance-reason-${subjectType}-${recordId}`}>Reason</Label>
            <Textarea
              id={`delete-attendance-reason-${subjectType}-${recordId}`}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={500}
              rows={3}
              placeholder="Why this attendance must be deleted"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={deleteMutation.isPending}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => deleteMutation.mutate()}
              disabled={reason.trim().length < 3 || deleteMutation.isPending}
            >
              {deleteMutation.isPending ? 'Deleting...' : 'Delete attendance'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function formatDistance(meters: number) {
  return meters >= 1000 ? `${(meters / 1000).toFixed(2)} km` : `${Math.round(meters)} m`;
}

/** null within_geofence means the site had no map pin, which is not the same as "outside". */
function GeofenceBadge({
  record,
}: Readonly<{
  record: Pick<AdminAttendanceRecord | DailyAttendance, 'within_geofence' | 'distance_meters'>;
}>) {
  if (record.within_geofence == null) {
    return <span className="text-xs italic text-muted-foreground">No geofence</span>;
  }
  const distance = record.distance_meters == null ? null : formatDistance(record.distance_meters);
  return (
    <StatusBadge status={record.within_geofence ? 'success' : 'danger'} className="text-xs">
      {record.within_geofence ? 'Inside' : 'Outside'}
      {distance ? ` · ${distance}` : ''}
    </StatusBadge>
  );
}


function AttendanceTable({
  records,
  showAdmin,
  canDelete = false,
}: Readonly<{
  records: AdminAttendanceRecord[];
  showAdmin: boolean;
  canDelete?: boolean;
}>) {
  if (records.length === 0) {
    return (
      <div className="p-8 text-center text-muted-foreground text-sm">No attendance records found.</div>
    );
  }
  return (
    <>
      <div className="divide-y md:hidden">
        {records.map((r, idx) => (
          <AdminAttendanceCard
            key={r.id} record={r} index={idx} showAdmin={showAdmin} canDelete={canDelete}
          />
        ))}
      </div>
      <div className="hidden overflow-x-auto md:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">#</TableHead>
              {showAdmin && <TableHead>Admin</TableHead>}
              <TableHead>Date & Time</TableHead>
              <TableHead>Location</TableHead>
              <TableHead>Photo</TableHead>
              <TableHead>Notes</TableHead>
              {canDelete && <TableHead className="w-20 text-right">Actions</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {records.map((r, idx) => (
              <TableRow key={r.id}>
                <TableCell className="text-muted-foreground text-sm">{idx + 1}</TableCell>
                {showAdmin && (
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <div className="h-7 w-7 rounded-full bg-primary/10 flex items-center justify-center">
                        <IconUser className="h-3.5 w-3.5 text-primary" />
                      </div>
                      <span className="text-sm font-medium">{r.admin_email}</span>
                    </div>
                  </TableCell>
                )}
                <TableCell>
                  <div className="text-sm font-medium">{formatDateOnly(r.marked_at)}</div>
                  <div className="text-xs text-muted-foreground">{formatDate(r.marked_at)}</div>
                </TableCell>
                <TableCell className="text-sm text-muted-foreground">
                  {r.manual_location || formatCoordinates(r) ? (
                    <div className="flex items-start gap-1.5 text-foreground">
                      <IconMapPin className="h-3.5 w-3.5 text-muted-foreground mt-0.5" />
                      <div>
                        {r.manual_location && <div>{r.manual_location}</div>}
                        {formatCoordinates(r) && (
                          <CoordinateLink record={r} />
                        )}
                        {r.matched_job_name && (
                          <div className="text-xs text-muted-foreground">
                            Nearest site: {r.matched_job_name}
                          </div>
                        )}
                        <div className="mt-1">
                          <GeofenceBadge record={r} />
                        </div>
                      </div>
                    </div>
                  ) : (
                    <span className="italic">—</span>
                  )}
                </TableCell>
                <TableCell>
                  {r.photo_url ? (
                    <a href={r.photo_url} target="_blank" rel="noreferrer" className="inline-block">
                      <img
                        src={r.photo_url}
                        alt="Attendance"
                        className="h-12 w-16 rounded border object-cover"
                      />
                    </a>
                  ) : (
                    <span className="text-sm text-muted-foreground italic">—</span>
                  )}
                </TableCell>
                <TableCell className="text-sm text-muted-foreground">
                  {r.notes || <span className="italic">—</span>}
                </TableCell>
                {canDelete && (
                  <TableCell className="text-right">
                    <DeleteAttendanceButton subjectType="admin" recordId={r.id} label={r.admin_email} />
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </>
  );
}

function AdminAttendanceCard({
  record,
  index,
  showAdmin,
  canDelete,
}: Readonly<{
  record: AdminAttendanceRecord;
  index: number;
  showAdmin: boolean;
  canDelete: boolean;
}>) {
  return (
    <article className="p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold">{formatDateOnly(record.marked_at)}</p>
          <p className="text-xs text-muted-foreground">{formatDate(record.marked_at)}</p>
        </div>
        <div className="flex items-center gap-1">
          <Badge variant="outline">#{index + 1}</Badge>
          {canDelete && (
            <DeleteAttendanceButton subjectType="admin" recordId={record.id} label={record.admin_email} />
          )}
        </div>
      </div>

      {showAdmin && (
        <div className="mt-3 flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-full bg-primary/10">
            <IconUser className="h-3.5 w-3.5 text-primary" />
          </div>
          <span className="min-w-0 truncate text-sm font-medium">{record.admin_email}</span>
        </div>
      )}

      <div className="mt-3 flex items-start gap-2 text-sm">
        <IconMapPin className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0">
          {record.manual_location ? <p className="break-words">{record.manual_location}</p> : null}
          {formatCoordinates(record) ? <CoordinateLink record={record} /> : null}
          {!record.manual_location && !formatCoordinates(record) ? (
            <p className="italic text-muted-foreground">No location</p>
          ) : null}
          {record.matched_job_name ? (
            <p className="text-xs text-muted-foreground">Nearest site: {record.matched_job_name}</p>
          ) : null}
          <div className="mt-1">
            <GeofenceBadge record={record} />
          </div>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-[5rem_1fr] gap-3">
        {record.photo_url ? (
          <a href={record.photo_url} target="_blank" rel="noreferrer" className="block">
            <img src={record.photo_url} alt="Attendance" className="h-16 w-20 rounded border object-cover" />
          </a>
        ) : (
          <div className="flex h-16 w-20 items-center justify-center rounded border text-xs italic text-muted-foreground">No photo</div>
        )}
        <div className="min-w-0 text-sm text-muted-foreground">
          <p className="text-xs font-medium uppercase tracking-wide">Notes</p>
          <p className="mt-1 break-words">{record.notes || <span className="italic">No notes</span>}</p>
        </div>
      </div>
    </article>
  );
}

function IPAttendanceTable({
  records,
  phoneToName,
  canDelete = false,
}: Readonly<{
  records: DailyAttendance[];
  phoneToName?: Map<string, string>;
  canDelete?: boolean;
}>) {
  if (records.length === 0) {
    return (
      <div className="p-8 text-center text-muted-foreground text-sm">No IP attendance records found.</div>
    );
  }

  return (
    <>
    <div className="divide-y md:hidden">
      {records.map((r, idx) => (
        <IPAttendanceCard
          key={r.id} record={r} index={idx} phoneToName={phoneToName} canDelete={canDelete}
        />
      ))}
    </div>
    <div className="hidden overflow-x-auto md:block">
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="w-10">#</TableHead>
          <TableHead>IP</TableHead>
          <TableHead>Job</TableHead>
          <TableHead>Type</TableHead>
          <TableHead>Date & Time</TableHead>
          <TableHead>Location</TableHead>
          <TableHead>Photo & Report</TableHead>
          {canDelete && <TableHead className="w-20 text-right">Actions</TableHead>}
        </TableRow>
      </TableHeader>
      <TableBody>
        {records.map((r, idx) => (
          <TableRow key={r.id}>
            <TableCell className="text-muted-foreground text-sm">{idx + 1}</TableCell>
            <TableCell>
              <div className="flex items-center gap-2">
                <div className="h-7 w-7 rounded-full bg-primary/10 flex items-center justify-center">
                  <IconUser className="h-3.5 w-3.5 text-primary" />
                </div>
                <div className="flex flex-col">
                  <span className="text-sm font-medium">{phoneToName?.get(r.phone) || r.phone}</span>
                  {phoneToName?.get(r.phone) && <span className="text-xs text-muted-foreground">{r.phone}</span>}
                </div>
              </div>
            </TableCell>
            <TableCell className="text-sm text-muted-foreground">
              {r.job_name || (r.job_id ? `Job #${r.job_id}` : 'Independent')}
            </TableCell>
            <TableCell>
              <Badge variant="outline">{r.attendance_type === 'check_out' ? 'Check Out' : 'Check In'}</Badge>
            </TableCell>
            <TableCell>
              <div className="text-sm font-medium">{formatDateOnly(r.recorded_at)}</div>
              <div className="text-xs text-muted-foreground">{formatDate(r.recorded_at)}</div>
            </TableCell>
            <TableCell className="text-sm text-muted-foreground">
              {r.manual_location || formatCoordinates(r) ? (
                <div className="flex items-start gap-1.5 text-foreground">
                  <IconMapPin className="h-3.5 w-3.5 text-muted-foreground mt-0.5" />
                  <div>
                    {r.manual_location && <div>{r.manual_location}</div>}
                    {formatCoordinates(r) && (
                      <CoordinateLink record={r} />
                    )}
                    <div className="mt-1">
                      <GeofenceBadge record={r} />
                    </div>
                  </div>
                </div>
              ) : (
                <span className="italic">—</span>
              )}
            </TableCell>
            <TableCell>
              {r.photo_url ? (
                <a href={r.photo_url} target="_blank" rel="noreferrer" className="inline-block">
                  <img
                    src={r.photo_url}
                    alt="IP attendance"
                    className="h-12 w-16 rounded border object-cover"
                  />
                </a>
              ) : (
                <span className="text-sm text-muted-foreground italic">—</span>
              )}
              {r.report_document_url ? (
                <a href={r.report_document_url} download target="_blank" rel="noreferrer" className="ml-2 text-xs font-medium text-primary underline">
                  Download report
                </a>
              ) : null}
              <ReportStatusBadge status={r.report_status} />
            </TableCell>
            {canDelete && (
              <TableCell className="text-right">
                <DeleteAttendanceButton
                  subjectType="ip"
                  recordId={r.id}
                  label={phoneToName?.get(r.phone) || r.phone}
                />
              </TableCell>
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
    </div>
    </>
  );
}

/** An auto clock-out is the system closing an abandoned day, not a submitted report. */
function ReportStatusBadge({ status }: Readonly<{ status: DailyAttendance['report_status'] }>) {
  if (status === 'auto_closed') {
    return <Badge variant="secondary" className="ml-2">Auto clock-out — no report</Badge>;
  }
  if (status === 'submitted_late') {
    return <Badge variant="destructive" className="ml-2">Submitted late</Badge>;
  }
  return null;
}

function IPAttendanceCard({
  record,
  index,
  phoneToName,
  canDelete,
}: Readonly<{
  record: DailyAttendance;
  index: number;
  phoneToName?: Map<string, string>;
  canDelete: boolean;
}>) {
  const displayName = phoneToName?.get(record.phone) || record.phone;
  return (
    <article className="p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{displayName}</p>
          {phoneToName?.get(record.phone) && <p className="text-xs text-muted-foreground">{record.phone}</p>}
          <p className="mt-1 text-xs text-muted-foreground">
            {record.job_name || (record.job_id ? `Job #${record.job_id}` : 'Independent')}
          </p>
        </div>
        <div className="flex items-center gap-1">
          <Badge variant="outline">#{index + 1}</Badge>
          {canDelete && (
            <DeleteAttendanceButton subjectType="ip" recordId={record.id} label={displayName} />
          )}
        </div>
      </div>
      <Badge variant="outline" className="mt-2">{record.attendance_type === 'check_out' ? 'Check Out' : 'Check In'}</Badge>

      <div className="mt-3 text-sm">
        <p className="font-medium">{formatDateOnly(record.recorded_at)}</p>
        <p className="text-xs text-muted-foreground">{formatDate(record.recorded_at)}</p>
      </div>

      <div className="mt-3 flex items-start gap-2 text-sm">
        <IconMapPin className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0">
          {record.manual_location ? <p className="break-words">{record.manual_location}</p> : null}
          {formatCoordinates(record) ? <CoordinateLink record={record} /> : null}
          {!record.manual_location && !formatCoordinates(record) ? (
            <p className="italic text-muted-foreground">No location</p>
          ) : null}
          <div className="mt-1">
            <GeofenceBadge record={record} />
          </div>
        </div>
      </div>

      <div className="mt-3">
        {record.photo_url ? (
          <a href={record.photo_url} target="_blank" rel="noreferrer" className="inline-block">
            <img src={record.photo_url} alt="IP attendance" className="h-16 w-20 rounded border object-cover" />
          </a>
        ) : (
          <span className="text-sm italic text-muted-foreground">No photo</span>
        )}
      </div>
      {record.report_document_url ? (
        <a href={record.report_document_url} download target="_blank" rel="noreferrer" className="mt-2 inline-block text-sm font-medium text-primary underline">
          Download Daily Installation Report
        </a>
      ) : null}
      <ReportStatusBadge status={record.report_status} />
    </article>
  );
}

const MarkAttendanceDialog: React.FC<{
  open: boolean;
  onClose: () => void;
}> = ({ open, onClose }) => {
  const [notes, setNotes] = useState('');
  const [manualLocation, setManualLocation] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [openingCamera, setOpeningCamera] = useState(false);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [locating, setLocating] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const markMutation = useMarkAdminAttendance();

  function stopCameraStream() {
    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = null;
  }

  useEffect(() => () => stopCameraStream(), []);

  useEffect(() => {
    return () => {
      if (photoPreview) URL.revokeObjectURL(photoPreview);
    };
  }, [photoPreview]);

  async function startCamera(facing: 'environment' | 'user') {
    if (!navigator.mediaDevices?.getUserMedia) {
      toast.error('Camera is not supported in this browser');
      return;
    }

    setOpeningCamera(true);
    try {
      stopCameraStream();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: facing } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraOpen(true);
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play();
        }
      });
    } catch {
      toast.error('Unable to access camera. Please allow camera permission.');
    } finally {
      setOpeningCamera(false);
    }
  }

  async function openCamera() {
    await startCamera(facingMode);
  }

  async function flipCamera() {
    const newFacing = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(newFacing);
    await startCamera(newFacing);
  }

  async function capturePhoto() {
    const video = videoRef.current;
    if (!video) return;

    const file = await captureVideoFrame(video, `admin-attendance-${Date.now()}.jpg`);
    if (!file) {
      toast.error('Failed to capture photo. Please try again.');
      return;
    }

    setPhoto(file);
    setPhotoPreview(URL.createObjectURL(file));
    setCameraOpen(false);
    stopCameraStream();
  }

  function removePhoto() {
    setPhoto(null);
    setPhotoPreview(null);
  }

  function closeCamera() {
    setCameraOpen(false);
    stopCameraStream();
  }

  function handleClose() {
    closeCamera();
    onClose();
  }

  async function handleMark() {
    if (!photo) {
      toast.error('Photo is required for attendance');
      return;
    }

    if (!manualLocation.trim()) {
      toast.error('Manual location is required for attendance');
      return;
    }

    if (!navigator.geolocation) {
      toast.error('Location is not supported in this browser');
      return;
    }

    setLocating(true);
    let latitude: number;
    let longitude: number;
    const readPosition = (options: PositionOptions) =>
      new Promise<GeolocationPosition>((resolve, reject) =>
        navigator.geolocation.getCurrentPosition(resolve, reject, options),
      );
    try {
      // GPS-only fixes time out indoors; fall back to network location unless permission was denied.
      const position = await readPosition({ timeout: 10000, enableHighAccuracy: true, maximumAge: 60000 })
        .catch((err: GeolocationPositionError) => {
          if (err.code === err.PERMISSION_DENIED) throw err;
          return readPosition({ timeout: 15000, enableHighAccuracy: false, maximumAge: 120000 });
        });
      latitude = position.coords.latitude;
      longitude = position.coords.longitude;
    } catch (err) {
      toast.error((err as GeolocationPositionError)?.code === 1
        ? 'Location access is blocked for this site. Allow it in browser site settings and try again.'
        : 'Could not get your location. Turn on device location (GPS) and try again.');
      return;
    } finally {
      setLocating(false);
    }

    markMutation.mutate({
      latitude,
      longitude,
      notes: notes.trim() || undefined,
      manual_location: manualLocation.trim(),
      photo,
    }, {
      onSuccess: () => {
        setNotes('');
        setManualLocation('');
        setPhoto(null);
        setPhotoPreview(null);
        onClose();
      },
    });
  }

  return (
    <Dialog open={open} onOpenChange={v => !v && handleClose()}>
      <DialogContent className="flex max-h-[calc(100svh-1rem)] flex-col sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Mark Attendance</DialogTitle>
          <DialogDescription>
            Record a check-in or check-out with a site photo and location.
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          <p className="text-sm text-muted-foreground">
            Recording attendance for <strong>{new Date().toDateString()}</strong>
          </p>
          <div className="space-y-1">
            <Label className="text-xs font-medium text-muted-foreground">Camera photo</Label>
            {photoPreview ? (
              <div className="space-y-2">
                <div className="relative overflow-hidden rounded-lg border bg-muted">
                  <img src={photoPreview} alt="Attendance capture" className="h-56 w-full object-cover" />
                  <Button
                    type="button"
                    size="icon"
                    variant="secondary"
                    className="absolute right-2 top-2 h-8 w-8"
                    onClick={removePhoto}
                    aria-label="Remove photo"
                  >
                    <IconX className="h-4 w-4" />
                  </Button>
                </div>
                <Button type="button" variant="outline" size="sm" onClick={openCamera}>
                  <IconCamera className="h-4 w-4 mr-2" />
                  Retake from camera
                </Button>
              </div>
            ) : (
              <Button
                type="button"
                variant="outline"
                className="h-28 w-full border-dashed"
                onClick={openCamera}
                disabled={openingCamera}
              >
                <IconCamera className="h-5 w-5 mr-2" />
                {openingCamera ? 'Opening camera...' : 'Open camera'}
              </Button>
            )}
            {cameraOpen && (
              <div className="mt-3 space-y-3">
                <div className="relative">
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    className="h-48 sm:h-64 w-full rounded-lg border bg-black object-cover"
                  />
                  <Button
                    type="button"
                    size="icon"
                    variant="secondary"
                    className="absolute top-2 right-2 h-8 w-8 bg-black/60 hover:bg-black/80 text-white border-0"
                    onClick={flipCamera}
                    disabled={openingCamera}
                    title={facingMode === 'environment' ? 'Switch to front camera' : 'Switch to back camera'}
                    aria-label={facingMode === 'environment' ? 'Switch to front camera' : 'Switch to back camera'}
                  >
                    <IconCameraRotate className="h-4 w-4" />
                  </Button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Button type="button" onClick={capturePhoto}>
                    Capture
                  </Button>
                  <Button type="button" variant="outline" onClick={closeCamera}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              Gallery upload is disabled; attendance photos must be captured from the camera.
            </p>
          </div>
          <div className="space-y-1">
            <Label className="text-xs font-medium text-muted-foreground">Location <span className="text-destructive">*</span></Label>
            <Input
              placeholder="Office, client site, branch, or area"
              value={manualLocation}
              onChange={e => setManualLocation(e.target.value)}
              maxLength={255}
              required
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs font-medium text-muted-foreground">Notes (optional)</Label>
            <Textarea
              placeholder="Add a note..."
              value={notes}
              onChange={e => setNotes(e.target.value)}
              rows={3}
            />
          </div>
        </div>
        <DialogFooter className="shrink-0">
          <Button variant="outline" onClick={handleClose}>Cancel</Button>
          <Button onClick={handleMark} disabled={markMutation.isPending || locating || !photo}>
            {locating ? 'Getting location...' : markMutation.isPending ? 'Marking...' : 'Mark Attendance'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/** Downloads both sheets in one workbook; the backend decides what the caller may see. */
const ExportAttendanceButton: React.FC<{ filters?: { date_from?: string; date_to?: string } }> = ({
  filters,
}) => {
  const [exporting, setExporting] = useState(false);

  async function download() {
    setExporting(true);
    try {
      await attendanceAPI.exportXlsx(filters);
    } catch (error) {
      toast.error(getApiErrorMessage(error, 'Failed to export attendance'));
    } finally {
      setExporting(false);
    }
  }

  return (
    <Button variant="outline" size="sm" onClick={download} disabled={exporting}>
      <IconDownload className="h-4 w-4 mr-2" />
      {exporting ? 'Exporting…' : 'Export XLSX'}
    </Button>
  );
};

const ATTENDANCE_PAGE_SIZE = 200;

const AttendancePagination: React.FC<{
  page: number;
  total: number;
  onPageChange: (page: number) => void;
}> = ({ page, total, onPageChange }) => {
  if (total <= ATTENDANCE_PAGE_SIZE) return null;
  const start = total === 0 ? 0 : page * ATTENDANCE_PAGE_SIZE + 1;
  const end = Math.min((page + 1) * ATTENDANCE_PAGE_SIZE, total);
  const hasPrev = page > 0;
  const hasNext = end < total;
  return (
    <div className="flex items-center justify-between border-t px-4 py-3">
      <span className="text-xs text-muted-foreground">Showing {start}–{end} of {total}</span>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" disabled={!hasPrev} onClick={() => onPageChange(page - 1)}>
          Previous
        </Button>
        <Button size="sm" variant="outline" disabled={!hasNext} onClick={() => onPageChange(page + 1)}>
          Next
        </Button>
      </div>
    </div>
  );
};

const SUNDAY_REQUEST_STATUS_META: Record<string, { status: Status; label: string }> = {
  pending: { status: 'warning', label: 'Pending' },
  approved: { status: 'success', label: 'Approved' },
  rejected: { status: 'danger', label: 'Rejected' },
};

const getErrorDetail = getApiErrorMessage;

/** Next Sunday in YYYY-MM-DD, so the date field defaults to something the API accepts. */
function nextSundayISO(): string {
  const d = new Date();
  d.setDate(d.getDate() + ((7 - d.getDay()) % 7 || 7));
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

// IPs submit from the mobile app, supervisors from the button below; this panel is for
// visibility and superadmin approval — so working a Sunday always leaves a record.
const SundayRequestsPanel: React.FC<{ canReview: boolean }> = ({ canReview }) => {
  const qc = useQueryClient();
  const [requestOpen, setRequestOpen] = useState(false);
  const [requestDate, setRequestDate] = useState(nextSundayISO);
  const [requestReason, setRequestReason] = useState('');
  const requestIsSunday = Boolean(requestDate)
    && new Date(`${requestDate}T00:00:00`).getDay() === 0;
  const { data: requests = [], isLoading } = useQuery({
    queryKey: ['sunday-work-requests'],
    queryFn: () => sundayWorkRequestAPI.list(),
  });

  const createMutation = useMutation({
    mutationFn: () => sundayWorkRequestAPI.create({
      request_date: requestDate,
      reason: requestReason.trim() || undefined,
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sunday-work-requests'] });
      toast.success('Sunday work request submitted for superadmin approval');
      setRequestOpen(false);
      setRequestReason('');
    },
    onError: (err: unknown) => toast.error(getErrorDetail(err, 'Failed to submit request')),
  });

  const approveMutation = useMutation({
    mutationFn: (id: number) => sundayWorkRequestAPI.approve(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sunday-work-requests'] });
      toast.success('Sunday work request approved');
    },
    onError: () => toast.error('Failed to approve request'),
  });
  const rejectMutation = useMutation({
    mutationFn: (id: number) => sundayWorkRequestAPI.reject(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sunday-work-requests'] });
      toast.success('Sunday work request rejected');
    },
    onError: () => toast.error('Failed to reject request'),
  });

  const isMutating = approveMutation.isPending || rejectMutation.isPending;

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between pb-2">
        <CardTitle className="text-base">Sunday Work Requests</CardTitle>
        <div className="flex items-center gap-2">
          <Badge variant="secondary">{requests.length} total</Badge>
          {!canReview && (
            <Button size="sm" variant="outline" onClick={() => setRequestOpen(true)}>
              Request Sunday work
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="p-0">
        {isLoading ? (
          <div className="p-8 text-center text-muted-foreground">Loading...</div>
        ) : requests.length === 0 ? (
          <div className="p-8 text-center text-sm text-muted-foreground">No Sunday work requests.</div>
        ) : (
          <div className="divide-y">
            {requests.map((req) => {
              let name: string;
              if (req.requester_type === 'supervisor') {
                name = req.admin?.name || req.admin?.email || `Supervisor #${req.admin_id}`;
              } else if (req.ip_user) {
                name = `${req.ip_user.first_name ?? ''} ${req.ip_user.last_name ?? ''}`.trim() || req.ip_user.phone_number;
              } else {
                name = `IP #${req.ip_user_id}`;
              }
              const meta = SUNDAY_REQUEST_STATUS_META[req.status] ?? { status: 'neutral' as Status, label: req.status };
              return (
                <div key={req.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">
                      {name}
                      <Badge variant="outline" className="ml-2 text-[10px] uppercase">{req.requester_type}</Badge>
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      Requested Sunday {new Date(req.request_date).toLocaleDateString()}
                      {req.reason ? ` · ${req.reason}` : ''}
                    </p>
                    {req.reviewed_at && (
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {meta.label} {new Date(req.reviewed_at).toLocaleDateString()}
                        {req.review_notes ? ` · ${req.review_notes}` : ''}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <StatusBadge status={meta.status}>{meta.label.toUpperCase()}</StatusBadge>
                    {canReview && req.status === 'pending' && (
                      <>
                        <Button size="sm" disabled={isMutating} onClick={() => approveMutation.mutate(req.id)}>
                          Approve
                        </Button>
                        <Button size="sm" variant="destructive" disabled={isMutating} onClick={() => rejectMutation.mutate(req.id)}>
                          Reject
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>

      <Dialog open={requestOpen} onOpenChange={setRequestOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Request Sunday work</DialogTitle>
            <DialogDescription>
              Ask a superadmin to approve attendance on a Sunday.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="sunday-date">Sunday</Label>
              <Input
                id="sunday-date"
                type="date"
                value={requestDate}
                onChange={(e) => setRequestDate(e.target.value)}
              />
              {requestDate && !requestIsSunday && (
                <p className="text-xs text-destructive">Select a Sunday.</p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sunday-reason">Reason</Label>
              <Textarea
                id="sunday-reason"
                value={requestReason}
                onChange={(e) => setRequestReason(e.target.value)}
                placeholder="Why is Sunday work needed?"
                maxLength={500}
              />
            </div>
            <p className="text-xs text-muted-foreground">A superadmin must approve this request.</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRequestOpen(false)}>Cancel</Button>
            <Button disabled={!requestIsSunday || createMutation.isPending} onClick={() => createMutation.mutate()}>
              {createMutation.isPending ? 'Submitting...' : 'Submit request'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
};

const AdminView: React.FC = () => {
  const [showMarkDialog, setShowMarkDialog] = useState(false);
  const [activeTab, setActiveTab] = useState<'my' | 'ip' | 'sunday'>('my');
  const [ipPage, setIpPage] = useState(0);
  const { data, isLoading, refetch } = useMyAdminAttendance({ limit: 50 });
  const {
    data: ipData,
    isLoading: ipLoading,
    refetch: refetchIPAttendance,
  } = useAttendance({ limit: ATTENDANCE_PAGE_SIZE, skip: ipPage * ATTENDANCE_PAGE_SIZE });
  const records = data?.records ?? [];
  const total = data?.total ?? 0;
  const ipRecords = ipData?.records ?? [];
  const ipTotal = ipData?.total ?? 0;
  const ipCompletionSummary = ipData?.completion_summary ?? [];
  const missingReports = ipData?.missing_reports ?? [];

  const phoneToName = new Map(ipCompletionSummary.map(s => [s.phone, s.name]));

  function refreshAll() {
    void refetch();
    void refetchIPAttendance();
  }

  const todayStr = new Date().toDateString();
  const markedToday = records.some(
    r => new Date(r.marked_at).toDateString() === todayStr
  );

  return (
    <div className="flex flex-col gap-5 sm:gap-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Attendance</h1>
          <p className="text-muted-foreground text-sm mt-1">Mark and view attendance records</p>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <Button variant="outline" size="sm" onClick={refreshAll}>
            <IconRefresh className="h-4 w-4 mr-2" />
            Refresh
          </Button>
          <ExportAttendanceButton />
          <Button onClick={() => setShowMarkDialog(true)}>
            <IconCalendarCheck className="h-4 w-4 mr-2" />
            Mark Attendance
          </Button>
        </div>
      </div>

      {/* Today status */}
      <Card className={markedToday ? 'border-success/30 bg-success/10' : 'border-warning/30 bg-warning/10'}>
        <CardContent className="pt-4 pb-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <div className={`h-10 w-10 rounded-full flex items-center justify-center ${markedToday ? 'bg-success/20' : 'bg-warning/20'}`}>
              <IconCalendarCheck className={`h-5 w-5 ${markedToday ? 'text-success' : 'text-warning'}`} />
            </div>
            <div>
              <div className="font-semibold text-sm">
                {markedToday ? 'Attendance marked for today' : 'Not yet marked for today'}
              </div>
              <div className="text-xs text-muted-foreground">{new Date().toDateString()}</div>
            </div>
            {!markedToday && (
              <Button size="sm" className="sm:ml-auto" onClick={() => setShowMarkDialog(true)}>
                Mark Now
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Toggle */}
      <div className="flex rounded-lg border p-1 w-fit gap-1">
        <Button
          size="sm"
          variant={activeTab === 'my' ? 'default' : 'ghost'}
          onClick={() => setActiveTab('my')}
        >
          My Records
          <Badge variant="secondary" className="ml-2 h-5 px-1.5 text-xs">{total}</Badge>
        </Button>
        <Button
          size="sm"
          variant={activeTab === 'ip' ? 'default' : 'ghost'}
          onClick={() => setActiveTab('ip')}
        >
          IP Records
          <Badge variant="secondary" className="ml-2 h-5 px-1.5 text-xs">{ipTotal}</Badge>
        </Button>
        <Button
          size="sm"
          variant={activeTab === 'sunday' ? 'default' : 'ghost'}
          onClick={() => setActiveTab('sunday')}
        >
          Sunday Requests
        </Button>
      </div>

      {activeTab === 'sunday' && <SundayRequestsPanel canReview={false} />}

      {activeTab === 'my' && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-base">My Attendance History</CardTitle>
            <Badge variant="secondary">{total} records</Badge>
          </CardHeader>
          <CardContent className="p-0">
            {isLoading ? (
              <div className="p-8 text-center text-muted-foreground">Loading...</div>
            ) : (
              <AttendanceTable records={records} showAdmin={false} />
            )}
          </CardContent>
        </Card>
      )}

      {activeTab === 'ip' && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-base">Assigned IP Records</CardTitle>
            <Badge variant="secondary">{ipTotal} total</Badge>
          </CardHeader>
          <CardContent className="p-0">
            {missingReports.length > 0 && (
              <Alert variant="destructive" className="m-4 w-auto">
                <IconAlertCircle className="h-4 w-4" />
                <AlertDescription>
                  <strong>{missingReports.length} daily report{missingReports.length === 1 ? '' : 's'} missing:</strong>{' '}
                  {missingReports.map((item) => `${item.job_name || `Job ${item.job_id}`} · ${item.phone} · ${item.attendance_date}`).join('; ')}
                </AlertDescription>
              </Alert>
            )}
            {ipLoading ? (
              <div className="p-8 text-center text-muted-foreground">Loading...</div>
            ) : (
              <>
                <IPAttendanceTable records={ipRecords} phoneToName={phoneToName} />
                <AttendancePagination page={ipPage} total={ipTotal} onPageChange={setIpPage} />
              </>
            )}
          </CardContent>
        </Card>
      )}

      <MarkAttendanceDialog open={showMarkDialog} onClose={() => setShowMarkDialog(false)} />
    </div>
  );
};

const SuperAdminView: React.FC<{ canDelete: boolean }> = ({ canDelete }) => {
  const [activeTab, setActiveTab] = useState<'admin' | 'ip' | 'sunday'>('admin');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [timeFrom, setTimeFrom] = useState('');
  const [timeTo, setTimeTo] = useState('');
  const [appliedFilters, setAppliedFilters] = useState<{
    date_from?: string;
    date_to?: string;
    time_from?: string;
    time_to?: string;
  }>({});
  const [adminPage, setAdminPage] = useState(0);
  const [ipPage, setIpPage] = useState(0);

  const {
    data: adminData,
    isLoading: adminLoading,
    refetch: refetchAdminAttendance,
  } = useAllAdminAttendance({
    limit: ATTENDANCE_PAGE_SIZE,
    skip: adminPage * ATTENDANCE_PAGE_SIZE,
    ...appliedFilters,
  });
  const {
    data: ipData,
    isLoading: ipLoading,
    refetch: refetchIPAttendance,
  } = useAttendance({
    limit: ATTENDANCE_PAGE_SIZE,
    skip: ipPage * ATTENDANCE_PAGE_SIZE,
    ...appliedFilters,
  });

  const adminRecords = adminData?.records ?? [];
  const adminTotal = adminData?.total ?? 0;
  const ipRecords = ipData?.records ?? [];
  const ipTotal = ipData?.total ?? 0;
  const ipCompletionSummary = ipData?.completion_summary ?? [];

  const phoneToName = new Map(ipCompletionSummary.map(s => [s.phone, s.name]));

  function applyFilters() {
    setAdminPage(0);
    setIpPage(0);
    setAppliedFilters({
      date_from: dateFrom || undefined,
      date_to: dateTo || undefined,
      time_from: timeFrom || undefined,
      time_to: timeTo || undefined,
    });
  }

  function clearFilters() {
    setDateFrom('');
    setDateTo('');
    setTimeFrom('');
    setTimeTo('');
    setAdminPage(0);
    setIpPage(0);
    setAppliedFilters({});
  }

  function refreshAll() {
    void refetchAdminAttendance();
    void refetchIPAttendance();
  }

  const hasFilters = Object.values(appliedFilters).some(Boolean);

  return (
    <div className="flex flex-col gap-5 sm:gap-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Attendance</h1>
          <p className="text-muted-foreground text-sm mt-1">Admin and IP attendance records</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={refreshAll}>
            <IconRefresh className="h-4 w-4 mr-2" />
            Refresh
          </Button>
          <ExportAttendanceButton filters={appliedFilters} />
        </div>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="pt-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-end">
            <div className="flex flex-col gap-1">
              <Label className="text-xs text-muted-foreground font-medium">From date</Label>
              <Input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} className="w-full lg:w-40" />
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-xs text-muted-foreground font-medium">To date</Label>
              <Input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} className="w-full lg:w-40" />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="attendance-time-from">From time (IST)</Label>
              <Input id="attendance-time-from" type="time" value={timeFrom} onChange={e => setTimeFrom(e.target.value)} />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="attendance-time-to">To time (IST)</Label>
              <Input id="attendance-time-to" type="time" value={timeTo} onChange={e => setTimeTo(e.target.value)} />
            </div>
            <Button onClick={applyFilters} size="sm" className="w-full lg:w-auto">
              <IconSearch className="h-4 w-4 mr-2" />
              Filter
            </Button>
            {hasFilters && (
              <Button variant="ghost" size="sm" onClick={clearFilters} className="w-full lg:w-auto">
                Clear
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Toggle */}
      <div className="flex rounded-lg border p-1 w-fit gap-1">
        <Button
          size="sm"
          variant={activeTab === 'admin' ? 'default' : 'ghost'}
          onClick={() => setActiveTab('admin')}
        >
          Admin Records
          <Badge variant="secondary" className="ml-2 h-5 px-1.5 text-xs">{adminTotal}</Badge>
        </Button>
        <Button
          size="sm"
          variant={activeTab === 'ip' ? 'default' : 'ghost'}
          onClick={() => setActiveTab('ip')}
        >
          IP Records
          <Badge variant="secondary" className="ml-2 h-5 px-1.5 text-xs">{ipTotal}</Badge>
        </Button>
        <Button
          size="sm"
          variant={activeTab === 'sunday' ? 'default' : 'ghost'}
          onClick={() => setActiveTab('sunday')}
        >
          Sunday Requests
        </Button>
      </div>

      {activeTab === 'sunday' && <SundayRequestsPanel canReview />}

      {activeTab === 'admin' && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-base">Admin Records</CardTitle>
            <div className="flex items-center gap-2">
              <Badge variant="secondary">{adminTotal} total</Badge>
              {hasFilters && <Badge variant="outline">Filtered</Badge>}
            </div>
          </CardHeader>
          <CardContent className="p-0">
            {adminLoading ? (
              <div className="p-8 text-center text-muted-foreground">Loading...</div>
            ) : (
              <>
                <AttendanceTable records={adminRecords} showAdmin canDelete={canDelete} />
                <AttendancePagination page={adminPage} total={adminTotal} onPageChange={setAdminPage} />
              </>
            )}
          </CardContent>
        </Card>
      )}

      {activeTab === 'ip' && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-base">IP Records</CardTitle>
            <div className="flex items-center gap-2">
              <Badge variant="secondary">{ipTotal} total</Badge>
              {hasFilters && <Badge variant="outline">Filtered</Badge>}
            </div>
          </CardHeader>
          <CardContent className="p-0">
            {ipLoading ? (
              <div className="p-8 text-center text-muted-foreground">Loading...</div>
            ) : (
              <>
                <IPAttendanceTable records={ipRecords} phoneToName={phoneToName} canDelete={canDelete} />
                <AttendancePagination page={ipPage} total={ipTotal} onPageChange={setIpPage} />
              </>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
};

const Attendance: React.FC = () => {
  const { data: userData, isLoading } = useQuery({
    queryKey: ['auth', 'user'],
    queryFn: () => authAPI.getCurrentUser(),
    staleTime: 1000 * 60 * 5,
  });

  if (isLoading) {
    return <div className="p-8 text-center text-muted-foreground">Loading...</div>;
  }

  return (userData?.is_superadmin || userData?.is_dev || userData?.is_city_ops)
    ? <SuperAdminView canDelete={Boolean(userData.is_dev)} />
    : <AdminView />;
};

export default Attendance;
