import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Map, Marker, Source, Layer, type MapRef, type MapLayerMouseEvent, type MarkerDragEvent } from 'react-map-gl/maplibre';
import 'maplibre-gl/dist/maplibre-gl.css';
import { setWorkerUrl } from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { useTheme } from 'next-themes';
import { Input } from '@/components/ui/input';
import { lookupPincode } from '@/lib/geo';
import { Label } from '@/components/ui/label';
import { Link2, Loader2, MapPin, Search, X } from 'lucide-react';
import { jobAPI, type Place } from '@/api/services';

// MapLibre 6 looks for its worker next to its own module; Vite bundles the module but
// never emits the worker, so the production build got index.html back. Point it at the
// asset Vite does emit.
setWorkerUrl(maplibreWorkerUrl);

// OpenFreeMap: free vector tiles, no key, no usage cap. Address search goes through our
// API to Ola Maps (app/services/ola_maps.py), which holds the key and the monthly budget.
const MAP_STYLE = {
  light: 'https://tiles.openfreemap.org/styles/positron',
  dark: 'https://tiles.openfreemap.org/styles/dark',
};

// Centre of India — used until the admin searches or drops a pin.
const DEFAULT_CENTER = { latitude: 22.3511, longitude: 78.6677 };
const DEFAULT_ZOOM = 4;
const PINNED_ZOOM = 16;
const DEFAULT_RADIUS = 100;

export interface LocationValue {
  latitude: number | null;
  longitude: number | null;
  geofenceRadius: number | null;
}

/** Address parts behind a pin. Any field may be missing — the search fills what it knows. */
export interface ResolvedAddress {
  address_line_1?: string;
  address_line_2?: string;
  city?: string;
  state?: string;
  pincode?: string;
}

interface LocationPickerProps {
  value: LocationValue;
  onChange: (value: LocationValue) => void;
  /** Called with the address behind a pin dropped from a pasted Maps link. */
  onAddress?: (address: ResolvedAddress) => void;
  /** The typed address as one line. While no pin is set, it is searched and the pin dropped for them. */
  address?: string;
  /** The site's 6-digit pincode. With no pin, the pin defaults to its centre with a radius covering it. */
  pincode?: string;
}

function toAddress(place: Place): ResolvedAddress {
  const a = place.address;
  return {
    address_line_1: a.address_line_1 || undefined,
    address_line_2: a.address_line_2 || undefined,
    city: a.city || undefined,
    state: a.state || undefined,
    pincode: a.pincode || undefined,
  };
}

async function reverseGeocode(lat: number, lng: number): Promise<ResolvedAddress | null> {
  const place = await jobAPI.reversePlace(lat, lng);
  return place ? toAddress(place) : null;
}

/** The API's explanation when search is unavailable (no key, monthly limit, Ola down). */
function searchErrorText(err: unknown): string {
  const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
  return typeof detail === 'string' ? detail : 'Address search is not working right now. Tap the map instead.';
}

/** WebGL layers cannot read CSS variables, so resolve a theme token to rgb once per theme. */
function tokenColor(token: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  if (!ctx) return value;
  ctx.fillStyle = value;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return `rgb(${r}, ${g}, ${b})`;
}

/** A geofence circle as a polygon: MapLibre has no circle in metres. */
function circlePolygon(lat: number, lng: number, radiusM: number) {
  const points = 64;
  const dLat = radiusM / 111_320;
  const dLng = dLat / Math.cos((lat * Math.PI) / 180);
  const ring = Array.from({ length: points + 1 }, (_, i) => {
    const angle = (i / points) * 2 * Math.PI;
    return [lng + dLng * Math.cos(angle), lat + dLat * Math.sin(angle)];
  });
  return { type: 'Feature' as const, properties: {}, geometry: { type: 'Polygon' as const, coordinates: [ring] } };
}

