# DocuTracker Database Schema

Complete database schema for the DocuTracker module. Run migrations in order.

## Tables Overview

| Table | Purpose |
|-------|---------|
| docutracker_documents | Main document records |
| docutracker_routing_records | Per-step routing tracking |
| docutracker_document_history | Audit trail, overdue/escalation logs |
| docutracker_permissions | System-level role/user security permissions; not workflow routing |
| docutracker_official_signatories | Effective-dated Leave Credit Certifier, DTR Office-hours Verifier, and DTR HR Report Officer assignments; the Mayor is resolved automatically from active accounts |
| docutracker_routing_configs | Workflow definitions per document type |
| docutracker_workflow_steps | Normalized workflow steps per type and version |
| docutracker_workflow_step_assignees | Selected users assigned to each workflow step |
| docutracker_escalation_configs | Escalation rules per type/department |
| docutracker_notifications | User notifications |
| docutracker_document_contents | Versioned A4 page content stored as Quill Delta JSON |
| docutracker_signature_assets | Private drawn/uploaded signature images owned by users |
| docutracker_signature_fields | Page placement, assigned signer, signed date, and lock state |
| docutracker_leave_signatures | Fixed signature slots linked to authoritative DTR leave requests |
| docutracker_rsp_source_signatures | Assigned and signed fields linked to allowlisted saved RSP and L&D forms; legacy table name retained for compatibility |

## docutracker_documents

| Column | Type | Description |
|--------|------|-------------|
| id | UUID | Primary key |
| document_number | TEXT | Unique (e.g. DOC-2025-0001) |
| document_type | TEXT | memo, purchaseRequest, etc. |
| title | TEXT | Document title |
| description | TEXT | Optional description |
| file_path | TEXT | Storage path |
| file_name | TEXT | Original filename |
| created_by | UUID | Creator user ID |
| originating_department_id | UUID | Creator's department on the creation date (FK departments, SET NULL); drives the submitter Department Head step and the department queue |
| created_at | TIMESTAMPTZ | Creation time |
| updated_at | TIMESTAMPTZ | Last update |
| current_step | INT | Workflow step (1-based) |
| status | TEXT | pending, inReview, approved, rejected, returned, overdue, escalated |
| sent_time | TIMESTAMPTZ | When sent to current reviewer |
| deadline_time | TIMESTAMPTZ | Review deadline |
| reviewed_time | TIMESTAMPTZ | When reviewed |
| current_holder_id | UUID | Current assignee |
| escalation_level | INT | 0 = none |
| needs_admin_intervention | BOOLEAN | Max escalation reached |

## docutracker_document_history

| Column | Type | Description |
|--------|------|-------------|
| id | UUID | Primary key |
| document_id | UUID | FK to documents |
| action | TEXT | created, assigned, approved, rejected, returned, forwarded, escalated, signed, remark |
| actor_id | UUID | Who performed action |
| actor_name | TEXT | Joined display name |
| from_step | INT | Previous step |
| to_step | INT | New step |
| from_status | TEXT | Previous status |
| to_status | TEXT | New status |
| remarks | TEXT | Comments |
| is_overdue_log | BOOLEAN | Missed deadline log |
| is_escalation_log | BOOLEAN | Escalation event |
| escalation_level | INT | Level when escalated |
| created_at | TIMESTAMPTZ | When logged |

## docutracker_escalation_configs

| Column | Type | Description |
|--------|------|-------------|
| id | UUID | Primary key |
| document_type | TEXT | memo, purchaseRequest |
| department_id | TEXT | Optional department filter |
| escalation_target_role | TEXT | Role to escalate to |
| escalation_delay_minutes | INT | Minutes after deadline |
| max_escalation_level | INT | Max levels before admin flag |
| notify_original_sender | BOOLEAN | Notify creator on escalate |

## docutracker_notifications

| Column | Type | Description |
|--------|------|-------------|
| id | UUID | Primary key |
| document_id | UUID | FK to documents |
| user_id | UUID | Recipient |
| type | TEXT | assigned, deadline_near, overdue, escalated, returned, rejected |
| title | TEXT | Notification title |
| body | TEXT | Notification body |
| read | BOOLEAN | Read status |

