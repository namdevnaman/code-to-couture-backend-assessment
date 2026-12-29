import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { AppError } from '../http/errors.js';
import { IdempotencyRepository } from './idempotency.repository.js';
import { OrderRepository } from './order.repository.js';
import {
  evaluateCancel,
  evaluateContentEdit,
  evaluateStatusChange,
  normalizeCreateOrder,
  normalizeOrderPatch,
  orderRequestDigest,
  priceLineItems,
} from './order.rules.js';
import type { CreateOrderInput, CreateOrderResult, Order, OrderPatch } from './order.types.js';

export interface OrderServiceOptions {
  /** Stable client identifier used to scope idempotency keys. */
  idempotencyClientId: string;
}

const ORDER_NOT_FOUND_MESSAGE = 'This order does not exist.';
const NOT_FOUND = (): AppError => new AppError(404, 'ORDER_NOT_FOUND', ORDER_NOT_FOUND_MESSAGE);
const INVALID_TRANSITION = (message: string): AppError => new AppError(409, 'INVALID_ORDER_TRANSITION', message);
const IDEMPOTENCY_CONFLICT = (): AppError =>
  new AppError(409, 'IDEMPOTENCY_KEY_REUSED', 'This idempotency key was used with a different order.');

function priceOrValidationError(items: Parameters<typeof priceLineItems>[0]): ReturnType<typeof priceLineItems> {
  try {
    return priceLineItems(items);
  } catch (error) {
    if (error instanceof RangeError) {
      throw new AppError(400, 'VALIDATION_ERROR', error.message);
    }
    throw error;
  }
}

async function rollbackQuietly(client: PoolClient): Promise<void> {
  try {
    await client.query('ROLLBACK');
  } catch {
    // The connection is already unusable; releasing it discards it.
  }
}

export class OrderService {
  constructor(
    private readonly pool: Pool,
    private readonly orders: OrderRepository,
    private readonly idempotency: IdempotencyRepository,
    private readonly options: OrderServiceOptions,
  ) {}

  async createOrder(input: CreateOrderInput, idempotencyKey?: string): Promise<CreateOrderResult> {
    const normalized = normalizeCreateOrder(input);
    const priced = priceOrValidationError(normalized.lineItems);
    const now = new Date();
    const orderId = randomUUID();

    if (idempotencyKey === undefined) {
      const order = await this.inTransaction((client) =>
        this.insertOrderRows(client, normalized, priced, orderId, now),
      );
      return { order, replayed: false };
    }

    const requestDigest = orderRequestDigest(normalized);
    const clientId = this.options.idempotencyClientId;
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      const reserved = await this.idempotency.reserve(client, {
        clientId,
        key: idempotencyKey,
        requestDigest,
        createdAt: now,
      });

      if (reserved) {
        // Order rows and the completed idempotency record commit together. Any
        // failure rolls back the reservation too, so the client can retry safely.
        const order = await this.insertOrderRows(client, normalized, priced, orderId, now);
        await this.idempotency.complete(client, {
          clientId,
          key: idempotencyKey,
          orderId: order.id,
          responseStatus: 201,
          responseBody: order,
        });
        await client.query('COMMIT');
        return { order, replayed: false };
      }

      // Nothing was written; release the transaction before reading the winner's committed row.
      await client.query('ROLLBACK');
    } catch (error) {
      await rollbackQuietly(client);
      throw error;
    } finally {
      client.release();
    }

