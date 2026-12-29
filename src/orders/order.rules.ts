import { createHash } from 'node:crypto';
import type {
  ContentPatch,
  CreateOrderInput,
  LineItem,
  LineItemInput,
  OrderPatch,
  OrderStatus,
  PatchableStatus,
  PricedLineItems,
} from './order.types.js';

export const CURRENCY = 'INR' as const;
export const MAX_LINE_ITEMS = 50;
export const MAX_QUANTITY = 1_000;
export const MAX_UNIT_PRICE_MINOR = 100_000_000;
export const MAX_TOTAL_MINOR = 5_000_000_000_000;

/**
 * Computes line totals and the order total in integer minor units. Rejects
 * anything that is not a safe integer so money never loses precision.
 */
export function priceLineItems(items: readonly LineItemInput[]): PricedLineItems {
  if (items.length < 1 || items.length > MAX_LINE_ITEMS) {
    throw new RangeError(`An order must contain between 1 and ${MAX_LINE_ITEMS} line items.`);
  }

  let totalMinor = 0;
  const lineItems: LineItem[] = items.map((item, index) => {
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > MAX_QUANTITY) {
      throw new RangeError(`lineItems[${index}].quantity must be an integer between 1 and ${MAX_QUANTITY}.`);
    }
    if (
      !Number.isSafeInteger(item.unitPriceMinor) ||
      item.unitPriceMinor < 0 ||
      item.unitPriceMinor > MAX_UNIT_PRICE_MINOR
    ) {
      throw new RangeError(
        `lineItems[${index}].unitPriceMinor must be an integer between 0 and ${MAX_UNIT_PRICE_MINOR}.`,
      );
    }

    const lineTotalMinor = item.quantity * item.unitPriceMinor;
    totalMinor += lineTotalMinor;
    if (!Number.isSafeInteger(totalMinor) || totalMinor > MAX_TOTAL_MINOR) {
      throw new RangeError(`Order total must not exceed ${MAX_TOTAL_MINOR} minor units.`);
    }

    return {
      productId: item.productId,
      quantity: item.quantity,
      unitPriceMinor: item.unitPriceMinor,
      lineTotalMinor,
    };
  });

  return { lineItems, totalMinor };
}

export type CancelDecision =
  | { action: 'cancel' }
  | { action: 'noop' }
  | { action: 'reject'; message: string };

/** pending/paid can be cancelled; cancelled is an idempotent no-op; shipped is final. */
export function evaluateCancel(current: OrderStatus): CancelDecision {
  switch (current) {
    case 'pending':
    case 'paid':
      return { action: 'cancel' };
    case 'cancelled':
      return { action: 'noop' };
    case 'shipped':
      return { action: 'reject', message: 'A shipped order cannot be cancelled.' };
  }
}

export type Decision = { allowed: true } | { allowed: false; message: string };

/** Only pending orders accept customer or line-item edits. */
export function evaluateContentEdit(current: OrderStatus): Decision {
  if (current === 'pending') return { allowed: true };
  return { allowed: false, message: `A ${current} order cannot be edited.` };
}

/** Forward-only transitions: pending → paid → shipped. Cancelled and shipped are terminal. */
export function evaluateStatusChange(current: OrderStatus, next: PatchableStatus): Decision {
  if (current === 'shipped' || current === 'cancelled') {
    return { allowed: false, message: `A ${current} order cannot change status.` };
  }
  if (next === 'paid' && current !== 'pending') {
    return { allowed: false, message: 'Only a pending order can move to paid.' };
  }
  if (next === 'shipped' && current !== 'paid') {
    return { allowed: false, message: 'Only a paid order can move to shipped.' };
  }
  return { allowed: true };
}

/** Lowercases UUIDs so the same logical request always hashes identically. */
export function normalizeCreateOrder(input: CreateOrderInput): CreateOrderInput {
  return {
    customerId: input.customerId.toLowerCase(),
    currency: input.currency,
    lineItems: input.lineItems.map((item) => ({
      productId: item.productId.toLowerCase(),
      quantity: item.quantity,
      unitPriceMinor: item.unitPriceMinor,
    })),
  };
}

/** Normalizes UUIDs in a PATCH payload while preserving whether lineItems were supplied. */
export function normalizeOrderPatch(patch: OrderPatch): OrderPatch {
  if ('status' in patch) return { status: patch.status };

  const normalized: ContentPatch = {};
  if (patch.customerId !== undefined) normalized.customerId = patch.customerId.toLowerCase();
  if (patch.lineItems !== undefined) {
    normalized.lineItems = patch.lineItems.map((item) => ({
      productId: item.productId.toLowerCase(),
      quantity: item.quantity,
      unitPriceMinor: item.unitPriceMinor,
    }));
  }
  return normalized;
}

/**
 * Canonical representation used for idempotency digests. Key order is fixed and
 * line-item order is preserved, because [A, B] is a different order from [B, A].
 */
export function canonicalCreatePayload(input: CreateOrderInput): string {
  return JSON.stringify({
    customerId: input.customerId,
    currency: input.currency,
    lineItems: input.lineItems.map((item) => ({
      productId: item.productId,
      quantity: item.quantity,
      unitPriceMinor: item.unitPriceMinor,
    })),
  });
}

/** SHA-256 hex digest of the normalized create payload. */
export function orderRequestDigest(input: CreateOrderInput): string {
  return createHash('sha256').update(canonicalCreatePayload(input), 'utf8').digest('hex');
}
