import type { ErrorResponse, LoginRequest, LoginResponse, MeResponse } from '@ai-chat/shared';

const BASE_URL = import.meta.env.VITE_API_URL ?? '';

export class ApiError extends Error {
  constructor(public readonly status: number, public readonly body: ErrorResponse | null) {
    super(body?.message ?? body?.error ?? `HTTP ${status}`);
    this.name = 'ApiError';
  }
}

// localStorage chosen for test simplicity; XSS tradeoff documented in README.
// httpOnly cookies would require a backend session flow outside this sub-project's scope.
let currentToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  currentToken = token;
}

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (currentToken) headers.Authorization = `Bearer ${currentToken}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (res.status === 401) {
    unauthorizedHandler?.();
  }

  if (!res.ok) {
    let parsed: ErrorResponse | null = null;
    try {
      parsed = (await res.json()) as ErrorResponse;
    } catch {
      parsed = null;
    }
    throw new ApiError(res.status, parsed);
  }

  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  login: (body: LoginRequest) => request<LoginResponse>('POST', '/api/auth/login', body),
  me: () => request<MeResponse>('GET', '/api/auth/me'),
  logout: () => request<void>('POST', '/api/auth/logout'),
};
