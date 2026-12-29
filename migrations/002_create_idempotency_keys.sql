CREATE TABLE idempotency_keys (
  client_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_digest TEXT NOT NULL CHECK (request_digest ~ '^[0-9a-f]{64}$'),
  order_id UUID REFERENCES orders (id),
  response_status SMALLINT,
  response_body JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, idempotency_key),
  CHECK (
    (order_id IS NULL AND response_status IS NULL AND response_body IS NULL)
    OR (order_id IS NOT NULL AND response_status IS NOT NULL AND response_body IS NOT NULL)
  )
);
