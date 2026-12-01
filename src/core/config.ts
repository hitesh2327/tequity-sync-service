import dotenv from 'dotenv';
dotenv.config();

export const config = {
  databaseUrl: process.env.DATABASE_URL || 'postgresql://localhost:5432/tequity_sync',
  portalPort: parseInt(process.env.PORTAL_PORT || '3000', 10),
  fakeSfPort: parseInt(process.env.FAKE_SF_PORT || '3001', 10),
  outboundRps: parseInt(process.env.OUTBOUND_RPS || '5', 10),
  maxRetries: parseInt(process.env.MAX_RETRIES || '5', 10),
  portalServiceAccountEmail: process.env.PORTAL_SERVICE_ACCOUNT_EMAIL || 'sync-worker@tequity.internal',
  webhookSecret: process.env.WEBHOOK_SECRET || 'demo-secret-tequity',
  portalAuthToken: process.env.PORTAL_AUTH_TOKEN || 'demo-portal-token-tequity',
  ingressRateLimitMax: parseInt(process.env.INGRESS_RATE_LIMIT_MAX || '2000', 10),
  stripSyncHeader: process.env.STRIP_SYNC_HEADER !== 'false',
};
