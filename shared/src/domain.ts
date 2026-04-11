export type Channel = 'WEB' | 'WHATSAPP' | 'INSTAGRAM';
export type ConvStatus = 'OPEN' | 'CLOSED';
export type MsgRole = 'USER' | 'ASSISTANT' | 'SYSTEM';

export interface OrgDTO {
  id: string;
  name: string;
  slug: string;
}

export interface UserDTO {
  id: string;
  email: string;
  name: string;
  avatarUrl?: string | null;
  orgId: string;
  orgName: string;
}

export interface PromptDTO {
  id: string;
  name: string;
  systemPrompt: string;
  isDefault: boolean;
  isBuiltIn: boolean;
  createdAt: string;
}

export interface ConversationDTO {
  id: string;
  userId: string;
  promptId: string;
  channel: Channel;
  status: ConvStatus;
  rating: number | null;
  startedAt: string;
  closedAt: string | null;
  durationSeconds: number | null;
  user: { id: string; name: string };
  messageCount: number;
}

export interface MessageDTO {
  id: string;
  conversationId: string;
  role: MsgRole;
  content: string;
  promptSnapshot?: string | null;
  createdAt: string;
  tokenCount: number | null;
  latencyMs: number | null;
}
