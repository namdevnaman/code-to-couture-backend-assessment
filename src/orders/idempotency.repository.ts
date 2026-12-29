import type { PoolClient } from 'pg';
import type { Db } from './order.repository.js';
import type { Order } from './order.types.js';

export interface IdempotencyReservation {
  clientId: string;
  key: string;
  requestDigest: string;
  createdAt: Date;
}

export interface IdempotencyCompletion {
  clientId: string;
  key: string;
  orderId: string;
  responseStatus: number;
  responseBody: Order;
}

export interface IdempotencyRecord {
  requestDigest: string;
  orderId: string;
  responseStatus: number;
  responseBody: Order;
}

interface IdempotencyRow {
  request_digest: string;
  order_id: string | null;
  response_status: number | null;
  response_body: unknown;
}

export class IdempotencyRepository {
  /**
   * Reserves a key for the creating transaction. Returns true when this
   * transaction inserted the reservation. A concurrent transaction using the
   * same key blocks here until the first commits or rolls back.
   */
  async reserve(client: PoolClient, reservation: IdempotencyReservation): Promise<boolean> {
    const result = await client.query(
      `INSERT INTO idempotency_keys (client_id, idempotency_key, request_digest, created_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (client_id, idempotency_key) DO NOTHING
       RETURNING idempotency_key`,
      [reservation.clientId, reservation.key, reservation.requestDigest, reservation.createdAt],
    );
    return result.rowCount === 1;
  }

  /** Fills the reservation with the original response inside the creating transaction. */
  async complete(client: PoolClient, completion: IdempotencyCompletion): Promise<void> {
    const result = await client.query(
      `UPDATE idempotency_keys
       SET order_id = $3, response_status = $4, response_body = $5::jsonb
       WHERE client_id = $1 AND idempotency_key = $2`,
      [
        completion.clientId,
        completion.key,
        completion.orderId,
        completion.responseStatus,
        JSON.stringify(completion.responseBody),
      ],
    );
    if (result.rowCount !== 1) {
      throw new Error('Idempotency reservation could not be completed.');
    }
  }

  /** Reads the committed idempotency record. Only call outside the creating transaction. */
  async findCommitted(db: Db, clientId: string, key: string): Promise<IdempotencyRecord | null> {
    const result = await db.query<IdempotencyRow>(
      `SELECT request_digest, order_id, response_status, response_body
       FROM idempotency_keys
       WHERE client_id = $1 AND idempotency_key = $2`,
      [clientId, key],
    );
    const row = result.rows[0];
    if (!row) return null;
    if (row.order_id === null || row.response_status === null || row.response_body === null) {
      throw new Error('Idempotency record is incomplete.');
    }
    return {
      requestDigest: row.request_digest,
      orderId: row.order_id,
      responseStatus: toResponseStatus(row.response_status),
      responseBody: row.response_body as Order,
    };
  }
}

function toResponseStatus(value: number | string): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(parsed)) throw new Error('Idempotency record has an invalid response status.');
  return parsed;
}
