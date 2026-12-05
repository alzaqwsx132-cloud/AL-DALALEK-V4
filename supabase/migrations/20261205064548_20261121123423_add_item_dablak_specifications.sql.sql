/*
# Item dablak specifications

1. Purpose
- Adds two optional columns to `public.items` describing the item's dablak form:
  - `dablak_type`: 'regular' or 'carbonless' (nullable for legacy items).
  - `dablak_copy_count`: 1..4 copies (nullable).
- Values are validated by CHECK constraints at the database level.

2. Notes
- No backfill; legacy items keep NULL. A carbonless dablak with 3 copies still
  counts as one piece in stock (quantity is unchanged at the transaction level).
*/
ALTER TABLE public.items
  ADD COLUMN IF NOT EXISTS dablak_type text CONSTRAINT items_dablak_type_check
    CHECK (dablak_type IN ('regular', 'carbonless')),
  ADD COLUMN IF NOT EXISTS dablak_copy_count smallint CONSTRAINT items_dablak_copy_count_check
    CHECK (dablak_copy_count BETWEEN 1 AND 4);

NOTIFY pgrst, 'reload schema';