## docutracker_document_contents

| Column | Type | Description |
|--------|------|-------------|
| document_id | UUID | Primary key and FK to DocuTracker document |
| format_version | INT | Stored builder format version; version 2 uses the official printable `assets/forms/a4_letter.pdf` full-page Municipality/HRMD letterhead |
| pages | JSONB | Array of A4 pages; each page contains Quill Delta operations |
| page_size | TEXT | Fixed to A4 |
| margins | JSONB | Normalized page margins |
| revision | INT | Optimistic concurrency revision |
| updated_by | UUID | Last authenticated editor |
| created_at | TIMESTAMPTZ | Creation time |
| updated_at | TIMESTAMPTZ | Last confirmed save time |

## docutracker_signature_assets

| Column | Type | Description |
|--------|------|-------------|
| id | UUID | Primary key |
| owner_user_id | UUID | User who owns and may reuse the signature |
| image_bytes | BYTEA | Validated PNG or JPEG data, maximum 2 MB |
| mime_type | TEXT | image/png or image/jpeg |
| source_type | TEXT | drawn or uploaded |
| display_name | TEXT | Optional owner-visible label |
| is_saved | BOOLEAN | Whether it appears in the owner's saved signatures |
| created_at | TIMESTAMPTZ | Creation time |
| updated_at | TIMESTAMPTZ | Last update |

Setting `is_saved` to false removes an asset from the owner's reusable library.
The asset row remains available to existing signed document and leave-form
records, so historical signatures never disappear when a user removes a
library entry.

## docutracker_signature_fields

| Column | Type | Description |
|--------|------|-------------|
| id | UUID | Primary key |
| document_id | UUID | Document containing the signature field |
| page_number | INT | One-based A4 page number |
| position_x | DOUBLE PRECISION | Normalized horizontal position |
| position_y | DOUBLE PRECISION | Normalized vertical position |
| width | DOUBLE PRECISION | Normalized field width |
| height | DOUBLE PRECISION | Normalized field height |
| assigned_signer_id | UUID | Existing active user assigned to sign |
| label | TEXT | Placeholder label, normally Sign Here |
| signature_asset_id | UUID | Signature image used after signing |
| signed_by | UUID | Authenticated signer |
| signer_name_snapshot | TEXT | Printed signer name retained with the event |
| signed_at | TIMESTAMPTZ | Backend-authoritative signed time |
| locked_at | TIMESTAMPTZ | Non-null when signed; the assigned signer may reposition the field or replace its image, but cannot resize, reassign, or delete it |
| created_by | UUID | User who prepared the field |
| created_at | TIMESTAMPTZ | Creation time |
| updated_at | TIMESTAMPTZ | Last update |

## docutracker_leave_signatures

| Column | Type | Description |
|--------|------|-------------|
| id | UUID | Primary key |
| leave_request_id | UUID | DTR leave request; one signature per slot |
| slot_key | TEXT | applicant, department_head, or hr_approver |
| assigned_signer_id | UUID | Existing active user assigned to the fixed form slot |
| signature_asset_id | UUID | Private DocuTracker signature asset selected by the signer |
| signed_by | UUID | Authenticated signer; must equal assigned_signer_id |
| signer_name_snapshot | TEXT | Printed signer name retained with the signing event |
| signed_at | TIMESTAMPTZ | Backend-authoritative signing time |
| created_by | UUID | User who first signed the slot |
| created_at | TIMESTAMPTZ | Creation time |
| updated_at | TIMESTAMPTZ | Latest replacement time |

The leave request remains the source of truth for form data, status, reviewers,
balances, and DTR effects. Signature creation or replacement also appends an
entry to `leave_request_history`.

## docutracker_rsp_source_signatures

