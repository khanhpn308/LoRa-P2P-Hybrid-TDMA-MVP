import type { ApiError } from "../../types/api.ts";
import type { AuthenticatedBlobResult } from "../../types/spatial.ts";

export class ApiClientError extends Error {
  public status: number;
  public code: string;
  public details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * Resolves the Backend REST API base URL.
 * Defaults to http://localhost:8080 for local development.
 * If accessed via localhost, always targets localhost backend to avoid WSL2 host loopback drops.
 */
export function getApiBaseUrl(): string {
  let backendPort = "8080";
  if (typeof process !== "undefined" && process.env.NEXT_PUBLIC_API_URL) {
    try {
      const parsed = new URL(process.env.NEXT_PUBLIC_API_URL);
      if (parsed.port) {
        backendPort = parsed.port;
      }
    } catch {
      // ignore
    }
  }

  if (typeof window !== "undefined" && window.location && window.location.hostname) {
    if (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1") {
      return `${window.location.protocol || "http:"}//${window.location.hostname}:${backendPort}`;
    }
  }
  if (typeof process !== "undefined" && process.env.NEXT_PUBLIC_API_URL) {
    return process.env.NEXT_PUBLIC_API_URL.replace(/\/+$/, "");
  }
  if (typeof window !== "undefined" && window.location && window.location.hostname) {
    return `${window.location.protocol || "http:"}//${window.location.hostname}:${backendPort}`;
  }
  return `http://localhost:${backendPort}`;
}

/**
 * Retrieves the stored JWT access token from localStorage safely.
 */
export function getStoredToken(): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  return localStorage.getItem("access_token");
}

/**
 * Removes auth session tokens from storage and dispatches logout event.
 */
export function clearAuthSession(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem("access_token");
  localStorage.removeItem("user_role");
  window.dispatchEvent(new CustomEvent("auth:unauthorized"));
}

export interface RequestOptions extends RequestInit {
  skipAuth?: boolean;
  params?: Record<string, string | number | boolean | null | undefined>;
}

/**
 * Standardized HTTP fetch wrapper for Backend Go REST API endpoints.
 * - Injects Authorization: Bearer <token>
 * - Intercepts 401 Unauthorized to trigger auth reset and redirection
 * - Parses and throws ApiClientError on HTTP error status codes
 * - Zero Secret Leakage: never logs token credentials or authorization headers.
 */
