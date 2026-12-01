import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { config } from './config';

export type SyncObjectType = 'Customer' | 'Contact';

const ALLOWED_FIELD_MAP: Record<SyncObjectType, Record<string, string>> = {
  Customer: {
    name: 'name',
    status: 'status',
    owner: 'owner',
  },
  Contact: {
    fullName: 'full_name',
    phone: 'phone',
    email: 'email',
    city: 'city',
    owner: 'owner',
    customer: 'customer_sf_id',
  },
};

export function resolveTableName(objectType: string): 'customers' | 'contacts' | null {
  if (objectType === 'Customer') return 'customers';
  if (objectType === 'Contact') return 'contacts';
  return null;
}

export function resolveAllowedColumn(objectType: SyncObjectType, field: string): string | null {
  const map = ALLOWED_FIELD_MAP[objectType];
  if (!map || !Object.prototype.hasOwnProperty.call(map, field)) {
    return null;
  }
  return map[field];
}

export function validateChangedFields(
  objectType: SyncObjectType,
  changedFields: Record<string, unknown>
): string[] {
  const invalid: string[] = [];
  for (const field of Object.keys(changedFields)) {
    if (!resolveAllowedColumn(objectType, field)) {
      invalid.push(field);
    }
  }
  return invalid;
}

export function signWebhookPayload(body: string | Record<string, unknown>): string {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  return crypto.createHmac('sha256', config.webhookSecret).update(raw).digest('hex');
}

export function verifyWebhookSignature(rawBody: Buffer | string, signatureHeader?: string): boolean {
  if (!signatureHeader || !rawBody) return false;
  const expected = crypto
    .createHmac('sha256', config.webhookSecret)
    .update(rawBody)
    .digest('hex');

  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(signatureHeader.trim(), 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export function verifyPortalAuth(req: Request): string | null {
  const authHeader = req.header('authorization');
  const actorHeader = req.header('x-portal-user');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  const expectedBuf = Buffer.from(config.portalAuthToken, 'utf8');
  const providedBuf = Buffer.from(token, 'utf8');
  if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    return null;
  }

  return actorHeader?.trim() || 'authenticated.portal.user@client.example';
}

export function createIpRateLimiter(maxRequests: number, windowMs: number) {
  const buckets = new Map<string, { count: number; resetAt: number }>();

  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const entry = buckets.get(ip);

    if (!entry || now >= entry.resetAt) {
      buckets.set(ip, { count: 1, resetAt: now + windowMs });
      return next();
    }

    if (entry.count >= maxRequests) {
      const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(Math.max(retryAfter, 1)));
      return res.status(429).json({ error: 'Too many requests' });
    }

    entry.count += 1;
    return next();
  };
}
