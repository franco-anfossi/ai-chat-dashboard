import type { MsgRole } from '@prisma/client';
import type { ConversationDTO, ListConversationsQuery, Paginated } from '@ai-chat/shared';
import { toConversationDTO } from './dto.js';

/**
 * Tenant-scoped Prisma handle. We type this as `any` to avoid coupling to
 * the exact extended-client type; all calls here must run inside withOrgContext
 * so the tenancy extension injects orgId on reads.
 */
export type ScopedPrisma = any;

export interface LoadedMessage {
  role: MsgRole;
  content: string;
}

export interface LoadedConversation {
  id: string;
  promptSystemPrompt: string;
  messages: LoadedMessage[];
}

/**
 * Load a conversation the active org is allowed to see, plus its prompt text
 * and message history ordered oldest → newest.
 *
 * Tenancy note: the top-level findFirst is scoped by the extension. Nested
 * include reads (prompt, messages) are NOT re-scoped, but correctness holds
 * because every child row shares the parent's orgId by schema FK.
 */
export async function loadConversationForChat(
  prisma: ScopedPrisma,
  conversationId: string,
): Promise<LoadedConversation | null> {
  const row = await prisma.conversation.findFirst({
    where: { id: conversationId },
    include: {
      prompt: true,
      messages: { orderBy: { createdAt: 'asc' } },
    },
  });
  if (!row) return null;
  return {
    id: row.id,
    promptSystemPrompt: row.prompt.systemPrompt,
    messages: row.messages.map((m: any) => ({ role: m.role, content: m.content })),
  };
}

export interface PersistUserMessageArgs {
  conversationId: string;
  orgId: string;
  content: string;
  promptSnapshot: string;
}

export async function persistUserMessage(
  prisma: ScopedPrisma,
  args: PersistUserMessageArgs,
): Promise<{ id: string }> {
  const row = await prisma.message.create({
    data: {
      conversationId: args.conversationId,
      orgId: args.orgId,
      role: 'USER',
      content: args.content,
      promptSnapshot: args.promptSnapshot,
    },
    select: { id: true },
  });
  return { id: row.id };
}

export interface PersistAssistantMessageArgs {
  id: string;
  conversationId: string;
  orgId: string;
  content: string;
  tokenCount: number | null;
  latencyMs: number;
}

export async function persistAssistantMessage(
  prisma: ScopedPrisma,
  args: PersistAssistantMessageArgs,
): Promise<void> {
  await prisma.message.create({
    data: {
      id: args.id,
      conversationId: args.conversationId,
      orgId: args.orgId,
      role: 'ASSISTANT',
      content: args.content,
      tokenCount: args.tokenCount,
      latencyMs: args.latencyMs,
    },
  });
}

const CONVERSATION_INCLUDE = {
  user: { select: { id: true, name: true } },
  _count: { select: { messages: true } },
} as const;

export interface ListConversationsArgs extends ListConversationsQuery {}

export async function listConversations(
  prisma: ScopedPrisma,
  args: ListConversationsArgs,
): Promise<Paginated<ConversationDTO>> {
  const page = Math.max(1, args.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, args.pageSize ?? 20));

  const where: any = {};
  if (args.status) where.status = args.status;
  if (args.channel) where.channel = args.channel;
  if (typeof args.minRating === 'number') where.rating = { gte: args.minRating };
  if (args.from || args.to) {
    where.startedAt = {};
    if (args.from) where.startedAt.gte = new Date(args.from);
    if (args.to) where.startedAt.lte = new Date(args.to);
  }

  const [rows, total] = await Promise.all([
    prisma.conversation.findMany({
      where,
      include: CONVERSATION_INCLUDE,
      orderBy: { startedAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.conversation.count({ where }),
  ]);

  return {
    data: rows.map((r: any) => toConversationDTO(r)),
    total,
    page,
    pageSize,
  };
}

export async function getConversationDetail(
  prisma: ScopedPrisma,
  id: string,
): Promise<{ conversation: ConversationDTO; messages: any[] } | null> {
  const row = await prisma.conversation.findFirst({
    where: { id },
    include: {
      ...CONVERSATION_INCLUDE,
      messages: { orderBy: { createdAt: 'asc' } },
    },
  });
  if (!row) return null;
  const conversation = toConversationDTO(row, row.messages.length);
  const messages = row.messages.map((m: any) => ({
    id: m.id,
    conversationId: m.conversationId,
    role: m.role,
    content: m.content,
    promptSnapshot: m.promptSnapshot ?? null,
    createdAt: m.createdAt.toISOString(),
    tokenCount: m.tokenCount ?? null,
    latencyMs: m.latencyMs ?? null,
  }));
  return { conversation, messages };
}

export async function createConversation(
  prisma: ScopedPrisma,
  args: { userId: string; orgId: string; promptId?: string },
): Promise<ConversationDTO> {
  let promptId = args.promptId;
  if (!promptId) {
    const def = await prisma.prompt.findFirst({ where: { isDefault: true } });
    if (!def) throw new Error('no_default_prompt');
    promptId = def.id;
  }
  const row = await prisma.conversation.create({
    data: {
      orgId: args.orgId,
      userId: args.userId,
      promptId,
      channel: 'WEB',
      status: 'OPEN',
      startedAt: new Date(),
    },
    include: CONVERSATION_INCLUDE,
  });
  return toConversationDTO(row);
}

export async function rateConversation(
  prisma: ScopedPrisma,
  id: string,
  rating: 1 | 2 | 3 | 4 | 5,
): Promise<ConversationDTO | null> {
  const existing = await prisma.conversation.findFirst({ where: { id } });
  if (!existing) return null;
  const alreadyClosed = existing.status === 'CLOSED';
  const closedAt = alreadyClosed ? existing.closedAt ?? new Date() : new Date();
  const durationSeconds = alreadyClosed
    ? existing.durationSeconds ?? 0
    : Math.max(0, Math.round((closedAt.getTime() - existing.startedAt.getTime()) / 1000));
  const row = await prisma.conversation.update({
    where: { id },
    data: { rating, status: 'CLOSED', closedAt, durationSeconds },
    include: CONVERSATION_INCLUDE,
  });
  return toConversationDTO(row);
}
