import type { MsgRole } from '@prisma/client';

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
