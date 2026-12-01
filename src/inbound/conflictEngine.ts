import { PoolClient } from 'pg';
import { InboundWebhookPayload } from '../core/types';
import { resolveAllowedColumn, resolveTableName } from '../core/security';

export interface ApplyFieldResult {
  appliedFields: string[];
  skippedFields: string[];
}

export async function applyInboundChange(
  client: PoolClient,
  event: InboundWebhookPayload
): Promise<ApplyFieldResult> {
  const { recordId, objectType, occurredAt, changedBy, changedFields } = event;
  const eventTime = new Date(occurredAt);
  const appliedFields: string[] = [];
  const skippedFields: string[] = [];

  const table = resolveTableName(objectType);
  if (!table) {
    throw new Error(`Unsupported objectType: ${objectType}`);
  }

  // Ensure record row exists
  if (objectType === 'Customer') {
    await client.query(
      `INSERT INTO customers (sf_id, name, status, owner, sf_occurred_at)
       VALUES ($1, COALESCE($2, 'Unknown'), COALESCE($3, 'New'), COALESCE($4, 'system'), $5)
       ON CONFLICT (sf_id) DO NOTHING`,
      [recordId, changedFields.name, changedFields.status, changedFields.owner, eventTime]
    );
  } else {
    await client.query(
      `INSERT INTO contacts (sf_id, full_name, phone, email, city, owner, customer_sf_id, sf_occurred_at)
       VALUES ($1, COALESCE($2, 'Unknown'), $3, $4, $5, COALESCE($6, 'system'), $7, $8)
       ON CONFLICT (sf_id) DO NOTHING`,
      [
        recordId,
        changedFields.fullName,
        changedFields.phone,
        changedFields.email,
        changedFields.city,
        changedFields.owner,
        changedFields.customer,
        eventTime,
      ]
    );
  }

  // Evaluate each changed field
  for (const [field, newVal] of Object.entries(changedFields)) {
    // Check latest field_history
    const historyRes = await client.query(
      `SELECT new_value, occurred_at 
       FROM field_history 
       WHERE record_id = $1 AND field_name = $2 
       ORDER BY occurred_at DESC, id DESC 
       LIMIT 1`,
      [recordId, field]
    );

    const latest = historyRes.rows[0];
    const isNewer = !latest || new Date(latest.occurred_at).getTime() <= eventTime.getTime();

    // Always log to field_history
    await client.query(
      `INSERT INTO field_history (record_id, record_type, field_name, old_value, new_value, changed_by, source, occurred_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'salesforce', $7)`,
      [
        recordId,
        objectType,
        field,
        latest ? latest.new_value : null,
        String(newVal ?? ''),
        changedBy,
        eventTime,
      ]
    );

    if (isNewer) {
      const colName = resolveAllowedColumn(objectType, field);
      if (!colName) {
        throw new Error(`Disallowed field "${field}" for ${objectType}`);
      }

      await client.query(
        `UPDATE ${table} 
         SET ${colName} = $1, 
             updated_at = clock_timestamp(), 
             sf_occurred_at = GREATEST(sf_occurred_at, $2),
             sync_version = sync_version + 1 
         WHERE sf_id = $3`,
        [newVal, eventTime, recordId]
      );
      appliedFields.push(field);
    } else {
      skippedFields.push(field);
    }
  }

  return { appliedFields, skippedFields };
}
