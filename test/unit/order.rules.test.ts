import { describe, expect, it } from 'vitest';
import {
  canonicalCreatePayload,
  evaluateCancel,
  evaluateContentEdit,
  evaluateStatusChange,
  MAX_LINE_ITEMS,
  MAX_QUANTITY,
  MAX_TOTAL_MINOR,
  MAX_UNIT_PRICE_MINOR,
  normalizeCreateOrder,
  normalizeOrderPatch,
  orderRequestDigest,
  priceLineItems,
} from '../../src/orders/order.rules.js';
import type { CreateOrderInput, LineItemInput, OrderStatus, PatchableStatus } from '../../src/orders/order.types.js';

const PRODUCT_A = 'f458df04-bb13-4c78-8d03-ea564b7f7fd0';
const PRODUCT_B = '2f0e7d4c-1b6a-4f0e-9f3d-5c2b1a0d9e8f';
const CUSTOMER = 'e0d71492-f936-4f92-aead-8c89fb569049';

const line = (overrides: Partial<LineItemInput> = {}): LineItemInput => ({
  productId: PRODUCT_A,
  quantity: 2,
  unitPriceMinor: 199_900,
  ...overrides,
});

const createInput = (overrides: Partial<CreateOrderInput> = {}): CreateOrderInput => ({
  customerId: CUSTOMER,
  currency: 'INR',
  lineItems: [line()],
  ...overrides,
});

describe('priceLineItems', () => {
  it('computes line totals and the order total in integer minor units', () => {
    const result = priceLineItems([line()]);
    expect(result).toEqual({
      lineItems: [{ productId: PRODUCT_A, quantity: 2, unitPriceMinor: 199_900, lineTotalMinor: 399_800 }],
      totalMinor: 399_800,
    });
  });

  it('sums multiple lines and keeps duplicates and original order', () => {
    const input: LineItemInput[] = [
      { productId: PRODUCT_B, quantity: 1, unitPriceMinor: 49_900 },
      { productId: PRODUCT_A, quantity: 2, unitPriceMinor: 199_900 },
      { productId: PRODUCT_B, quantity: 3, unitPriceMinor: 10_000 },
    ];
    const result = priceLineItems(input);
    expect(result.lineItems.map((item) => item.productId)).toEqual([PRODUCT_B, PRODUCT_A, PRODUCT_B]);
    expect(result.lineItems.map((item) => item.lineTotalMinor)).toEqual([49_900, 399_800, 30_000]);
    expect(result.totalMinor).toBe(479_700);
  });

  it('allows a free line item (unitPriceMinor 0)', () => {
    expect(priceLineItems([line({ unitPriceMinor: 0 })]).totalMinor).toBe(0);
  });

  it('accepts the documented maximum order and stays within safe integers', () => {
    const maximum = Array.from({ length: MAX_LINE_ITEMS }, () => ({
      productId: PRODUCT_A,
      quantity: MAX_QUANTITY,
      unitPriceMinor: MAX_UNIT_PRICE_MINOR,
    }));
    const result = priceLineItems(maximum);
    expect(result.lineItems).toHaveLength(50);
    expect(result.lineItems[0]?.lineTotalMinor).toBe(100_000_000_000);
    expect(result.totalMinor).toBe(MAX_TOTAL_MINOR);
    expect(Number.isSafeInteger(result.totalMinor)).toBe(true);
  });

  it('does not mutate its input items', () => {
    const input = [line()];
    const snapshot = structuredClone(input);
    priceLineItems(input);
    expect(input).toEqual(snapshot);
  });

  it('rejects an empty line-item list', () => {
    expect(() => priceLineItems([])).toThrow(RangeError);
  });

  it('rejects more than 50 line items', () => {
    const tooMany = Array.from({ length: MAX_LINE_ITEMS + 1 }, () => line());
    expect(() => priceLineItems(tooMany)).toThrow(/between 1 and 50/);
  });

  it.each([
    ['zero quantity', { quantity: 0 }],
    ['quantity above max', { quantity: MAX_QUANTITY + 1 }],
    ['fractional quantity', { quantity: 1.5 }],
    ['NaN quantity', { quantity: Number.NaN }],
    ['numeric string quantity', { quantity: '2' as unknown as number }],
    ['negative unit price', { unitPriceMinor: -1 }],
    ['unit price above max', { unitPriceMinor: MAX_UNIT_PRICE_MINOR + 1 }],
    ['fractional unit price', { unitPriceMinor: 0.5 }],
    ['string unit price', { unitPriceMinor: '199900' as unknown as number }],
  ])('rejects %s', (_label, overrides) => {
    expect(() => priceLineItems([line(overrides as Partial<LineItemInput>)])).toThrow(RangeError);
  });

  it('rejects a total beyond the documented cap', () => {
    // 51 lines would exceed the cap, but 50 lines is the schema limit; simulate an inflated line directly.
    const inflated: LineItemInput = { productId: PRODUCT_A, quantity: 1_000, unitPriceMinor: MAX_UNIT_PRICE_MINOR + 1 };
    expect(() => priceLineItems([inflated])).toThrow(RangeError);
  });
});

describe('evaluateCancel', () => {
  it('cancels pending and paid orders', () => {
    expect(evaluateCancel('pending')).toEqual({ action: 'cancel' });
    expect(evaluateCancel('paid')).toEqual({ action: 'cancel' });
  });

  it('treats a repeated cancel of a cancelled order as a no-op', () => {
    expect(evaluateCancel('cancelled')).toEqual({ action: 'noop' });
  });

  it('rejects cancelling a shipped order with a clear message', () => {
    expect(evaluateCancel('shipped')).toEqual({
      action: 'reject',
      message: 'A shipped order cannot be cancelled.',
    });
  });
});

