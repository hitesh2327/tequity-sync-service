import { Request, Response } from 'express';
import { getDb } from './database/db';
import { enqueueOutbox } from './outbound/outboxService';
import { PortalEditPayload } from './core/types';

export async function handlePortalEdit(req: Request, res: Response) {
  const payload = req.body as PortalEditPayload;

  if (!payload || !payload.recordId || !payload.objectType || !payload.changedFields) {
    return res.status(400).json({ error: 'Missing required portal edit fields' });
  }

  const { recordId, objectType, editedBy, changedFields, expectedVersion } = payload;
  const table = objectType === 'Customer' ? 'customers' : 'contacts';

  const db = await getDb();
  const client = await db.connect();

  try {
    await client.query('BEGIN');

    // 1. Fetch current record
    const currentRes = await client.query(
      `SELECT * FROM ${table} WHERE sf_id = $1 FOR UPDATE`,
      [recordId]
    );

    if (currentRes.rows.length === 0) {
      // If record does not exist in portal yet, bootstrap it
      if (objectType === 'Customer') {
        await client.query(
          `INSERT INTO customers (sf_id, name, status, owner)
           VALUES ($1, COALESCE($2, 'Unknown'), COALESCE($3, 'New'), $4)`,
          [recordId, changedFields.name, changedFields.status, editedBy]
        );
      } else {
        await client.query(
          `INSERT INTO contacts (sf_id, full_name, phone, email, city, owner)
           VALUES ($1, COALESCE($2, 'Unknown'), $3, $4, $5, $6)`,
          [
            recordId,
            changedFields.fullName,
            changedFields.phone,
            changedFields.email,
            changedFields.city,
            editedBy,
          ]
        );
      }
    } else if (expectedVersion !== undefined && currentRes.rows[0].sync_version !== expectedVersion) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: 'Conflict: Record modified by another user',
        currentRecord: currentRes.rows[0],
      });
    }

    const serverOccurredAt = new Date();

    // 2. Apply field changes and log history
    for (const [field, newVal] of Object.entries(changedFields)) {
      let colName = field;
      if (field === 'fullName') colName = 'full_name';
      if (field === 'customer') colName = 'customer_sf_id';

      // Record in field_history
      await client.query(
        `INSERT INTO field_history (record_id, record_type, field_name, old_value, new_value, changed_by, source, occurred_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'portal', clock_timestamp())`,
        [
          recordId,
          objectType,
          field,
          currentRes.rows[0] ? currentRes.rows[0][colName] : null,
          String(newVal ?? ''),
          editedBy || 'portal.user@client.example',
        ]
      );

      // Update entity row
      await client.query(
        `UPDATE ${table} 
         SET ${colName} = $1, 
             updated_at = clock_timestamp(), 
             sync_version = sync_version + 1 
         WHERE sf_id = $2`,
        [newVal, recordId]
      );
    }

    // 3. Atomically enqueue into Outbox
    const outboxId = await enqueueOutbox(client, recordId, objectType, changedFields);

    await client.query('COMMIT');

    console.log(`[Portal] Edit saved on ${recordId} by ${editedBy}. Queued outbox item #${outboxId}`);

    return res.status(200).json({
      status: 'success',
      recordId,
      outboxId,
      occurredAt: serverOccurredAt.toISOString(),
    });
  } catch (err: any) {
    await client.query('ROLLBACK');
    console.error(`[Portal] Error saving edit on ${recordId}:`, err);
    return res.status(500).json({ error: 'Internal server error', message: err.message });
  } finally {
    client.release();
  }
}
