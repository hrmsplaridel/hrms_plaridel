# DocuTracker SQL

This directory contains only DocuTracker-owned PostgreSQL schemas, migrations,
seeds, verification scripts, fixes, and generated installers.

## Choose the installation path

**Fresh HRMS database.** Run the shared initializer once on an empty database.
It installs the current DocuTracker schema, including Migration 45 and the
shared `primary_reviewer_designations` prerequisite.

```powershell
psql -X -d NEW_DATABASE -v ON_ERROR_STOP=1 -f backend/scripts/init-schema.sql
```

**Existing DocuTracker database.** Identify its installed migration level and
apply only the pending individual migrations in order. For example, a database
verified through Migration 40 takes migrations 41–45 in this order:

1. `migrate-docutracker-external-registration-v1.sql`
2. `migrate-docutracker-dynamic-signatures-v1.sql`
3. `migrate-docutracker-signature-enrollment-v1.sql`
4. `migrate-docutracker-oic-designations-v1.sql`
5. `migrate-docutracker-oic-step-scope-v1.sql`

On an already-current database, use the read-only schema check. Repeat an
individual migration only when its deployment instructions permit it. Legacy
HRMS installations missing `primary_reviewer_designations` must first apply
`backend/scripts/migrations/dtr/20261009_employee_primary_reviewers.sql`.

```powershell
node backend/scripts/check-docutracker-schema.js
```

**Historical reconstruction.** The all-in-order installer reproduces the old
DocuTracker sequence from sections 01–45. Its starting point is a compatible
HRMS baseline with the prerequisite extensions and source-module tables, before
any DocuTracker tables or views exist. Use a restorable database. The phase
guards reject already-installed or incompatible starting schemas before applying
that phase. Historical SQL statements can commit independently.

```powershell
psql -X -d HISTORICAL_SANDBOX -v ON_ERROR_STOP=1 -f backend/scripts/migrations/docutracker/docutracker-install-all-in-order.sql
```

The historical sequence ends at its Migration 45 artifact. Its workflow step
constraint supports the historical reviewer sources. The current shared
initializer also supports `final_hr_reviewers` and `active_mayor` and includes
later workflow tables, Locator signatures, and the shared signature security
schema. Use the fresh or incremental path for current deployments.

## Generated installers

```powershell
node backend/scripts/build-docutracker-all.js
node backend/scripts/build-docutracker-all.js --check
```

The generator owns the installer entry points, phase preflight, and ordering.
Generated sections embed their listed source SQL files in sequence.
