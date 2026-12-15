// Claiming a push before sending it, so it goes out once (notification_delivery,
// migration 0022): the reminders (notifications.ts) and parents' alerts
// (lib/parentAlerts.ts) share it. No logger here, so tests can load it.
import { pool } from "@workspace/db";
import type { DeliveryDescriptor } from "../notificationPlanner";

const RECLAIM_AFTER_MINUTES = 15;

export async function claimDelivery(delivery: DeliveryDescriptor): Promise<number | null> {
  const result = await pool.query<{ id: number }>(
    `WITH inserted AS (
       INSERT INTO notification_delivery
         (dedupe_key, household_id, recipient, channel, kind, entity_id, local_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (dedupe_key) DO NOTHING
       RETURNING id
     ), reclaimed AS (
       UPDATE notification_delivery
       SET claimed_at = now()
       WHERE dedupe_key = $1
         AND sent_at IS NULL
         AND claimed_at < now() - ($8 * interval '1 minute')
         AND NOT EXISTS (SELECT 1 FROM inserted)
       RETURNING id
     )
     SELECT id FROM inserted
     UNION ALL
     SELECT id FROM reclaimed
     LIMIT 1`,
    [
      delivery.dedupeKey,
      delivery.householdId,
      delivery.recipient,
      delivery.channel,
      delivery.kind,
      delivery.entityId,
      delivery.localDate,
      RECLAIM_AFTER_MINUTES,
    ],
  );
  return result.rows[0]?.id ?? null;
}

export async function markSent(id: number): Promise<void> {
  await pool.query(
    "UPDATE notification_delivery SET sent_at = now() WHERE id = $1 AND sent_at IS NULL",
    [id],
  );
}

export async function releaseClaim(id: number): Promise<void> {
  await pool.query(
    "UPDATE notification_delivery SET claimed_at = to_timestamp(0) WHERE id = $1 AND sent_at IS NULL",
    [id],
  );
}
