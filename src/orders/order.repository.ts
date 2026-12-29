import type { Pool, PoolClient } from 'pg';
import type { LineItem, Order, OrderStatus } from './order.types.js';

export type Db = Pool | PoolClient;

interface OrderWithItemsRow {
  id: string;
  customer_id: string;
  currency: 'INR';
  status: OrderStatus;
  total_minor: string;
  created_at: Date;
  updated_at: Date;
  items: Array<{ productId: string; quantity: number; unitPriceMinor: number }>;
}

export interface LockedOrderRow {
  id: string;
  status: OrderStatus;
}

export interface NewOrderRecord {
  id: string;
  customerId: string;
  currency: 'INR';
  status: OrderStatus;
  totalMinor: number;
  lineItems: LineItem[];
  createdAt: Date;
  updatedAt: Date;
}

export interface OrderUpdateRecord {
  id: string;
  customerId: string;
  status: OrderStatus;
  totalMinor: number;
  updatedAt: Date;
}

function toSafeInteger(value: string | number, field: string): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`Database returned a value outside the safe integer range for ${field}.`);
  }
  return parsed;
}

/** Converts a joined order row into the public Order shape and checks stored totals. */
function mapOrderRow(row: OrderWithItemsRow): Order {
  const lineItems: LineItem[] = row.items.map((item) => {
    const quantity = toSafeInteger(item.quantity, 'quantity');
    const unitPriceMinor = toSafeInteger(item.unitPriceMinor, 'unitPriceMinor');
    return {
      productId: item.productId,
      quantity,
      unitPriceMinor,
      lineTotalMinor: quantity * unitPriceMinor,
    };
  });
  const totalMinor = toSafeInteger(row.total_minor, 'totalMinor');
  const computedTotal = lineItems.reduce((sum, item) => sum + item.lineTotalMinor, 0);
  if (computedTotal !== totalMinor) {
    throw new Error('Stored order total does not match its line items.');
  }

  return {
    id: row.id,
    customerId: row.customer_id,
    currency: row.currency,
    lineItems,
    totalMinor,
    status: row.status,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

const ORDER_SELECT = `
  SELECT
    o.id,
    o.customer_id,
    o.currency,
    o.status,
    o.total_minor,
    o.created_at,
    o.updated_at,
    COALESCE(
      json_agg(
        json_build_object(
          'productId', i.product_id,
          'quantity', i.quantity,
          'unitPriceMinor', i.unit_price_minor
        )
        ORDER BY i.position
      ) FILTER (WHERE i.order_id IS NOT NULL),
      '[]'::json
    ) AS items
  FROM orders o
  LEFT JOIN order_items i ON i.order_id = o.id
  WHERE o.id = $1
  GROUP BY o.id
`;

export class OrderRepository {
  async findById(db: Db, id: string): Promise<Order | null> {
    // One statement gives a consistent order + items snapshot.
    const result = await db.query<OrderWithItemsRow>(ORDER_SELECT, [id]);
    const row = result.rows[0];
    return row ? mapOrderRow(row) : null;
  }

  async lockById(client: PoolClient, id: string): Promise<LockedOrderRow | null> {
    const result = await client.query<LockedOrderRow>('SELECT id, status FROM orders WHERE id = $1 FOR UPDATE', [
      id,
    ]);
    return result.rows[0] ?? null;
  }

  async insertOrder(client: PoolClient, record: NewOrderRecord): Promise<void> {
    await client.query(
      `INSERT INTO orders (id, customer_id, currency, status, total_minor, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        record.id,
        record.customerId,
        record.currency,
        record.status,
        record.totalMinor,
        record.createdAt,
        record.updatedAt,
      ],
    );
  }

  /** Inserts items in array order, deriving position from WITH ORDINALITY. */
  async insertItems(client: PoolClient, orderId: string, items: readonly LineItem[]): Promise<void> {
    await client.query(
      `INSERT INTO order_items (order_id, position, product_id, quantity, unit_price_minor)
       SELECT $1, ord - 1, product_id, quantity, unit_price_minor
       FROM unnest($2::uuid[], $3::int[], $4::bigint[])
         WITH ORDINALITY AS t(product_id, quantity, unit_price_minor, ord)`,
      [
        orderId,
        items.map((item) => item.productId),
        items.map((item) => item.quantity),
        items.map((item) => item.unitPriceMinor),
      ],
    );
  }

  async replaceItems(client: PoolClient, orderId: string, items: readonly LineItem[]): Promise<void> {
    await client.query('DELETE FROM order_items WHERE order_id = $1', [orderId]);
    await this.insertItems(client, orderId, items);
  }

  async updateOrder(client: PoolClient, update: OrderUpdateRecord): Promise<void> {
    await client.query(
      `UPDATE orders
       SET customer_id = $2, status = $3, total_minor = $4, updated_at = $5
       WHERE id = $1`,
      [update.id, update.customerId, update.status, update.totalMinor, update.updatedAt],
    );
  }
}
