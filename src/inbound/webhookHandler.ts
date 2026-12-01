import { Request, Response } from 'express';
import { getDb } from '../database/db';
import { checkAndRecordEvent } from './idempotency';
import { applyInboundChange } from './conflictEngine';
import { InboundWebhookPayload } from '../core/types';
import { config } from '../core/config';
import {
  resolveTableName,
  validateChangedFields,
  verifyWebhookSignature,
} from '../core/security';

export async function handleSalesforceWebhook(req: Request, res: Response) {
  const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
  const sig = req.header('x-webhook-signature');
  if (!rawBody || !verifyWebhookSignature(rawBody, sig)) {
    return res.status(401).json({ error: 'Invalid or missing webhook signature' });
  }

  const payload = req.body as InboundWebhookPayload;

  if (
    !payload ||
    !payload.eventId ||
    !payload.recordId ||
    !payload.objectType ||
    !payload.changedFields ||
    typeof payload.changedFields !== 'object'
  ) {
    return res.status(400).json({ error: 'Missing required webhook fields' });
  }

  if (!resolveTableName(payload.objectType)) {
    return res.status(400).json({ error: `Unsupported objectType: ${payload.objectType}` });
  }

  const invalidFields = validateChangedFields(payload.objectType, payload.changedFields);
  if (invalidFields.length > 0) {
    return res.status(400).json({ error: 'Disallowed fields in payload', invalidFields });
  }

  const db = await getDb();
  const client = await db.connect();

  try {
    await client.query('BEGIN');

    // Rule 1: Idempotency / Duplicate Check
    const { isDuplicate } = await checkAndRecordEvent(client, payload.eventId);
    if (isDuplicate) {
      await client.query('ROLLBACK');
      console.log(`[Webhook] Duplicate event ignored: ${payload.eventId}`);
      return res.status(200).json({ status: 'ignored', reason: 'duplicate_event' });
    }

    // Rule 3: Loop / Echo Detection (Signal 2 - Actor identity)
    if (payload.changedBy === config.portalServiceAccountEmail) {
      console.log(`[Webhook] Echo detected from ${payload.changedBy} on ${payload.recordId}. Dropping loop.`);
      await client.query('COMMIT');
      return res.status(200).json({ status: 'ignored', reason: 'echo_suppression' });
    }

    // Rule 2: Conflict Engine (Field-level merging & out-of-order rejection)
    const result = await applyInboundChange(client, payload);

    await client.query('COMMIT');

    console.log(
      `[Webhook] Processed ${payload.eventId} on ${payload.recordId}: applied=[${result.appliedFields}], skipped=[${result.skippedFields}]`
    );

    return res.status(200).json({
      status: 'success',
      appliedFields: result.appliedFields,
      skippedFields: result.skippedFields,
    });
  } catch (err: any) {
    await client.query('ROLLBACK');
    console.error(`[Webhook] Error processing ${payload.eventId}:`, err);
    return res.status(500).json({ error: 'Internal processing error', message: err.message });
  } finally {
    client.release();
  }
}
