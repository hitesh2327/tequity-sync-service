import express from 'express';
import { config } from '../core/config';
import { signWebhookPayload } from '../core/security';

export function createFakeSalesforceServer() {
  const app = express();
  app.use(express.json());

  let isOutage = false;
  let eventCounter = 1000;

  // In-memory CRM database
  const crmDb: Record<string, any> = {
    '0031A00000Abc': {
      recordId: '0031A00000Abc',
      objectType: 'Contact',
      fullName: 'John Doe',
      phone: '+1234567890',
      email: 'john.doe@example.com',
      city: 'Delhi',
      owner: 'sales.rep@client.example',
    },
    '0011A00000Xyz': {
      recordId: '0011A00000Xyz',
      objectType: 'Customer',
      name: 'Acme Corp',
      status: 'Active',
      owner: 'sales.rep@client.example',
    },
  };

  // Endpoint to simulate outage
  app.post('/crm/outage', (req, res) => {
    isOutage = req.body.enabled === true;
    console.log(`[FakeCRM] Outage state set to: ${isOutage}`);
    res.json({ isOutage });
  });

  app.get('/crm/outage', (_req, res) => {
    res.json({ isOutage });
  });

  // Replication API: Get Updated records within timeframe
  app.get('/services/data/v60.0/sobjects/updated', (req, res) => {
    const { start, end } = req.query;
    const records = Object.values(crmDb).map((r) => ({
      recordId: r.recordId,
      objectType: r.objectType,
      occurredAt: new Date().toISOString(),
      changedBy: r.owner || 'sales.rep@client.example',
      changedFields: {
        fullName: r.fullName,
        phone: r.phone,
        email: r.email,
        city: r.city,
        name: r.name,
        status: r.status,
      },
    }));
    res.json({ records, start, end });
  });

  // REST API Record Update
  app.patch('/services/data/v60.0/sobjects/:objectType/:recordId', async (req, res) => {
    if (isOutage) {
      return res.status(503).json({ error: 'Service Unavailable (Outage in progress)' });
    }

    const { objectType, recordId } = req.params;
    const updates = req.body;

    if (!crmDb[recordId]) {
      crmDb[recordId] = { recordId, objectType };
    }
    Object.assign(crmDb[recordId], updates);

    console.log(`[FakeCRM] Updated ${objectType} ${recordId}:`, updates);

    // Salesforce triggers a webhook back to Portal (Echo)
    const eventId = `evt_${++eventCounter}`;
    const echoPayload = {
      eventId,
      recordId,
      objectType,
      occurredAt: new Date().toISOString(),
      changedBy: config.portalServiceAccountEmail, // Attributed to the sync worker
      changedFields: updates,
    };

    // Asynchronously dispatch webhook echo to portal
    setTimeout(async () => {
      try {
        const bodyStr = JSON.stringify(echoPayload);
        await fetch(`http://localhost:${config.portalPort}/webhooks/salesforce`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Webhook-Signature': signWebhookPayload(bodyStr),
          },
          body: bodyStr,
        });
      } catch {
        // Ignored in test if portal is shutting down
      }
    }, 50);

    return res.status(204).send();
  });

  // Helper to emit a manual webhook (for testing duplicates, out of order, etc.)
  app.post('/crm/emit-webhook', async (req, res) => {
    const payload = req.body;
    try {
      const bodyStr = JSON.stringify(payload);
      const resp = await fetch(`http://localhost:${config.portalPort}/webhooks/salesforce`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Signature': signWebhookPayload(bodyStr),
        },
        body: bodyStr,
      });
      const data = await resp.json();
      return res.status(resp.status).json(data);
    } catch (err: any) {
      return res.status(500).json({ error: err.message });
    }
  });

  return app;
}
