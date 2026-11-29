CREATE TABLE offers (
  id UUID PRIMARY KEY,
  merchant_id UUID NOT NULL,
  title TEXT NOT NULL CHECK (length(btrim(title)) > 0),
  description TEXT NOT NULL DEFAULT '',
  original_price INTEGER NOT NULL CHECK (original_price > 0),
  price INTEGER NOT NULL CHECK (price > 0 AND price < original_price),
  total_quantity INTEGER NOT NULL CHECK (total_quantity > 0),
  remaining_quantity INTEGER NOT NULL CHECK (remaining_quantity >= 0 AND remaining_quantity <= total_quantity),
  sale_start_at TIMESTAMPTZ NOT NULL,
  pickup_start_at TIMESTAMPTZ NOT NULL,
  pickup_end_at TIMESTAMPTZ NOT NULL,
  CHECK (sale_start_at < pickup_start_at AND pickup_start_at < pickup_end_at),
  status TEXT NOT NULL CHECK (status IN ('DRAFT', 'PUBLISHED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX offers_published_list_idx ON offers (created_at DESC, id DESC) WHERE status = 'PUBLISHED';

CREATE TABLE reservations (
  order_id UUID PRIMARY KEY,
  offer_id UUID NULL REFERENCES offers(id),
  requested_offer_id UUID NOT NULL,
  buyer_id UUID NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  request_fingerprint TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('ALLOCATED', 'RELEASED', 'REJECTED')),
  snapshot JSONB NULL,
  rejection_http_status INTEGER NULL CHECK (rejection_http_status IN (404, 409)),
  rejection_code TEXT NULL,
  rejection_message TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    (state IN ('ALLOCATED', 'RELEASED') AND offer_id IS NOT NULL AND snapshot IS NOT NULL AND rejection_http_status IS NULL AND rejection_code IS NULL AND rejection_message IS NULL)
    OR
    (state = 'REJECTED' AND snapshot IS NULL AND rejection_http_status IS NOT NULL AND rejection_code IS NOT NULL AND rejection_message IS NOT NULL)
  )
);
