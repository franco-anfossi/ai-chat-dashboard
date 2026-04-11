import type { PromptDTO } from '@ai-chat/shared';

type ScopedPrisma = any;

function toPromptDTO(row: any): PromptDTO {
  return {
    id: row.id,
    name: row.name,
    systemPrompt: row.systemPrompt,
    isDefault: row.isDefault,
    isBuiltIn: row.isBuiltIn,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listPrompts(prisma: ScopedPrisma): Promise<PromptDTO[]> {
  const rows = await prisma.prompt.findMany({
    orderBy: [{ isDefault: 'desc' }, { isBuiltIn: 'desc' }, { createdAt: 'asc' }],
  });
  return rows.map(toPromptDTO);
}

export async function createPrompt(
  prisma: ScopedPrisma,
  args: { orgId: string; name: string; systemPrompt: string },
): Promise<PromptDTO> {
  const row = await prisma.prompt.create({
    data: {
      orgId: args.orgId,
      name: args.name,
      systemPrompt: args.systemPrompt,
      isDefault: false,
      isBuiltIn: false,
    },
  });
  return toPromptDTO(row);
}
