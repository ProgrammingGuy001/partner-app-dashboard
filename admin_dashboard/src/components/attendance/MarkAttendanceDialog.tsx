import React, { useEffect, useRef, useState } from 'react';
import { useMarkAdminAttendance } from '@/hooks/useAttendance';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Camera, SwitchCamera, X } from 'lucide-react';
import { toast } from 'sonner';
import { captureVideoFrame } from '@/lib/image';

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
      toast.error('This browser cannot use the camera. Try Chrome or Safari.');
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
      toast.error('The camera is blocked. Allow camera access in your browser settings, then try again.');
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
      toast.error('The photo did not save. Press Capture again.');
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
      toast.error('Take a photo first, then press Mark attendance.');
      return;
    }

    if (!manualLocation.trim()) {
      toast.error('Type where you are, then press Mark attendance.');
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
          <DialogTitle>Mark my attendance</DialogTitle>
          <DialogDescription>
            Take a photo and say where you are. We also read your phone or computer location.
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          <p className="text-sm text-muted-foreground">
            Marking attendance for <strong>today, {new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}</strong>
          </p>
          <div className="space-y-1">
            <Label className="text-xs font-medium text-muted-foreground">Photo</Label>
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
                    <X className="h-4 w-4" />
                  </Button>
                </div>
                <Button type="button" variant="outline" size="sm" onClick={openCamera}>
                  <Camera className="h-4 w-4 mr-2" />
                  Retake photo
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
                <Camera className="h-5 w-5 mr-2" />
                {openingCamera ? 'Opening camera...' : 'Take photo'}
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
                    className="h-48 sm:h-64 w-full rounded-lg border bg-muted object-cover"
                  />
                  <Button
                    type="button"
                    size="icon"
                    variant="secondary"
                    className="absolute top-2 right-2 h-8 w-8 bg-foreground/60 hover:bg-foreground/80 text-background border-0"
                    onClick={flipCamera}
                    disabled={openingCamera}
                    title={facingMode === 'environment' ? 'Switch to front camera' : 'Switch to back camera'}
                    aria-label={facingMode === 'environment' ? 'Switch to front camera' : 'Switch to back camera'}
                  >
                    <SwitchCamera className="h-4 w-4" />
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
              Photos must be taken with the camera. Choosing a saved photo is not allowed.
            </p>
          </div>
          <div className="space-y-1">
            <Label className="text-xs font-medium text-muted-foreground">Where are you? (required)</Label>
            <Input
              placeholder="For example: office, or the customer's site"
              value={manualLocation}
              onChange={e => setManualLocation(e.target.value)}
              maxLength={255}
              required
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs font-medium text-muted-foreground">Note (optional)</Label>
            <Textarea
              placeholder="Anything your manager should know"
              value={notes}
              onChange={e => setNotes(e.target.value)}
              rows={3}
            />
          </div>
        </div>
        <DialogFooter className="shrink-0">
          <Button variant="outline" onClick={handleClose}>Cancel</Button>
          <Button onClick={handleMark} disabled={markMutation.isPending || locating || !photo}>
            {locating ? 'Getting location...' : markMutation.isPending ? 'Marking...' : 'Mark attendance'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default MarkAttendanceDialog;
