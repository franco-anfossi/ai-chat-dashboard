import type { ConversationDTO } from './domain.js';

export type ClientMsg =
  | { type: 'chat.send'; conversationId: string; content: string }
  | { type: 'ping' };

export type ServerMsg =
  | { type: 'chat.token'; conversationId: string; token: string }
  | { type: 'chat.done'; conversationId: string; messageId: string; usage?: { tokens: number; latencyMs: number } }
  | { type: 'chat.error'; conversationId: string; error: string }
  | { type: 'conversation.created'; conversation: ConversationDTO }
  | { type: 'conversation.updated'; conversation: ConversationDTO }
  | { type: 'pong' };
