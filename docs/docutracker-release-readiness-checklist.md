# DocuTracker Release Readiness Checklist

The December 18, 2026 user acceptance passed, including Upload Background and
Printing. See the [acceptance record](docutracker-workflow-ui-manual-acceptance-checklist.md).
The user also reported **8/8 PASS** on the Scan & Register printed-QR follow-up
on December 18. This enhancement uses existing schema and requires no migration.
Use the checks below for each deployment target and for separately approved
operational changes.

## P0 - Blockers

### 1) Schema parity (mandatory)

- [ ] Run the read-only schema preflight before DocuTracker deployment or testing:
  `node backend/scripts/check-docutracker-schema.js`
  (from `backend/`: `npm run docutracker:schema-check`).
  It only reads PostgreSQL catalogs. It does not run migrations.
  A fresh database receives `primary_reviewer_designations` from `backend/scripts/init-schema.sql`.
  Older databases that lack this table need the DTR migration
  `backend/scripts/migrations/dtr/20261009_employee_primary_reviewers.sql`.
- [ ] Run: `backend/scripts/migrations/docutracker/verify-docutracker-source-parity.sql`
- [ ] Required source tables exist:
  - [ ] `training_daily_reports`
  - [ ] `leave_requests`
  - [ ] `overtime_requests`
  - [ ] `recruitment_applications`
- [ ] Required DocuTracker tables exist:
  - [ ] `docutracker_documents`
  - [ ] `docutracker_permissions`
  - [ ] `docutracker_routing_configs`
  - [ ] `docutracker_routing_records`
  - [ ] `docutracker_document_history`
  - [ ] `docutracker_notifications`

The verified release needs no additional database migration. A fresh database
uses `backend/scripts/init-schema.sql`. For a supported older database, confirm
the installed baseline and apply only the missing approved migrations in order.
Migration 45 is the latest numbered DocuTracker migration in this release. The
historical all-in-order installer is for reconstruction from a pre-DocuTracker
HRMS baseline. Follow the [SQL installation guide](../backend/scripts/migrations/docutracker/README.md).

Check that the target already has the Printed Form template ownership column
`docutracker_print_template_versions.document_type` and the document snapshot
schema from migrations 34 and 37. The catalog preflight checks a defined
subset of the schema. Also confirm the attachment and confidentiality baseline,
the workflow-occurrence and exact-step OIC schema, and the shared signature
security schema and keyring. Existing installations missing shared signature
security follow its [separate deployment procedure](../backend/scripts/migrations/docutracker/SIGNATURE_SECURITY_DEPLOYMENT.md).
The two closeout fixture fixes require no database action on an installed system.

### 2) Permission baseline (mandatory)

- [ ] Verify the approved permission baseline. Use
  `backend/scripts/migrations/docutracker/seed-docutracker-permission-baseline.sql`
  only for a target that needs the seed and has approval for the change.
- [ ] Confirm role matrix loaded (employee/hr/supervisor/admin + aliases)
- [ ] Validate selected-employee override behavior in setup screen

## P1 - Security and Behavior

### 3) Restriction matrix

- [ ] Execute all 7 cases from `docs/docutracker-restriction-test-matrix.md`
- [ ] Archive screenshot/API evidence for each case
- [ ] Resolve any failed case before proceeding

### 4) Workflow integrity

- [ ] Non-holder transition protection verified
- [ ] Invalid status transitions blocked
- [ ] Next-step assignee validation passes
- [ ] Last-step approve ends workflow correctly
- [ ] Return action routes to valid previous assignee

### Strict signature enrollment — pending operational readiness

The accepted operating baseline is `warn` with uploaded enrollment disabled.
Before enabling `enforce`, obtain separate operational approval and verify
active signers have verified personal enrollment. Include the Mayor and
authorized exact-step OIC delegates, test the affected signing routes with
representative accounts in a controlled environment, and confirm support and
recovery procedures for a signer who cannot complete enrollment. Preserve the
existing signature evidence and keyring throughout.

## P2 - UX and Handoff

### 5) UX consistency

- [ ] User-facing Leave terminology is consistent
- [ ] No duplicated controls (create/refresh/filter)
- [ ] Ownership distinction visible (`Mine`, `Assigned to me`)
- [ ] Mobile and desktop layouts free from overflow issues

### 6) Known limitations

- [ ] Missing source-table warning behavior documented
- [ ] Source-backed rows open in source module (not DocuTracker detail) documented
- [ ] Verify local camera permissions on supported browsers and Android.
  Browser camera access typically requires HTTPS or localhost. Keep typed
  tracking lookup, upload, and manual registration available as fallbacks.
- [ ] Confirm the target's OCR dependencies and languages. Scan results are
  suggestions, and employees must review them before registration. Compact
  label output depends on the printer's paper-size support. A4 labels remain
  available on standard office printers.
- [ ] Explain that permanent labels identify registered documents. A scan in
  Receive Physical finds an authorized pending handoff and still requires
  possession confirmation. One-time handoff QR codes remain transfer-specific.

### 7) Go-live and rollback

#### Go-live

1. Confirm the deployment database, backup, approved schema baseline, and
   permission configuration. Apply an approved migration only if the target
   needs it.
2. Confirm the service account can read the signature keyring and access the
   configured managed attachment storage. Keep HTTPS enabled for deployed clients.
3. For OIC memo and registration OCR, confirm Tesseract and Poppler's `pdftotext`, `pdftoppm`, and
   `pdfinfo` run under the backend service account. Use PATH or set
   `DOCUTRACKER_OCR_TESSERACT_BIN`, `DOCUTRACKER_OCR_PDFTOTEXT_BIN`,
   `DOCUTRACKER_OCR_PDFTOPPM_BIN`, and `DOCUTRACKER_OCR_PDFINFO_BIN` in the
   service configuration. Install the languages selected by
   `DOCUTRACKER_OCR_LANGUAGES` (default `eng`). Set `DOCUTRACKER_OCR_TESSDATA_DIR`
   for a custom language-data location and ensure the OCR temp directory is
   writable (`DOCUTRACKER_OCR_TEMP_DIR` if set). Confirm
   `DOCUTRACKER_OCR_ENABLED` where OCR is required.
4. Deploy compatible backend and Flutter builds. Verify startup logs,
   `/health`, and `/health/db`. Run approved smoke checks with representative
   admin and employee accounts.

#### Rollback

1. Re-deploy previous backend artifact.
2. Revert to previous frontend build.
3. Keep DB data intact (no destructive rollback by default).
4. Disable DocuTracker source-sync usage operationally until fix is applied.

## Sign-off

- QA Lead: __________________ Date: __________
- Product Owner: ____________ Date: __________
- Tech Lead: _________________ Date: __________