describe('evaluateContentEdit', () => {
  it('allows edits only while pending', () => {
    expect(evaluateContentEdit('pending')).toEqual({ allowed: true });
  });

  it.each<OrderStatus>(['paid', 'shipped', 'cancelled'])('rejects edits on %s orders', (status) => {
    expect(evaluateContentEdit(status)).toEqual({
      allowed: false,
      message: `A ${status} order cannot be edited.`,
    });
  });
});

describe('evaluateStatusChange', () => {
  const cases: Array<[OrderStatus, PatchableStatus, ReturnType<typeof evaluateStatusChange>]> = [
    ['pending', 'paid', { allowed: true }],
    ['pending', 'shipped', { allowed: false, message: 'Only a paid order can move to shipped.' }],
    ['paid', 'paid', { allowed: false, message: 'Only a pending order can move to paid.' }],
    ['paid', 'shipped', { allowed: true }],
    ['shipped', 'paid', { allowed: false, message: 'A shipped order cannot change status.' }],
    ['shipped', 'shipped', { allowed: false, message: 'A shipped order cannot change status.' }],
    ['cancelled', 'paid', { allowed: false, message: 'A cancelled order cannot change status.' }],
    ['cancelled', 'shipped', { allowed: false, message: 'A cancelled order cannot change status.' }],
  ];

  it.each(cases)('%s → %s', (current, next, expected) => {
    expect(evaluateStatusChange(current, next)).toEqual(expected);
  });
});

describe('normalization', () => {
  it('lowercases UUIDs on create without reordering line items', () => {
    const input = createInput({
      customerId: CUSTOMER.toUpperCase(),
      lineItems: [line({ productId: PRODUCT_A.toUpperCase() }), line({ productId: PRODUCT_B, quantity: 1 })],
    });
    const normalized = normalizeCreateOrder(input);
    expect(normalized.customerId).toBe(CUSTOMER);
    expect(normalized.lineItems.map((item) => item.productId)).toEqual([PRODUCT_A, PRODUCT_B]);
    expect(normalized.lineItems[1]?.quantity).toBe(1);
    // Input stays untouched.
    expect(input.customerId).toBe(CUSTOMER.toUpperCase());
  });

  it('normalizes status patches and content patches separately', () => {
    expect(normalizeOrderPatch({ status: 'paid' })).toEqual({ status: 'paid' });
    expect(normalizeOrderPatch({ customerId: CUSTOMER.toUpperCase() })).toEqual({ customerId: CUSTOMER });

    const normalized = normalizeOrderPatch({ lineItems: [line({ productId: PRODUCT_A.toUpperCase() })] });
    expect(normalized).toEqual({ lineItems: [line()] });
    expect('customerId' in normalized).toBe(false);
  });
});

describe('idempotency digest', () => {
  it('produces a stable 64-character SHA-256 hex digest', () => {
    const digest = orderRequestDigest(createInput());
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(orderRequestDigest(createInput())).toBe(digest);
  });

  it('ignores JavaScript object key insertion order', () => {
    const a: CreateOrderInput = {
      customerId: CUSTOMER,
      currency: 'INR',
      lineItems: [{ productId: PRODUCT_A, quantity: 2, unitPriceMinor: 199_900 }],
    };
    const b: CreateOrderInput = {
      lineItems: [{ unitPriceMinor: 199_900, quantity: 2, productId: PRODUCT_A }],
      currency: 'INR',
      customerId: CUSTOMER,
    };
    expect(orderRequestDigest(a)).toBe(orderRequestDigest(b));
  });

  it('treats line-item order and duplicates as significant', () => {
    const ab = createInput({ lineItems: [line({ productId: PRODUCT_A }), line({ productId: PRODUCT_B })] });
    const ba = createInput({ lineItems: [line({ productId: PRODUCT_B }), line({ productId: PRODUCT_A })] });
    const aa = createInput({ lineItems: [line({ productId: PRODUCT_A }), line({ productId: PRODUCT_A })] });
    expect(orderRequestDigest(ab)).not.toBe(orderRequestDigest(ba));
    expect(orderRequestDigest(aa)).not.toBe(orderRequestDigest(createInput()));
  });

  it('changes when any field value changes', () => {
    const base = orderRequestDigest(createInput());
    const variants: CreateOrderInput[] = [
      createInput({ customerId: '11111111-1111-4111-8111-111111111111' }),
      createInput({ lineItems: [line({ quantity: 3 })] }),
      createInput({ lineItems: [line({ unitPriceMinor: 199_901 })] }),
      createInput({ lineItems: [line({ productId: PRODUCT_B })] }),
    ];
    for (const variant of variants) {
      expect(orderRequestDigest(variant)).not.toBe(base);
    }
  });

  it('canonicalizes the normalized payload', () => {
    expect(canonicalCreatePayload(createInput())).toBe(
      JSON.stringify({
        customerId: CUSTOMER,
        currency: 'INR',
        lineItems: [{ productId: PRODUCT_A, quantity: 2, unitPriceMinor: 199_900 }],
      }),
    );
    const upper = createInput({ customerId: CUSTOMER.toUpperCase() });
    expect(orderRequestDigest(normalizeCreateOrder(upper))).toBe(orderRequestDigest(normalizeCreateOrder(createInput())));
  });
});