| Column | Type | Purpose |
|--------|------|---------|
| source_table | TEXT | Allowlisted saved RSP or L&D form table |
| source_record_id | UUID | Existing saved form record |
| slot_key | TEXT | Fixed field such as `prepared_by`, `checked_by`, `applicant`, `noted_by`, `reviewed_by`, `approved_by`, or `certified_by` |
| label | TEXT | Human-readable signature field label |
| assigned_signer_id | UUID | Active HRMS user authorized to sign the field |
| assignment_source | TEXT | How the assignee was set: `creator`, `automatic`, `admin_recovery`, or `manual` |
| recovery_remarks | TEXT | Required remarks when an admin overrides a creator or automatic assignment |
| signature_asset_id | UUID | Private signature asset selected by that user |
| signed_by | UUID | Authenticated user who last signed the field |
| signer_name_snapshot | TEXT | Signer name retained for print and audit display |
| signed_at | TIMESTAMPTZ | Server time of the latest signature |
| created_by | UUID | Administrator who first assigned the field |

The legacy table name is retained to avoid moving existing RSP audit data. The
table now also stores signature metadata for L&D IDP and Action Brainstorming
and Coaching forms. The unique key is
`(source_table, source_record_id, slot_key)`. Changing the
assigned user clears the previous signature atomically. The API checks the
source table and field against a fixed allowlist, verifies that the form exists,
and permits signing only when `assigned_signer_id` matches the authenticated
user. Assignment and signing events are also appended to
`docutracker_governance_audit`.

The source tables `applicants_profile_entries`, `selection_lineup_entries`,
`computation_of_points_entries`, `turn_around_time_entries`, and `idp_entries`
have a nullable `created_by` foreign key to `users`. New rows set it from the
authenticated server user and create matching automatic signature assignments in
the same transaction (`prepared_by` for the creator; department head, HRMDO
official signatory / Leave Credit Certifier, and Mayor where configured). It
remains null on legacy rows so their established manual signer assignments
continue to work. Unresolved automatic roles leave the slot empty for
administrator recovery with remarks.

The RSP and L&D signature-request feeds expose unassigned forms to
administrators for signer setup. Non-admin users receive only forms assigned to
their account. Both feeds omit forms with no remaining setup or signing action.

L&D training reports and RSP recruitment applications are linked by their
existing source table and record ID. They are not copied into DocuTracker
tables; their source modules remain authoritative for content, attachments,
and status.

## docutracker_permissions

This table stays in place for system-level security and explicit user
overrides. Primary/backup workflow routing and workflow action availability are
configured on workflow steps instead of being duplicated here.

Permission rows target exactly one active employee or one supported canonical
role. System Access edits `view`, `create_draft`, `submit`, `download`, `release`, and the Migration 40 physical custody actions. Migration 40 does not seed grants or denials. A missing physical custody row keeps the previous relationship rule, and administrator status does not add those actions.
Employee-and-role scope constraints and partial unique indexes prevent
ambiguous or duplicate rows. Permission saves and resets are transactionally
paired with `docutracker_governance_audit` entries containing the previous and
new values. Removing an employee override restores inheritance rather than
creating another allow/deny rule.

| Column | Type | Description |
|--------|------|-------------|
| id | UUID | Primary key |
| role_id | TEXT | Role (admin, hr_staff, etc.) |
| user_id | UUID | Specific user override |
| document_type | TEXT | * or specific type |
| action | TEXT | view, create, create_draft, submit, download, edit, delete, forward, approve, reject, return, release, receive_physical, report_physical_incident, resolve_physical_incident, redispatch_physical, reissue_physical_qr, view_department_custody |
| granted | BOOLEAN | Allow/deny |

## docutracker_routing_configs

| Column | Type | Description |
|--------|------|-------------|
| id | UUID | Primary key |
| document_type | TEXT | memo, purchaseRequest |
| steps | JSONB | Versioned steps including label, ordered user_ids, allowed_actions, and legacy routing fields |
| review_deadline_hours | INT | Default deadline in hours |

## docutracker_workflow_steps

