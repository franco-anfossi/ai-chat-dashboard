import type { ConversationDTO, MessageDTO, PromptDTO, UserDTO, Channel, ConvStatus } from './domain.js';

// Auth
export interface LoginRequest {
  email: string;
  password: string;
}
export interface LoginResponse {
  token: string;
  user: UserDTO;
}
export interface MeResponse {
  user: UserDTO;
}

// Conversations
export interface ListConversationsQuery {
  page?: number;
  pageSize?: number;
  from?: string;
  to?: string;
  status?: ConvStatus;
  minRating?: number;
  channel?: Channel;
}
export interface Paginated<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
}
export type ListConversationsResponse = Paginated<ConversationDTO>;

export interface CreateConversationRequest {
  promptId?: string;
}
export type CreateConversationResponse = ConversationDTO;

export interface ConversationDetailResponse {
  conversation: ConversationDTO;
  messages: MessageDTO[];
}

export interface RateConversationRequest {
  rating: 1 | 2 | 3 | 4 | 5;
}
export type RateConversationResponse = ConversationDTO;

// Prompts
export type ListPromptsResponse = { prompts: PromptDTO[] };
export interface CreatePromptRequest {
  name: string;
  systemPrompt: string;
}
export type CreatePromptResponse = PromptDTO;

// Analytics
export interface AnalyticsSummaryResponse {
  totals: { today: number; week: number; month: number };
  satisfactionRate: number;
  avgResponseTimeSeconds: number;
}
export type AnalyticsVolumeResponse = Array<{ date: string; count: number }>;
export type AnalyticsRatingsResponse = Array<{ rating: number; count: number; percent: number }>;
export type AnalyticsChannelsResponse = Array<{ channel: Channel; count: number; percent: number }>;
export type AnalyticsWorstPromptsResponse = Array<{ promptSnapshot: string; avgRating: number; uses: number }>;
export type AnalyticsCsatByPromptResponse = Array<{
  promptId: string;
  promptName: string;
  avgRating: number;
  ratedConversations: number;
  totalConversations: number;
}>;
export interface AnalyticsResolutionRateResponse {
  total: number;
  closed: number;
  open: number;
  resolutionRate: number;
}

// Config
export interface ConfigAIResponse {
  endpoint: string;
  modelLabel: string;
  apiKeyMasked: string;
}

// Errors
export interface ErrorResponse {
  error: string;
  message?: string;
}
