-- Phase 2: vehicle age is a feature of the lapse-risk model.
-- Safe to run on an existing database (keeps all data):
--   psql -U postgres -d puctrack -f db/migrations/002_manufacture_year.sql
ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS manufacture_year INTEGER
  CHECK (manufacture_year IS NULL OR manufacture_year BETWEEN 1980 AND 2100);