export async function apiFetch<T>(
  path: string,
  options: RequestOptions = {}
): Promise<T> {
  const { skipAuth = false, params, ...fetchOptions } = options;
  const baseUrl = getApiBaseUrl();

  let urlPath = path.startsWith("/") ? path : `/${path}`;
  if (params) {
    const searchParams = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) {
        searchParams.append(key, String(value));
      }
    }
    const queryString = searchParams.toString();
    if (queryString) {
      urlPath += (urlPath.includes("?") ? "&" : "?") + queryString;
    }
  }

  const fullUrl = `${baseUrl}${urlPath}`;

  const headers = new Headers(fetchOptions.headers || {});
  if (!headers.has("Accept")) {
    headers.set("Accept", "application/json");
  }

  // Auto-attach Bearer token if not skipped
  if (!skipAuth) {
    const token = getStoredToken();
    if (token && !headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${token}`);
    }
  }

  // Auto-set Content-Type for JSON payloads if body is an object string
  if (fetchOptions.body && typeof fetchOptions.body === "string" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  let response: Response;
  try {
    response = await fetch(fullUrl, {
      ...fetchOptions,
      headers,
    });
  } catch (networkError) {
    throw new ApiClientError(
      0,
      "NETWORK_ERROR",
      networkError instanceof Error ? networkError.message : "Failed to connect to backend server"
    );
  }

  // Handle 401 Unauthorized
  if (response.status === 401) {
    clearAuthSession();
    if (typeof window !== "undefined" && window.location.pathname !== "/login") {
      window.location.href = "/login";
    }
    let errorData: ApiError | null = null;
    try {
      errorData = await response.json();
    } catch {
      // ignore JSON parse error
    }
    throw new ApiClientError(
      401,
      errorData?.code || "UNAUTHORIZED",
      errorData?.message || "Phiên đăng nhập đã hết hạn hoặc không hợp lệ. Vui lòng đăng nhập lại."
    );
  }

  // Handle 403 Forbidden
  if (response.status === 403) {
    let errorData: ApiError | null = null;
    try {
      errorData = await response.json();
    } catch {
      // ignore JSON parse error
    }
    throw new ApiClientError(
      403,
      errorData?.code || "FORBIDDEN",
      errorData?.message || "Bạn không có quyền thực hiện hành động này (Quyền hạn không hợp lệ)."
    );
  }

  // Handle 413 Payload Too Large
  if (response.status === 413) {
    let errorData: ApiError | null = null;
    try {
      errorData = await response.json();
    } catch {
      // ignore JSON parse error
    }
    throw new ApiClientError(
      413,
      errorData?.code || "PAYLOAD_TOO_LARGE",
      errorData?.message || "Tệp hoặc dữ liệu tải lên vượt quá giới hạn dung lượng cho phép của máy chủ.",
      errorData?.details
    );
  }

  // Handle non-2xx responses
  if (!response.ok) {
    let errorData: ApiError | null = null;
    try {
      errorData = await response.json();
    } catch {
      // ignore JSON parse error
    }
    throw new ApiClientError(
      response.status,
      errorData?.code || "HTTP_ERROR",
      errorData?.message || `Request failed with status ${response.status}`,
      errorData?.details
    );
  }

  // 204 No Content
  if (response.status === 204) {
    return {} as T;
  }

  try {
    return await response.json();
  } catch {
    throw new ApiClientError(
      response.status,
      "JSON_PARSE_ERROR",
      "Failed to parse server response as JSON"
    );
  }
}

export interface BlobRequestOptions extends RequestOptions {
  allowedMimePrefixes?: readonly string[];
}

const DEFAULT_ALLOWED_IMAGE_MIMES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

/**
 * Fetches an authenticated binary image asset via Authorization: Bearer <token>
 * and returns a managed blob: objectURL with an idempotent revoke() handle.
 * Never passes JWT tokens in URL query parameters (DEC-R0-10).
 */
export async function fetchAuthenticatedBlobUrl(
  path: string,
  options: BlobRequestOptions = {}
): Promise<AuthenticatedBlobResult> {
  const { skipAuth = false, params, allowedMimePrefixes, ...fetchOptions } = options;
  const baseUrl = getApiBaseUrl();

  let urlPath = path.startsWith("/") ? path : `/${path}`;
  if (params) {
    const searchParams = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) {
        searchParams.append(key, String(value));
      }
    }
    const queryString = searchParams.toString();
    if (queryString) {
      urlPath += (urlPath.includes("?") ? "&" : "?") + queryString;
    }
  }

  const fullUrl = `${baseUrl}${urlPath}`;
  const headers = new Headers(fetchOptions.headers || {});
  if (!headers.has("Accept")) {
    headers.set("Accept", "image/png, image/jpeg, image/webp");
  }

  if (!skipAuth) {
    const token = getStoredToken();
    if (token && !headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${token}`);
    }
  }

  let response: Response;
  try {
    response = await fetch(fullUrl, {
      ...fetchOptions,
      headers,
    });
  } catch (networkError) {
    if (networkError instanceof Error && networkError.name === "AbortError") {
      throw networkError;
    }
    throw new ApiClientError(
      0,
      "NETWORK_ERROR",
      networkError instanceof Error ? networkError.message : "Failed to connect to backend server"
    );
  }

  if (response.status === 401) {
    clearAuthSession();
    if (typeof window !== "undefined" && window.location.pathname !== "/login") {
      window.location.href = "/login";
    }
    let errorData: ApiError | null = null;
    try {
      errorData = await response.json();
    } catch {
      // ignore JSON parse error
    }
    throw new ApiClientError(
      401,
      errorData?.code || "UNAUTHORIZED",
      errorData?.message || "Phiên đăng nhập đã hết hạn hoặc không hợp lệ. Vui lòng đăng nhập lại."
    );
  }

  if (!response.ok) {
    let errorData: ApiError | null = null;
    try {
      errorData = await response.json();
    } catch {
      // ignore JSON parse error
    }
    throw new ApiClientError(
      response.status,
      errorData?.code || (response.status === 403 ? "FORBIDDEN" : "HTTP_ERROR"),
      errorData?.message || `Failed to fetch binary asset (status ${response.status})`,
      errorData?.details
    );
  }

  const rawContentType = (response.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
  if (rawContentType === "image/svg+xml") {
    throw new ApiClientError(
      415,
      "SVG_FORBIDDEN",
      "SVG images are forbidden for spatial map rendering."
    );
  }

  const mimeAllowed = allowedMimePrefixes && allowedMimePrefixes.length > 0
    ? allowedMimePrefixes.some((prefix) => rawContentType.startsWith(prefix.toLowerCase()))
    : DEFAULT_ALLOWED_IMAGE_MIMES.has(rawContentType);

  if (!mimeAllowed) {
    throw new ApiClientError(
      415,
      "UNSUPPORTED_IMAGE_FORMAT",
      `Unsupported image Content-Type: ${rawContentType || "unknown"}`
    );
  }

  const blob = await response.blob();
  const typedBlob = blob.type === rawContentType ? blob : new Blob([blob], { type: rawContentType });
  const objectUrl = URL.createObjectURL(typedBlob);
  let revoked = false;
  const revoke = (): void => {
    if (revoked) return;
    revoked = true;
    URL.revokeObjectURL(objectUrl);
  };

  return {
    objectUrl,
    mimeType: rawContentType,
    etag: response.headers.get("ETag"),
    revoke,
  };
}
