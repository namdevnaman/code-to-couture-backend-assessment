export const ORDER_STATUSES = ['pending', 'paid', 'shipped', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** Statuses a client may request through PATCH /v1/orders/{orderId}. */
export const PATCHABLE_STATUSES = ['paid', 'shipped'] as const;
export type PatchableStatus = (typeof PATCHABLE_STATUSES)[number];

export type Currency = 'INR';

export interface LineItemInput {
  productId: string;
  quantity: number;
  unitPriceMinor: number;
}

export interface LineItem extends LineItemInput {
  lineTotalMinor: number;
}

export interface CreateOrderInput {
  customerId: string;
  currency: Currency;
  lineItems: LineItemInput[];
}

export interface ContentPatch {
  customerId?: string;
  lineItems?: LineItemInput[];
}

export interface StatusPatch {
  status: PatchableStatus;
}

export type OrderPatch = StatusPatch | ContentPatch;

export interface Order {
  id: string;
  customerId: string;
  currency: Currency;
  lineItems: LineItem[];
  totalMinor: number;
  status: OrderStatus;
  createdAt: string;
  updatedAt: string;
}

export interface PricedLineItems {
  lineItems: LineItem[];
  totalMinor: number;
}

export interface CreateOrderResult {
  order: Order;
  replayed: boolean;
}
