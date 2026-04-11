import type { ConversationDTO } from '@ai-chat/shared';

type Row = {
  id: string;
  userId: string;
  promptId: string;
  channel: ConversationDTO['channel'];
  status: ConversationDTO['status'];
  rating: number | null;
  startedAt: Date;
  closedAt: Date | null;
  durationSeconds: number | null;
  user: { id: string; name: string };
  _count?: { messages: number };
};

export function toConversationDTO(row: Row, messageCount?: number): ConversationDTO {
  return {
    id: row.id,
    userId: row.userId,
    promptId: row.promptId,
    channel: row.channel,
    status: row.status,
    rating: row.rating,
    startedAt: row.startedAt.toISOString(),
    closedAt: row.closedAt ? row.closedAt.toISOString() : null,
    durationSeconds: row.durationSeconds,
    user: { id: row.user.id, name: row.user.name },
    messageCount: messageCount ?? row._count?.messages ?? 0,
  };
}
