import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { jobAPI } from "@/api/services";

const DEBOUNCE_MS = 500;
const MIN_LENGTH = 4;

/** Lowercase and single-space, so "Koramangala " and "koramangala" are one cache entry. */
const normalise = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Ola address suggestions, spending as few paid calls as possible:
 * - waits for a 500 ms pause in typing and at least 4 characters;
 * - one cache for the whole tab (the job form's address box and the map's search box
 *   share it), kept for the session, so a repeated query never calls again;
 * - never retries: a 503 means "no key" or "monthly limit reached", and a retry
 *   would only spend more of the budget;
 * - cancels the request when the query changes before it returns.
 * The API caches again per server process and enforces the monthly cap.
 */
export function usePlaceSearch(text: string, enabled = true) {
  const [query, setQuery] = useState(() => normalise(text));
  useEffect(() => {
    const timer = setTimeout(() => setQuery(normalise(text)), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text]);

  const active = enabled && query.length >= MIN_LENGTH;
  const result = useQuery({
    queryKey: ["places", query],
    queryFn: ({ signal }) => jobAPI.searchPlaces(query, signal),
    enabled: active,
    staleTime: Infinity,
    gcTime: 24 * 60 * 60 * 1000,
    retry: false,
  });
  // Still typing: the shown results belong to an older query.
  const settling = normalise(text) !== query;
  return {
    places: active ? result.data ?? [] : [],
    searching: active && (settling || result.isFetching),
    error: active && !settling ? result.error : null,
    searched: active && !settling && result.isSuccess,
  };
}