| Column | Type | Description |
|--------|------|-------------|
| id | UUID | Primary key |
| document_type | TEXT | Workflow document type |
| workflow_version | INT | Published workflow version |
| step_order | INT | One-based workflow position |
| department_id | UUID | Optional department scope |
| assignee_source | TEXT | `specific_users` (default), `department_reviewers` (Head/backups of `department_id`), or `submitter_department_reviewers` (Head/backups of the document's originating department) |
| label | TEXT | Step display label |
| enabled | BOOLEAN | Whether the step participates in routing |

## docutracker_workflow_step_assignees

| Column | Type | Description |
|--------|------|-------------|
| id | UUID | Primary key |
| step_id | UUID | FK to docutracker_workflow_steps |
| user_id | UUID | Selected assignee |
| is_primary | BOOLEAN | Primary reviewer marker |
| backup_rank | INT | Backup order; null for the primary |
| is_enabled | BOOLEAN | Whether this assignment can receive work |
| allowed_actions | TEXT[] | Step actions shared by the primary and enabled backups |

A workflow step may have zero assignee rows while it is being configured. When
one or more assignees exist, at least one must be enabled and exactly one enabled
assignee must be primary. Runtime routing rejects entry into an unassigned step.

The first configured `user_id` is normalized as the primary assignee; later
entries are backups. Existing workflows with multiple backups remain valid even
though the normal editor presents one optional backup. No table or column is
removed by the simplified UI.

Document visibility is derived from relationships and immutable routing
snapshots: creator, active-step assignees, assignees from reached steps,
signature assignees, and admins may view as applicable. Assignment to an
unreached future step alone does not grant access. Workflow actions additionally
require an enabled assignment on the document's current step and a matching
`allowed_actions` value.

## Physical recovery (migration 39)

`docutracker_physical_handoffs.replacement_document_id` is a nullable link to another `docutracker_documents` row. It cannot equal the handoff's own document. Custody events add `found`, `handoff_cancelled`, and `recovery_decided`. Receiving problems add `original_missing`, `wrong_document`, `not_received`, and `other`. Notifications add `physical_missing`. `physical_disputed` and `physical_receipt_overdue` already exist. Return authorization and possession acknowledgment reuse `recovery_decided` and `returned`; they do not add columns. A cancelled or returned handoff stays closed. Redispatch creates a new handoff and moves `physical_receipt_gate_handoff_id` with a compare-and-swap.

`missing` is outside the one-active-handoff index. Recovery code keeps a single current gate and closes the previous handoff before a redispatch. Receipt idempotency rows also store recovery retries. Those stored payloads do not contain QR secrets.

## Existing document registration (migration 41 — pending activation)

Migration 41 (`backend/scripts/migrations/docutracker/migrate-docutracker-external-registration-v1.sql`) adds additive columns to `docutracker_documents`:

| Column | Type | Description |
|--------|------|-------------|
| `registration_mode` | `TEXT NOT NULL DEFAULT 'native'` | `'native'` or `'external'` |
| `official_document_number` | `TEXT` | Optional external reference (1–120 chars, non-unique, normalized index for dual-ID search & duplicate checks) |
| `document_format` | `TEXT NOT NULL DEFAULT 'digital_only'` | `'physical_only'`, `'digital_only'`, or `'physical_and_digital'` |
| `original_document_date` | `DATE` | Optional date printed on the external document |
| `physical_page_count` | `INT` | Required (1–5000) for external `physical_only` / `physical_and_digital` records |
| `physical_condition` | `TEXT` | `'intact'`, `'worn'`, `'damaged'`, `'incomplete'`, or `'sealed'` |
| `physical_condition_notes` | `TEXT` | Optional note (required when condition is `damaged` or `incomplete`, max 300 chars) |
| `supporting_attachments_summary` | `TEXT` | Optional concise summary of physical enclosures (max 300 chars) |
| `registration_acknowledged_at` | `TIMESTAMPTZ` | Required timestamp for `external` registrations |
| `registration_acknowledged_by` | `UUID` | FK to `users(id)` (ON DELETE SET NULL), required for `external` registrations |
| `registration_idempotency_key` | `TEXT` | Per-creator partial unique index preventing duplicate registration submissions |
