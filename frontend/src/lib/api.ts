import type {
  ErrorResponse,
  LoginRequest,
  LoginResponse,
  MeResponse,
  ListConversationsQuery,
  ListConversationsResponse,
  ConversationDetailResponse,
  CreateConversationRequest,
  CreateConversationResponse,
  RateConversationRequest,
  RateConversationResponse,
  ListPromptsResponse,
  CreatePromptRequest,
  CreatePromptResponse,
  AnalyticsSummaryResponse,
  AnalyticsVolumeResponse,
  AnalyticsRatingsResponse,
  AnalyticsChannelsResponse,
  AnalyticsWorstPromptsResponse,
  AnalyticsCsatByPromptResponse,
  AnalyticsResolutionRateResponse,
  ConfigAIResponse,
} from '@ai-chat/shared';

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

function qs(query: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
  }
  const s = params.toString();
  return s ? `?${s}` : '';
}

export const api = {
  login: (body: LoginRequest) => request<LoginResponse>('POST', '/api/auth/login', body),
  me: () => request<MeResponse>('GET', '/api/auth/me'),
  logout: () => request<void>('POST', '/api/auth/logout'),

  conversations: {
    list: (query: ListConversationsQuery) =>
      request<ListConversationsResponse>(
        'GET',
        `/api/conversations${qs(query as Record<string, unknown>)}`,
      ),
    get: (id: string) =>
      request<ConversationDetailResponse>('GET', `/api/conversations/${id}`),
    create: (body: CreateConversationRequest) =>
      request<CreateConversationResponse>('POST', '/api/conversations', body),
    rate: (id: string, body: RateConversationRequest) =>
      request<RateConversationResponse>('POST', `/api/conversations/${id}/rate`, body),
  },

  prompts: {
    list: () => request<ListPromptsResponse>('GET', '/api/prompts'),
    create: (body: CreatePromptRequest) =>
      request<CreatePromptResponse>('POST', '/api/prompts', body),
  },

  analytics: {
    summary: () => request<AnalyticsSummaryResponse>('GET', '/api/analytics/summary'),
    volume: (days = 30) =>
      request<AnalyticsVolumeResponse>('GET', `/api/analytics/volume?days=${days}`),
    ratings: () => request<AnalyticsRatingsResponse>('GET', '/api/analytics/ratings'),
    channels: () => request<AnalyticsChannelsResponse>('GET', '/api/analytics/channels'),
    worstPrompts: () =>
      request<AnalyticsWorstPromptsResponse>('GET', '/api/analytics/worst-prompts'),
    csatByPrompt: () =>
      request<AnalyticsCsatByPromptResponse>('GET', '/api/analytics/csat-by-prompt'),
    resolutionRate: () =>
      request<AnalyticsResolutionRateResponse>('GET', '/api/analytics/resolution-rate'),
  },

  config: {
    ai: () => request<ConfigAIResponse>('GET', '/api/config/ai'),
  },
};
