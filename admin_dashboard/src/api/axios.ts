import axios from "axios";
import axiosRetry from "axios-retry";
import Cookies from "js-cookie";

// A dev server with no .env talks to the local API, never production.
export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || (import.meta.env.DEV ? "http://localhost:8000" : "https://adminapi.modula.in");


const CSRF_COOKIE_NAMES = ["csrf_token", "csrftoken", "XSRF-TOKEN"];
const MUTATING_METHODS = new Set(["post", "put", "patch", "delete"]);

const getCsrfToken = (): string | undefined => {
  for (const name of CSRF_COOKIE_NAMES) {
    const token = Cookies.get(name);
    if (token) return token;
  }
  return undefined;
};

// Add request timeout
const REQUEST_TIMEOUT = 30000;
let refreshPromise: Promise<unknown> | null = null;

// main.tsx registers what happens when the session cannot be renewed (clear cache, go to sign-in).
let onSessionEnded: (() => void) | null = null;
export const setSessionEndedHandler = (fn: () => void) => { onSessionEnded = fn; };

const axiosInstance = axios.create({
  baseURL: API_BASE_URL,
  timeout: REQUEST_TIMEOUT,
  withCredentials: true, // Send cookies with requests
  headers: {
    "Content-Type": "application/json",
  },
});

// Configure retry logic
axiosRetry(axiosInstance, {
  // React Query also retries reads. Keep transport retries bounded for slow networks.
  retries: 1,
  retryDelay: axiosRetry.exponentialDelay,
  retryCondition: (error) => {
    const method = error.config?.method?.toLowerCase();
    return ["get", "head", "options"].includes(method ?? "") &&
      axiosRetry.isNetworkOrIdempotentRequestError(error);
  },
});

// Request interceptor - Attach CSRF token to state-changing requests.
// Browser authentication uses HttpOnly cookies, not script-readable tokens.
axiosInstance.interceptors.request.use(
  (config) => {
    if (typeof FormData !== "undefined" && config.data instanceof FormData) {
      delete config.headers["Content-Type"];
      delete config.headers["content-type"];
    }

    if (MUTATING_METHODS.has(config.method?.toLowerCase() ?? "")) {
      const csrfToken = getCsrfToken();
      if (csrfToken) {
        config.headers["X-CSRF-Token"] = csrfToken;
      }
    }
    return config;
  },
  (error) => Promise.reject(error),
);

axiosInstance.interceptors.response.use(
  (response) => response,
  async (error) => {
    const { response, config: originalRequest } = error;

    // Attempt a silent token refresh on the first 401, except for auth endpoints
    if (
      response?.status === 401 &&
      originalRequest &&
      !originalRequest._retry &&
      !originalRequest.url?.includes("/auth/login") &&
      !originalRequest.url?.includes("/auth/refresh-token")
    ) {
      originalRequest._retry = true;
      try {
        // The refresh token is an HttpOnly cookie; the response rotates it in place.
        refreshPromise ??= axios.post(`${API_BASE_URL}/auth/refresh-token`, {}, {
          withCredentials: true, timeout: REQUEST_TIMEOUT,
        }).finally(() => { refreshPromise = null; });
        await refreshPromise;
        // Retry the original request with the new cookie
        return axiosInstance(originalRequest);
      } catch (refreshError) {
        // Only a 401/403 from the refresh itself means the session is over. Network
        // and 5xx failures stay errors so the screen can offer "Try again".
        const refreshStatus = axios.isAxiosError(refreshError) ? refreshError.response?.status : undefined;
        if ((refreshStatus === 401 || refreshStatus === 403) && !originalRequest.url?.includes("/auth/me")) onSessionEnded?.();
        return Promise.reject(refreshError);
      }
    }

    throw error;
  },
);

export default axiosInstance;
