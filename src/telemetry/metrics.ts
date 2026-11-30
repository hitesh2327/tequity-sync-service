import { getDb } from '../database/db';

export interface SystemMetrics {
  oldestUnsentAgeSeconds: number;
  pendingOutboxCount: number;
  completedOutboxCount: number;
  totalFieldHistoryEntries: number;
}

export async function getSystemMetrics(): Promise<SystemMetrics> {
  const db = await getDb();

  const outboxRes = await db.query(`
    SELECT 
      COUNT(*) FILTER (WHERE status = 'PENDING') AS pending_count,
      COUNT(*) FILTER (WHERE status = 'COMPLETED') AS completed_count,
      COALESCE(
        EXTRACT(EPOCH FROM (clock_timestamp() - MIN(created_at) FILTER (WHERE status = 'PENDING'))), 
        0
      ) AS oldest_unsent_age
    FROM outbox
  `);

  const historyRes = await db.query(`SELECT COUNT(*) AS total FROM field_history`);

  const row = outboxRes.rows[0];

  return {
    oldestUnsentAgeSeconds: parseFloat(row.oldest_unsent_age || '0'),
    pendingOutboxCount: parseInt(row.pending_count || '0', 10),
    completedOutboxCount: parseInt(row.completed_count || '0', 10),
    totalFieldHistoryEntries: parseInt(historyRes.rows[0].total || '0', 10),
  };
}