const LocationPicker: React.FC<LocationPickerProps> = ({ value, onChange, onAddress, address, pincode }) => {
  const { latitude, longitude, geofenceRadius } = value;
  const hasPin = latitude != null && longitude != null;
  const { resolvedTheme } = useTheme();

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Place[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [flyTarget, setFlyTarget] = useState<{ lat: number; lng: number; key: number } | null>(null);
  const [mapUrl, setMapUrl] = useState('');
  const [resolving, setResolving] = useState(false);
  const [urlStatus, setUrlStatus] = useState<{ kind: 'ok' | 'info' | 'error'; text: string } | null>(null);
  const mapRef = useRef<MapRef>(null);
  const searchRef = useRef<HTMLDivElement>(null);
  // The last URL we resolved, so blur-after-Enter doesn't fire a second request.
  const resolvedRef = useRef('');

  const radius = geofenceRadius ?? DEFAULT_RADIUS;
  // True while the pin is the pincode default; a hand-placed pin goes back to the tight radius.
  const [fromPincode, setFromPincode] = useState(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const fenceColor = useMemo(() => tokenColor('--info'), [resolvedTheme]);

  const clearSearch = () => {
    setQuery('');
    setResults([]);
    setSearchError('');
  };

  // Dismiss the suggestion dropdown on outside click or Escape.
  useEffect(() => {
    if (results.length === 0) return;
    const onDown = (e: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
        setResults([]);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setResults([]);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [results.length]);

  // Debounced search. Every miss costs one Ola call against the monthly budget, so wait
  // for a pause in typing; the API caches repeats.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 3) {
      setResults([]);
      setSearchError('');
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const places = await jobAPI.searchPlaces(q);
        if (!cancelled) {
          setResults(places);
          setSearchError(places.length ? '' : 'No matches. Try a nearby landmark, or tap the map.');
        }
      } catch (err) {
        if (!cancelled) {
          setResults([]);
          setSearchError(searchErrorText(err));
        }
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  // Moves the map when a search result or link is used (decoupled from pin drags).
  useEffect(() => {
    const map = mapRef.current;
    if (flyTarget && map) {
      map.flyTo({ center: [flyTarget.lng, flyTarget.lat], zoom: Math.max(map.getZoom(), PINNED_ZOOM) });
    }
  }, [flyTarget]);

  const placePin = useCallback((lat: number, lng: number) => {
    setFromPincode(false);
    onChange({ latitude: lat, longitude: lng, geofenceRadius: fromPincode ? DEFAULT_RADIUS : radius });
  }, [onChange, radius, fromPincode]);

  // Supervisors already have the site open in the Maps app, so the share link is the
  // fastest route to a pin. Short links resolve on the backend — CORS hides the
  // redirect from us — so this is one round trip, not client-side parsing.
  const resolveMapUrl = async (raw: string) => {
    const url = raw.trim();
    if (!url || url === resolvedRef.current) return;
    resolvedRef.current = url;
    setResolving(true);
    setUrlStatus(null);
    try {
      const resolved = await jobAPI.resolveMapUrl(url);
      if (resolved.latitude != null && resolved.longitude != null) {
        placePin(resolved.latitude, resolved.longitude);
        setFlyTarget({ lat: resolved.latitude, lng: resolved.longitude, key: Date.now() });
        setUrlStatus({ kind: 'ok', text: 'Pin dropped from the link — drag it if the site is slightly off.' });
        // Best-effort: the pin is the point of the link, the address is a bonus.
        if (onAddress) {
          reverseGeocode(resolved.latitude, resolved.longitude)
            .then((found) => found && onAddress(found))
            .catch(() => {});
        }
      } else if (resolved.place_name) {
        // The link named a place but carried no pin; hand it to the address search.
        setQuery(resolved.place_name);
        setUrlStatus({
          kind: 'info',
          text: `No coordinates in that link — searching for "${resolved.place_name}". Pick a result or drop the pin.`,
        });
      } else {
        setUrlStatus({ kind: 'error', text: "Couldn't read a location from that link. Drop the pin on the map instead." });
      }
    } catch (err) {
      resolvedRef.current = ''; // let them retry the same URL
      const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
      setUrlStatus({
        kind: 'error',
        text: typeof detail === 'string' ? detail : 'Could not open that link. Drop the pin on the map instead.',
      });
    } finally {
      setResolving(false);
    }
  };

  // A pin dropped or dragged by hand: fill whatever address fields are still empty.
  const dropPin = (lat: number, lng: number) => {
    placePin(lat, lng);
    if (onAddress) reverseGeocode(lat, lng).then((a) => a && onAddress(a)).catch(() => {});
  };

  // No pin yet: an address the admin types is looked up first, for a tight pin. Otherwise
  // the pin defaults to the pincode's centre with a radius covering the whole pincode, so
  // anyone checking in inside that pincode counts as on site. The address the form opened
  // with is never sent for an exact lookup; only its pincode is used.
  const triedAddress = useRef(address?.trim() ?? '');
  const triedPincode = useRef('');
  useEffect(() => {
    const q = address?.trim() ?? '';
    const pin = pincode?.trim() ?? '';
    const typed = q.length >= 8 && q !== triedAddress.current;
    if (hasPin || (!typed && (pin === triedPincode.current || !/^\d{6}$/.test(pin)))) return;
    const timer = setTimeout(async () => {
      triedAddress.current = q;
      triedPincode.current = pin;
      try {
        if (typed) {
          // Search unavailable (no key, monthly limit) falls through to the pincode.
          const hit = (await jobAPI.searchPlaces(q).catch(() => []))[0];
          if (hit) {
            setFromPincode(false);
            onChange({ latitude: hit.lat, longitude: hit.lng, geofenceRadius: DEFAULT_RADIUS });
            setFlyTarget({ lat: hit.lat, lng: hit.lng, key: Date.now() });
            setUrlStatus({ kind: 'info', text: 'Pin dropped from the address. Drag it if the site is slightly off.' });
            return;
          }
        }
        const area = await lookupPincode(pin);
        if (!area) {
          if (typed) setUrlStatus({ kind: 'info', text: 'We could not find this address. Tap the site on the map to drop the pin.' });
          return;
        }
        setFromPincode(true);
        onChange({ latitude: area.lat, longitude: area.lng, geofenceRadius: area.radius });
        setFlyTarget({ lat: area.lat, lng: area.lng, key: Date.now() });
        setUrlStatus({
          kind: 'info',
          text: `Pin set from pincode ${pin}. Check-ins within ${(area.radius / 1000).toFixed(1)} km count as on site. Tap the exact spot for a tighter check.`,
        });
      } catch {
        // Offline or rate limited: the admin can still drop the pin by hand.
      }
    }, 800);
    return () => clearTimeout(timer);
  }, [address, pincode, hasPin, onChange]);

  const handleSelectResult = (place: Place) => {
    placePin(place.lat, place.lng);
    setFlyTarget({ lat: place.lat, lng: place.lng, key: Date.now() });
    setQuery(place.label);
    setResults([]);
    if (onAddress) onAddress(toAddress(place));
  };

  const fence = useMemo(
    () => (hasPin ? circlePolygon(latitude as number, longitude as number, radius) : null),
    [hasPin, latitude, longitude, radius],
  );

  return (
    <div className="space-y-2">
      <Label>Job location (drag the pin to the exact site)</Label>
      <p role="status" className={hasPin ? 'text-sm text-success' : 'text-sm text-warning'}>
        {hasPin
          ? `Pin set. Check-ins within ${radius >= 1000 ? `${(radius / 1000).toFixed(1)} km` : `${radius} m`} of it count as on site.`
          : 'No pin yet. Installers can still check in, but we cannot tell if they are on site.'}
      </p>

      {/* Paste a Google Maps share link — the pin comes straight off it */}
      <div className="relative">
        <Link2 className="absolute left-2 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input
          value={mapUrl}
          onChange={(e) => setMapUrl(e.target.value)}
          onPaste={(e) => {
            // Resolve on paste so nobody has to press Enter afterwards.
            const pasted = e.clipboardData.getData('text');
            if (pasted.trim()) {
              setMapUrl(pasted);
              resolveMapUrl(pasted);
            }
          }}
          onBlur={(e) => resolveMapUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              // The picker lives inside a form; Enter here must not submit the job.
              e.preventDefault();
              resolveMapUrl(mapUrl);
            }
          }}
          placeholder="Paste a Google Maps link (maps.app.goo.gl/… or google.com/maps/…)"
          className="pl-8 pr-8"
        />
        {resolving && (
          <Loader2 className="absolute right-2 top-1/2 -translate-y-1/2 h-4 w-4 animate-spin text-muted-foreground" />
        )}
      </div>
      {urlStatus && (
        <p
          className={
            urlStatus.kind === 'error'
              ? 'text-xs text-destructive'
              : urlStatus.kind === 'ok'
                ? 'text-xs text-success'
                : 'text-xs text-muted-foreground'
          }
        >
          {urlStatus.text}
        </p>
      )}

      {/* Search box — convenience to jump the map near the address */}
      <div className="relative" ref={searchRef}>
        <div className="relative">
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault(); // inside the job form
            }}
            placeholder="Search an address in India to jump the map…"
            aria-describedby={searchError ? 'place-search-error' : undefined}
            className="pl-8 pr-8"
          />
          {searching ? (
            <Loader2 className="absolute right-2 top-1/2 -translate-y-1/2 h-4 w-4 animate-spin text-muted-foreground" />
          ) : (
            (query || results.length > 0) && (
              <button
                type="button"
                onClick={clearSearch}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            )
          )}
        </div>
        {searchError && !searching ? (
          <p id="place-search-error" className="mt-1 text-xs text-muted-foreground">{searchError}</p>
        ) : null}
        {results.length > 0 && (
          <ul className="absolute z-[1000] mt-1 w-full rounded-md border bg-popover text-popover-foreground shadow-md max-h-56 overflow-auto">
            {results.map((place, i) => (
              <li key={`${place.lat},${place.lng},${i}`}>
                <button
                  type="button"
                  onClick={() => handleSelectResult(place)}
                  className="block w-full px-3 py-2 text-left text-sm hover:bg-muted/90"
                >
                  {place.label}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Map with draggable pin — the primary, always-works method */}
      <div className="h-72 w-full overflow-hidden rounded-md border">
        <Map
          ref={mapRef}
          initialViewState={
            hasPin
              ? { latitude: latitude as number, longitude: longitude as number, zoom: PINNED_ZOOM }
              : { ...DEFAULT_CENTER, zoom: DEFAULT_ZOOM }
          }
          mapStyle={resolvedTheme === 'dark' ? MAP_STYLE.dark : MAP_STYLE.light}
          style={{ width: '100%', height: '100%' }}
          // Ctrl/⌘ + scroll to zoom, two fingers to pan: the page still scrolls past the map.
          cooperativeGestures
          onClick={(e: MapLayerMouseEvent) => dropPin(e.lngLat.lat, e.lngLat.lng)}
        >
          {fence && (
            <Source id="geofence" type="geojson" data={fence}>
              <Layer id="geofence-fill" type="fill" paint={{ 'fill-color': fenceColor, 'fill-opacity': 0.15 }} />
              <Layer id="geofence-line" type="line" paint={{ 'line-color': fenceColor, 'line-width': 2 }} />
            </Source>
          )}
          {hasPin && (
            <Marker
              latitude={latitude as number}
              longitude={longitude as number}
              anchor="bottom"
              draggable
              onDragEnd={(e: MarkerDragEvent) => dropPin(e.lngLat.lat, e.lngLat.lng)}
            >
              <MapPin aria-label="Site pin" className="size-9 cursor-grab fill-primary text-primary-foreground drop-shadow-md" />
            </Marker>
          )}
        </Map>
      </div>

      <div className="flex items-center gap-3">
        <div className="space-y-1">
          <Label htmlFor="geofence_radius" className="text-xs">Geofence radius (m)</Label>
          <Input
            id="geofence_radius"
            type="number"
            min={10}
            max={5000}
            value={radius}
            onChange={(e) =>
              onChange({ latitude, longitude, geofenceRadius: Number(e.target.value) || DEFAULT_RADIUS })
            }
            className="w-32"
          />
        </div>
        <p className="text-xs text-muted-foreground self-end pb-2">
          {hasPin
            ? `Pinned at ${(latitude as number).toFixed(6)}, ${(longitude as number).toFixed(6)}`
            : 'Tap the map or search to drop a pin.'}
        </p>
      </div>
    </div>
  );
};

export default LocationPicker;
