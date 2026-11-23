CREATE TABLE users (
  id UUID PRIMARY KEY,
  email VARCHAR(254) NOT NULL CONSTRAINT users_email_key UNIQUE,
  display_name VARCHAR(120) NOT NULL CHECK (length(btrim(display_name)) > 0),
  password_hash TEXT NOT NULL,
  roles TEXT[] NOT NULL CHECK (roles <@ ARRAY['BUYER','MERCHANT']::TEXT[] AND roles @> ARRAY['BUYER']::TEXT[]),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (email = lower(btrim(email)))
);
