import { PrismaClient, type Channel, type ConvStatus, type MsgRole } from '@prisma/client';
import argon2 from 'argon2';

const prisma = new PrismaClient();

const BUILTIN_PROMPTS = [
  { name: 'Asistente profesional', systemPrompt: 'Eres un asistente profesional, claro y conciso. Respondes en español neutro.', isDefault: true },
  { name: 'Joven simpático', systemPrompt: 'Eres un asistente joven y simpático, usas lenguaje casual y emojis ocasionalmente. 😊', isDefault: false },
  { name: 'Viejo tradicional', systemPrompt: 'Eres un asistente formal y tradicional, usas vocabulario cuidado y respondes con cortesía anticuada.', isDefault: false },
  { name: 'Gringo aprendiendo español', systemPrompt: 'You are an American learning Spanish. Mix English and Spanish palabras, sometimes bad grammar, muy funny.', isDefault: false },
];

function pickChannel(): Channel {
  const r = Math.random();
  if (r < 0.6) return 'WEB';
  if (r < 0.85) return 'WHATSAPP';
  return 'INSTAGRAM';
}

function pickRating(): number {
  const weights = [1, 1, 2, 4, 5];
  const total = weights.reduce((a, b) => a + b, 0);
  let r = Math.random() * total;
  for (let i = 0; i < weights.length; i++) {
    r -= weights[i]!;
    if (r <= 0) return i + 1;
  }
  return 5;
}

function randomPastDate(maxDaysAgo: number): Date {
  const ms = Math.random() * maxDaysAgo * 24 * 3600 * 1000;
  return new Date(Date.now() - ms);
}

async function seedOrg(slug: string, name: string) {
  const org = await prisma.organization.create({ data: { slug, name } });

  const passwordHash = await argon2.hash('password123', { type: argon2.argon2id });

  const [analyst, ops] = await Promise.all([
    prisma.user.create({
      data: { orgId: org.id, email: `analyst@${slug}.test`, passwordHash, name: 'Ana Analyst' },
    }),
    prisma.user.create({
      data: { orgId: org.id, email: `ops@${slug}.test`, passwordHash, name: 'Oscar Ops' },
    }),
  ]);

  const prompts = await Promise.all(
    BUILTIN_PROMPTS.map((p) =>
      prisma.prompt.create({
        data: { orgId: org.id, name: p.name, systemPrompt: p.systemPrompt, isDefault: p.isDefault, isBuiltIn: true },
      }),
    ),
  );

  const users = [analyst, ops];

  const CONV_COUNT = 20;
  for (let i = 0; i < CONV_COUNT; i++) {
    const user = users[i % users.length]!;
    const prompt = prompts[i % prompts.length]!;
    const channel = pickChannel();
    const startedAt = randomPastDate(30);
    const isClosed = Math.random() < 0.7;
    const status: ConvStatus = isClosed ? 'CLOSED' : 'OPEN';
    const rating = isClosed ? pickRating() : null;
    const durationSeconds = isClosed ? Math.floor(60 + Math.random() * 540) : null;
    const closedAt = isClosed ? new Date(startedAt.getTime() + (durationSeconds ?? 0) * 1000) : null;

    const conversation = await prisma.conversation.create({
      data: {
        orgId: org.id,
        userId: user.id,
        promptId: prompt.id,
        channel,
        status,
        rating,
        startedAt,
        closedAt,
        durationSeconds,
      },
    });

    const msgCount = 3 + Math.floor(Math.random() * 6);
    for (let m = 0; m < msgCount; m++) {
      const role: MsgRole = m % 2 === 0 ? 'USER' : 'ASSISTANT';
      const createdAt = new Date(startedAt.getTime() + m * 15 * 1000);
      await prisma.message.create({
        data: {
          conversationId: conversation.id,
          orgId: org.id,
          role,
          content: role === 'USER' ? sampleUserMessage(m) : sampleAssistantMessage(m),
          promptSnapshot: role === 'USER' ? prompt.systemPrompt : null,
          tokenCount: role === 'ASSISTANT' ? 20 + Math.floor(Math.random() * 80) : null,
          latencyMs: role === 'ASSISTANT' ? 300 + Math.floor(Math.random() * 1200) : null,
          createdAt,
        },
      });
    }
  }
}

function sampleUserMessage(i: number): string {
  const samples = [
    '¿Podrías ayudarme con mi pedido?',
    'No encuentro mi factura del mes pasado.',
    '¿Cuánto tarda el envío a Santiago?',
    'El producto llegó dañado, ¿cómo hago una devolución?',
    '¿Tienen stock del modelo azul?',
    '¿Puedo cambiar mi método de pago?',
    'No recibí el código de descuento prometido.',
  ];
  return samples[i % samples.length]!;
}

function sampleAssistantMessage(i: number): string {
  const samples = [
    'Claro, con gusto te ayudo. ¿Puedes darme tu número de pedido?',
    'He revisado tu cuenta y encontré la factura. Te la envío por email.',
    'El envío a Santiago demora entre 2 y 5 días hábiles.',
    'Lamento escuchar eso. Inicio el proceso de devolución ahora mismo.',
    'Sí, tenemos stock del modelo azul en talla M y L.',
    'Por supuesto, puedes cambiar tu método de pago desde tu perfil.',
    'Revisé tu cuenta y veo el cupón aplicado. Ya lo corregí.',
  ];
  return samples[i % samples.length]!;
}

async function main() {
  console.log('Resetting database...');
  await prisma.message.deleteMany({});
  await prisma.conversation.deleteMany({});
  await prisma.prompt.deleteMany({});
  await prisma.user.deleteMany({});
  await prisma.organization.deleteMany({});

  console.log('Seeding Acme...');
  await seedOrg('acme', 'Acme Corp');
  console.log('Seeding Globex...');
  await seedOrg('globex', 'Globex Inc');

  console.log('Done.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
