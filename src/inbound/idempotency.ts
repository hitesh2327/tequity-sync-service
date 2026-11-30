import { PoolClient } from 'pg';

export async function checkAndRecordEvent(
  client: PoolClient,
  eventId: string
): Promise<{ isDuplicate: boolean }> {
  const result = await client.query(
    `INSERT INTO sync_events (event_id, received_at)
     VALUES ($1, clock_timestamp())
     ON CONFLICT (event_id) DO NOTHING
     RETURNING event_id`,
    [eventId]
  );

  return { isDuplicate: result.rowCount === 0 };
}
