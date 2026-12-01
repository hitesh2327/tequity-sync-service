import express from 'express';
import { config } from './core/config';
import { initDb, getDb } from './database/db';
import { handleSalesforceWebhook } from './inbound/webhookHandler';
import { handlePortalEdit } from './portalApi';
import { TokenBucketRateLimiter } from './outbound/rateLimiter';
import { SalesforceClient } from './salesforce/sfdcClient';
import { OutboxSyncWorker } from './outbound/syncWorker';
import { createFakeSalesforceServer } from './salesforce/fakeCrmServer';
import { getSystemMetrics } from './telemetry/metrics';
import { createIpRateLimiter, resolveTableName, verifyPortalAuth } from './core/security';

export async function bootstrapApp() {
  // 1. Initialize Database Schema
  await initDb();
  console.log('[Bootstrap] Database schema verified and initialized.');

  // 2. Setup Portal Express Server
  const portalApp = express();
  portalApp.use(
    express.json({
      limit: '64kb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    })
  );
  portalApp.use(createIpRateLimiter(config.ingressRateLimitMax, 60_000));

  portalApp.post('/webhooks/salesforce', handleSalesforceWebhook);
  portalApp.post('/api/portal/records', handlePortalEdit);
  portalApp.get('/metrics', async (_req, res) => {
    try {
      const metrics = await getSystemMetrics();
      res.json(metrics);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  portalApp.get('/records/:objectType/:recordId', async (req, res) => {
    if (!verifyPortalAuth(req)) {
      return res.status(401).json({ error: 'Unauthorized: invalid or missing portal token' });
    }
    const { objectType, recordId } = req.params;
    const table = resolveTableName(objectType);
    if (!table) {
      return res.status(400).json({ error: `Unsupported objectType: ${objectType}` });
    }
    const db = await getDb();
    const entity = await db.query(`SELECT * FROM ${table} WHERE sf_id = $1`, [recordId]);
    const history = await db.query(
      `SELECT * FROM field_history WHERE record_id = $1 ORDER BY id DESC`,
      [recordId]
    );
    res.json({
      record: entity.rows[0] || null,
      history: history.rows,
    });
  });

  const portalServer = portalApp.listen(config.portalPort, () => {
    console.log(`[Portal] Server listening on http://localhost:${config.portalPort}`);
  });

  // 3. Setup Fake Salesforce Server
  const fakeSfApp = createFakeSalesforceServer();
  const fakeSfServer = fakeSfApp.listen(config.fakeSfPort, () => {
    console.log(`[FakeCRM] Server listening on http://localhost:${config.fakeSfPort}`);
  });

  // 4. Start Outbox Sync Worker
  const rateLimiter = new TokenBucketRateLimiter(config.outboundRps);
  const sfClient = new SalesforceClient(rateLimiter);
  const syncWorker = new OutboxSyncWorker(sfClient);
  syncWorker.start();

  return {
    portalServer,
    fakeSfServer,
    syncWorker,
  };
}

if (require.main === module) {
  bootstrapApp().catch((err) => {
    console.error('[Bootstrap] Fatal startup error:', err);
    process.exit(1);
  });
}
