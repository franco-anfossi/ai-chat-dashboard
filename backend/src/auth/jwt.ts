import { SignJWT, jwtVerify } from 'jose';

export interface JwtPayload {
  sub: string;
  orgId: string;
  email: string;
  name: string;
}

const ISS = 'ai-chat-dashboard';
const AUD = 'ai-chat-dashboard';
const ALG = 'HS256';

function keyFrom(secret: string) {
  return new TextEncoder().encode(secret);
}

export async function signToken(payload: JwtPayload, secret: string): Promise<string> {
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: ALG })
    .setSubject(payload.sub)
    .setIssuedAt()
    .setIssuer(ISS)
    .setAudience(AUD)
    .setExpirationTime('24h')
    .sign(keyFrom(secret));
}

export async function verifyToken(token: string, secret: string): Promise<JwtPayload> {
  const { payload } = await jwtVerify(token, keyFrom(secret), { issuer: ISS, audience: AUD });
  if (typeof payload.sub !== 'string' || typeof payload.orgId !== 'string'
      || typeof payload.email !== 'string' || typeof payload.name !== 'string') {
    throw new Error('invalid token payload');
  }
  return { sub: payload.sub, orgId: payload.orgId as string, email: payload.email as string, name: payload.name as string };
}
