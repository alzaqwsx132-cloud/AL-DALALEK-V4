ALTER TABLE public.items
  ADD COLUMN dablak_type text CONSTRAINT items_dablak_type_check
    CHECK (dablak_type IN ('regular', 'carbonless')),
  ADD COLUMN dablak_copy_count smallint CONSTRAINT items_dablak_copy_count_check
    CHECK (dablak_copy_count BETWEEN 1 AND 4);

NOTIFY pgrst, 'reload schema';