    const existing = await this.idempotency.findCommitted(this.pool, clientId, idempotencyKey);
    if (!existing) {
      throw new Error('Idempotency reservation conflicted but no committed record was found.');
    }
    if (existing.requestDigest !== requestDigest) throw IDEMPOTENCY_CONFLICT();
    return { order: existing.responseBody, replayed: true };
  }

  private async inTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await rollbackQuietly(client);
      throw error;
    } finally {
      client.release();
    }
  }

  /** Inserts the order and its items inside the caller's open transaction. */
  private async insertOrderRows(
    client: PoolClient,
    input: CreateOrderInput,
    priced: ReturnType<typeof priceLineItems>,
    orderId: string,
    now: Date,
  ): Promise<Order> {
    await this.orders.insertOrder(client, {
      id: orderId,
      customerId: input.customerId,
      currency: input.currency,
      status: 'pending',
      totalMinor: priced.totalMinor,
      lineItems: priced.lineItems,
      createdAt: now,
      updatedAt: now,
    });
    await this.orders.insertItems(client, orderId, priced.lineItems);
    const created = await this.orders.findById(client, orderId);
    if (!created) throw new Error('Inserted order could not be read back.');
    return created;
  }

  async getOrder(id: string): Promise<Order> {
    const order = await this.orders.findById(this.pool, id);
    if (!order) throw NOT_FOUND();
    return order;
  }

  async updateOrder(id: string, patch: OrderPatch): Promise<Order> {
    const normalized = normalizeOrderPatch(patch);
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      const locked = await this.orders.lockById(client, id);
      if (!locked) throw NOT_FOUND();

      const existing = await this.orders.findById(client, id);
      if (!existing) throw new Error('Locked order could not be read back.');

      const updatedAt = new Date();
      if ('status' in normalized) {
        const decision = evaluateStatusChange(locked.status, normalized.status);
        if (!decision.allowed) throw INVALID_TRANSITION(decision.message);
        await this.orders.updateOrder(client, {
          id,
          customerId: existing.customerId,
          status: normalized.status,
          totalMinor: existing.totalMinor,
          updatedAt,
        });
      } else {
        const decision = evaluateContentEdit(locked.status);
        if (!decision.allowed) throw INVALID_TRANSITION(decision.message);
        if (normalized.customerId === undefined && normalized.lineItems === undefined) {
          throw new AppError(400, 'VALIDATION_ERROR', 'The request failed validation.');
        }

        const customerId = normalized.customerId ?? existing.customerId;
        let totalMinor = existing.totalMinor;
        let replacementItems = null;

        if (normalized.lineItems !== undefined) {
          const priced = priceOrValidationError(normalized.lineItems);
          totalMinor = priced.totalMinor;
          replacementItems = priced.lineItems;
        }

        await this.orders.updateOrder(client, {
          id,
          customerId,
          status: locked.status,
          totalMinor,
          updatedAt,
        });
        // Delete + insert happen in the same transaction as the order update, so a
        // failure part-way leaves the previous items and total untouched.
        if (replacementItems !== null) {
          await this.orders.replaceItems(client, id, replacementItems);
        }
      }

      const updated = await this.orders.findById(client, id);
      if (!updated) throw new Error('Updated order could not be read back.');
      await client.query('COMMIT');
      return updated;
    } catch (error) {
      await rollbackQuietly(client);
      throw error;
    } finally {
      client.release();
    }
  }

  async cancelOrder(id: string): Promise<Order> {
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      const locked = await this.orders.lockById(client, id);
      if (!locked) throw NOT_FOUND();

      const existing = await this.orders.findById(client, id);
      if (!existing) throw new Error('Locked order could not be read back.');

      const decision = evaluateCancel(locked.status);
      if (decision.action === 'reject') throw INVALID_TRANSITION(decision.message);

      if (decision.action === 'noop') {
        // Repeated cancel returns the saved order and timestamp without writing.
        await client.query('COMMIT');
        return existing;
      }

      await this.orders.updateOrder(client, {
        id,
        customerId: existing.customerId,
        status: 'cancelled',
        totalMinor: existing.totalMinor,
        updatedAt: new Date(),
      });

      const updated = await this.orders.findById(client, id);
      if (!updated) throw new Error('Cancelled order could not be read back.');
      await client.query('COMMIT');
      return updated;
    } catch (error) {
      await rollbackQuietly(client);
      throw error;
    } finally {
      client.release();
    }
  }
}
