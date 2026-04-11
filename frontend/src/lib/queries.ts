import type { ListConversationsQuery } from '@ai-chat/shared';

export const qk = {
  conversations: {
    all: ['conversations'] as const,
    list: (q: ListConversationsQuery) => ['conversations', 'list', q] as const,
    detail: (id: string) => ['conversations', 'detail', id] as const,
  },
  prompts: ['prompts'] as const,
  analytics: {
    summary: ['analytics', 'summary'] as const,
    volume: (days = 30) => ['analytics', 'volume', days] as const,
    ratings: ['analytics', 'ratings'] as const,
    channels: ['analytics', 'channels'] as const,
    worstPrompts: ['analytics', 'worst-prompts'] as const,
    csatByPrompt: ['analytics', 'csat-by-prompt'] as const,
    resolutionRate: ['analytics', 'resolution-rate'] as const,
  },
  configAi: ['config', 'ai'] as const,
} as const;
