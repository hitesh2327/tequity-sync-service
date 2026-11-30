import { getDb } from '../database/db';
import { fetchPendingOutbox, markOutboxCompleted, markOutboxRetry } from './outboxService';
import { SalesforceClient } from '../salesforce/sfdcClient';
import { config } from '../core/config';

export class OutboxSyncWorker {
  private client: SalesforceClient;
  private isRunning: boolean = false;
  private pollIntervalMs: number = 200;

  constructor(client: SalesforceClient) {
    this.client = client;
  }

  public start(): void {
    if (this.isRunning) return;
    this.isRunning = true;
    console.log(`[SyncWorker] Started outbox drain worker (Rate limit: ${config.outboundRps} RPS)`);
    this.runLoop();
  }

  public stop(): void {
    this.isRunning = false;
  }

  private async runLoop(): Promise<void> {
    while (this.isRunning) {
      try {
        const processedCount = await this.processBatch();
        if (processedCount === 0) {
          await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
        }
      } catch (err) {
        console.error('[SyncWorker] Error in drain loop:', err);
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  }

  public async processBatch(): Promise<number> {
    const db = await getDb();
    const conn = await db.connect();

    try {
      await conn.query('BEGIN');
      const items = await fetchPendingOutbox(conn, 10);

      if (items.length === 0) {
        await conn.query('COMMIT');
        return 0;
      }

      for (const item of items) {
        const res = await this.client.updateRecord(
          item.object_type,
          item.sf_id,
          item.payload
        );

        if (res.success) {
          await markOutboxCompleted(conn, item.id);
          console.log(`[SyncWorker] Successfully synced outbox item ${item.id} to SF (${item.sf_id})`);
        } else {
          console.warn(`[SyncWorker] Failed syncing outbox item ${item.id} (HTTP ${res.status}). Scheduling retry.`);
          await markOutboxRetry(conn, item.id, item.retry_count + 1, config.maxRetries);
        }
      }

      await conn.query('COMMIT');
      return items.length;
    } catch (err) {
      await conn.query('ROLLBACK');
      throw err;
    } finally {
      conn.release();
    }
  }
}
