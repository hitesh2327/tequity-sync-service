import { PoolClient } from 'pg';
import { OutboxItem } from '../core/types';

export async function enqueueOutbox(
  client: PoolClient,
  sfId: string,
  objectType: 'Customer' | 'Contact',
  payload: Record<string, any>
): Promise<number> {
  const res = await client.query(
    `INSERT INTO outbox (sf_id, object_type, payload, status, next_retry_at)
     VALUES ($1, $2, $3, 'PENDING', clock_timestamp())
     RETURNING id`,
    [sfId, objectType, JSON.stringify(payload)]
  );
  return res.rows[0].id;
}

export async function fetchPendingOutbox(
  client: PoolClient,
  batchSize: number = 20
): Promise<OutboxItem[]> {
  const res = await client.query(
    `SELECT id, sf_id, object_type, payload, status, retry_count, next_retry_at, created_at, sent_at
     FROM outbox
     WHERE status = 'PENDING' AND next_retry_at <= clock_timestamp()
     ORDER BY id ASC
     LIMIT $1
     FOR UPDATE SKIP LOCKED`,
    [batchSize]
  );
  return res.rows;
}

export async function markOutboxCompleted(
  client: PoolClient,
  id: number
): Promise<void> {
  await client.query(
    `UPDATE outbox 
     SET status = 'COMPLETED', sent_at = clock_timestamp() 
     WHERE id = $1`,
    [id]
  );
}

export async function markOutboxRetry(
  client: PoolClient,
  id: number,
  retryCount: number,
  maxRetries: number
): Promise<void> {
  if (retryCount >= maxRetries) {
    await client.query(
      `UPDATE outbox 
       SET status = 'DEAD', retry_count = $1 
       WHERE id = $2`,
      [retryCount, id]
    );
  } else {
    // Exponential backoff: 2s, 4s, 8s...
    const backoffSeconds = Math.pow(2, retryCount);
    await client.query(
      `UPDATE outbox 
       SET status = 'PENDING', 
           retry_count = $1, 
           next_retry_at = clock_timestamp() + ($2 || ' seconds')::interval 
       WHERE id = $3`,
      [retryCount, backoffSeconds, id]
    );
  }
}
