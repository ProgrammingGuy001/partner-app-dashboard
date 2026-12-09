import { useEffect, useRef, type ReactNode } from "react";

import type { Place } from "@/api/services";

/** The API's explanation when search is unavailable (no key, monthly limit, Ola down). */
function placeSearchErrorText(error: unknown): string {
  const detail = (error as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
  return typeof detail === "string" ? detail : "Address search is not working right now. Tap the map instead.";
}

/**
 * Wraps an address input with a dropdown of Ola suggestions. Escape or a click outside
 * closes it; the parent decides what picking a place fills in.
 */
export function AddressSuggestions({
  places, error, searched, open, onPick, onClose, children,
}: {
  places: Place[];
  error: unknown;
  searched: boolean;
  open: boolean;
  onPick: (place: Place) => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  const message = error
    ? placeSearchErrorText(error)
    : searched && !places.length
      ? "No matches. Try a nearby landmark, or tap the map."
      : "";
  return (
    <div className="relative" ref={ref}>
      {children}
      {open && message ? <p role="status" className="mt-1 text-xs text-muted-foreground">{message}</p> : null}
      {open && places.length > 0 ? (
        <ul className="absolute z-[1000] mt-1 max-h-56 w-full overflow-auto rounded-md border bg-popover text-popover-foreground shadow-md">
          {places.map((place, i) => (
            <li key={`${place.lat},${place.lng},${i}`}>
              <button
                type="button"
                onClick={() => onPick(place)}
                className="block w-full px-3 py-2 text-left text-sm hover:bg-muted/90 focus-visible:bg-muted/90 focus-visible:outline-none"
              >
                {place.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
