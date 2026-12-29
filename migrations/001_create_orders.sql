CREATE TABLE orders (
  id UUID PRIMARY KEY,
  customer_id UUID NOT NULL,
  currency TEXT NOT NULL CHECK (currency = 'INR'),
  status TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'shipped', 'cancelled')),
  total_minor BIGINT NOT NULL CHECK (total_minor >= 0 AND total_minor <= 5000000000000),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  CHECK (updated_at >= created_at)
);

CREATE TABLE order_items (
  order_id UUID NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0 AND position < 50),
  product_id UUID NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity >= 1 AND quantity <= 1000),
  unit_price_minor BIGINT NOT NULL CHECK (unit_price_minor >= 0 AND unit_price_minor <= 100000000),
  PRIMARY KEY (order_id, position)
);
