# Catalog migrations

Versioned SQL migrations for the Catalog service (`@frc/catalog`).

- `001_catalog.sql`: creates `offers` (price/window/quantity integrity checks and published listing partial index) and `reservations` (atomic allocation/release/rejection state tracking by `order_id`).
