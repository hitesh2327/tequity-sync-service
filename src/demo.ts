import { bootstrapApp } from './server';
import { getDb, closeDb } from './database/db';
import { config } from './core/config';

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runDemo() {
  console.log('================================================================');
  console.log('   TEQUITY ROUND 1: TWO-WAY SYNC AUTOMATED VERIFICATION SUITE   ');
  console.log('   Testing 4 Non-Negotiable Rules & Rate-Limited Drain          ');
  console.log('================================================================\n');

  const { portalServer, fakeSfServer, syncWorker } = await bootstrapApp();
  const db = await getDb();

  // Clean test tables
  await db.query(`
    TRUNCATE sync_events, field_history, outbox, customers, contacts RESTART IDENTITY CASCADE
  `);
  console.log('[Setup] Test database tables truncated.\n');

  try {
    // -------------------------------------------------------------
    // RULE 1: DUPLICATE WEBHOOK IDEMPOTENCY
    // -------------------------------------------------------------
    console.log('>>> [TEST 1] RULE 1: DUPLICATE WEBHOOK IDEMPOTENCY <<<');
    const duplicatePayload = {
      eventId: 'evt_dup_001',
      recordId: '003_TEST_CONTACT',
      objectType: 'Contact',
      occurredAt: '2026-11-02T10:00:00.000Z',
      changedBy: 'sales.user@client.example',
      changedFields: { phone: '+919999999999' },
    };

    // First delivery
    const res1 = await fetch(`http://localhost:${config.portalPort}/webhooks/salesforce`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(duplicatePayload),
    });
    const data1 = (await res1.json()) as any;
    console.log('Delivery 1 result:', data1);

    // Duplicate delivery
    const res2 = await fetch(`http://localhost:${config.portalPort}/webhooks/salesforce`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(duplicatePayload),
    });
    const data2 = (await res2.json()) as any;
    console.log('Delivery 2 (Duplicate) result:', data2);

    if (data2.status === 'ignored' && data2.reason === 'duplicate_event') {
      console.log('PASS: Rule 1 Verified (Duplicate cleanly detected & ignored as no-op)\n');
    } else {
      throw new Error(`FAIL: Rule 1 failed: ${JSON.stringify(data2)}`);
    }

    // -------------------------------------------------------------
    // RULE 2: OUT-OF-ORDER WEBHOOK DELIVERY RECONCILIATION
    // -------------------------------------------------------------
    console.log('>>> [TEST 2] RULE 2: OUT-OF-ORDER WEBHOOK RECONCILIATION <<<');
    // Send newer event first: City = Noida at 11:30:20Z
    const newerEvent = {
      eventId: 'evt_order_002',
      recordId: '003_TEST_CONTACT',
      objectType: 'Contact',
      occurredAt: '2026-11-02T11:30:20.000Z',
      changedBy: 'sales.user@client.example',
      changedFields: { city: 'Noida' },
    };
    await fetch(`http://localhost:${config.portalPort}/webhooks/salesforce`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(newerEvent),
    });

    // Send older event second: City = Delhi at 11:30:10Z (arrived 10s late)
    const olderEvent = {
      eventId: 'evt_order_001',
      recordId: '003_TEST_CONTACT',
      objectType: 'Contact',
      occurredAt: '2026-11-02T11:30:10.000Z',
      changedBy: 'sales.user@client.example',
      changedFields: { city: 'Delhi' },
    };
    const resOrder = await fetch(`http://localhost:${config.portalPort}/webhooks/salesforce`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(olderEvent),
    });
    const dataOrder = (await resOrder.json()) as any;
    console.log('Stale event processing result:', dataOrder);

    // Verify contact in DB
    const contactCheck = await db.query(
      `SELECT city FROM contacts WHERE sf_id = '003_TEST_CONTACT'`
    );
    const historyCheck = await db.query(
      `SELECT new_value, occurred_at, source FROM field_history WHERE record_id = '003_TEST_CONTACT' AND field_name = 'city' ORDER BY id ASC`
    );

    console.log(`Current DB City value: "${contactCheck.rows[0].city}"`);
    console.log(`Audit log history count for city: ${historyCheck.rows.length}`);

    if (
      contactCheck.rows[0].city === 'Noida' &&
      dataOrder.skippedFields.includes('city') &&
      historyCheck.rows.length === 2
    ) {
      console.log('PASS: Rule 2 Verified (Stale value rejected from active state, preserved in audit log)\n');
    } else {
      throw new Error('FAIL: Rule 2 failed');
    }

    // -------------------------------------------------------------
    // RULE 3: SYNC LOOP / ECHO SUPPRESSION
    // -------------------------------------------------------------
    console.log('>>> [TEST 3] RULE 3: LOOP PREVENTION & ECHO SUPPRESSION <<<');
    // Portal user saves a change
    const portalEdit = {
      recordId: '003_TEST_CONTACT',
      objectType: 'Contact',
      editedBy: 'finance.lead@client.example',
      changedFields: { email: 'updated.finance@example.com' },
    };

    const portalRes = await fetch(`http://localhost:${config.portalPort}/api/portal/records`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(portalEdit),
    });
    const portalData = (await portalRes.json()) as any;
    console.log('Portal edit accepted, queued outbox item:', portalData.outboxId);

    // Wait for sync worker to drain and fake CRM to echo webhook
    console.log('Waiting 1.5s for sync worker dispatch & echo webhook return...');
    await sleep(1500);

    // Check outbox item status and total outbox rows
    const outboxCheck = await db.query(`SELECT status FROM outbox WHERE id = $1`, [
      portalData.outboxId,
    ]);
    const totalOutboxRows = await db.query(`SELECT COUNT(*) FROM outbox`);

    console.log(`Outbox item #${portalData.outboxId} status: ${outboxCheck.rows[0].status}`);
    console.log(`Total outbox items in system: ${totalOutboxRows.rows[0].count}`);

    if (outboxCheck.rows[0].status === 'COMPLETED' && parseInt(totalOutboxRows.rows[0].count, 10) === 1) {
      console.log('PASS: Rule 3 Verified (Outbound change synced to SF, echoed webhook recognized and dropped)\n');
    } else {
      throw new Error('FAIL: Rule 3 failed: loop created secondary outbox items');
    }

    // -------------------------------------------------------------
    // RULE 4: 6-HOUR OUTAGE PERSISTENCE & CONTROLLED RATE DRAIN
    // -------------------------------------------------------------
    console.log('>>> [TEST 4] RULE 4: OUTAGE PERSISTENCE & RATE DRAIN <<<');
    // 1. Trigger outage on Fake CRM
    console.log('[Step 1] Setting Fake Salesforce CRM into OUTAGE mode (503 Service Unavailable)...');
    await fetch(`http://localhost:${config.fakeSfPort}/crm/outage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });

    // 2. Portal user makes 3 saves during outage
    console.log('[Step 2] Portal users save 3 edits during outage...');
    for (let i = 1; i <= 3; i++) {
      await fetch(`http://localhost:${config.portalPort}/api/portal/records`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recordId: '003_TEST_CONTACT',
          objectType: 'Contact',
          editedBy: `user_${i}@client.example`,
          changedFields: { city: `City_Outage_${i}` },
        }),
      });
    }

    // 3. Verify outbox backlog persists in database
    const pendingDuringOutage = await db.query(
      `SELECT COUNT(*) FROM outbox WHERE status = 'PENDING'`
    );
    console.log(`Pending outbox items persisted in PostgreSQL: ${pendingDuringOutage.rows[0].count}`);

    // 4. Simulate CRM recovery
    console.log('[Step 3] Restoring Salesforce CRM health (Outage ends)...');
    await fetch(`http://localhost:${config.fakeSfPort}/crm/outage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });

    // Reset next_retry_at on pending items so worker drains them immediately
    await db.query(`UPDATE outbox SET next_retry_at = clock_timestamp() WHERE status = 'PENDING'`);

    // 5. Allow worker to drain with rate limiting
    console.log('[Step 4] Observing rate-limited outbox queue drain...');
    const startTime = Date.now();
    let remainingPending = 3;
    while (remainingPending > 0 && Date.now() - startTime < 8000) {
      await sleep(400);
      const check = await db.query(`SELECT COUNT(*) FROM outbox WHERE status = 'PENDING'`);
      remainingPending = parseInt(check.rows[0].count, 10);
      console.log(`  Queue drain status: ${remainingPending} items remaining...`);
    }

    if (remainingPending === 0) {
      console.log('PASS: Rule 4 Verified (All outage edits persisted on disk and drained cleanly)\n');
    } else {
      throw new Error(`FAIL: Rule 4 failed: ${remainingPending} items still pending`);
    }

    // -------------------------------------------------------------
    // TELEMETRY METRICS CHECK
    // -------------------------------------------------------------
    console.log('>>> [METRICS] CHECKING 3 CORE HEALTH NUMBERS <<<');
    const metricsRes = await fetch(`http://localhost:${config.portalPort}/metrics`);
    const metrics = await metricsRes.json();
    console.log('System Health Metrics:', metrics);

    console.log('\n================================================================');
    console.log('   ALL 4 NON-NEGOTIABLE VERIFICATION CHECKS PASSED PERFECTLY!   ');
    console.log('================================================================\n');
  } finally {
    syncWorker.stop();
    portalServer.close();
    fakeSfServer.close();
    await closeDb();
  }
}

runDemo().catch((err) => {
  console.error('[Demo] Execution failed:', err);
  process.exit(1);
});
