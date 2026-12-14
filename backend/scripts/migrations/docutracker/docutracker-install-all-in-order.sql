-- =============================================================================
-- HRMS Plaridel - DocuTracker: HISTORICAL RECONSTRUCTION (phases 01-45)
-- =============================================================================
-- PREREQUISITE:
--   A compatible historical HRMS baseline without DocuTracker.
--   Use scripts/init-schema.sql alone for a fresh installation.
--   Use pending individual migrations for an existing DocuTracker database.
--
-- This file uses psql \ir (include relative to this file) to run, in order:
--   1) docutracker-install-core.sql                    (sections 01-08)
--   2) docutracker-install-production-hardening-apply-once.sql
--   3) docutracker-install-post-production-hardening.sql (sections 10-45)
--
-- USAGE (from repo root; path must point at this file - \ir resolves next to it):
--   psql -X -d historical_sandbox -v ON_ERROR_STOP=1 -f backend/scripts/migrations/docutracker/docutracker-install-all-in-order.sql
--
-- Phase 1 checks the starting schema before writing. Use a restorable database:
-- historical phases can commit independently.
--
-- Regenerate rollups: node backend/scripts/build-docutracker-all.js
-- =============================================================================

\set ON_ERROR_STOP on
\echo 'DocuTracker phase 1/3: core (01-08)...'
\ir docutracker-install-core.sql
\echo 'DocuTracker phase 2/3: production hardening (apply once)...'
\ir docutracker-install-production-hardening-apply-once.sql
\echo 'DocuTracker phase 3/3: post production hardening (10-45)...'
\ir docutracker-install-post-production-hardening.sql
\echo 'DocuTracker install finished.'
