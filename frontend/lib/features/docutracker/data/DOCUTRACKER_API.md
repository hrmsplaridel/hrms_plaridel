# DocuTracker API Endpoints

The Flutter module uses the authenticated HRMS Express API under
`/api/docutracker`.

## Documents

`confidentiality_level` is accepted on native creation and JSON or multipart
registration. Values are `public`, `internal` (default), `confidential`, and
`restricted`. A creator with current View and Edit may tighten classification
on a never-submitted draft through the metadata update endpoint by supplying
the new level and `classification_reason`. Classification is locked after
first submission. Detail responses include `viewer_can_edit_classification`
and `viewer_can_export`; the builder also exposes `viewer_can_export`.

Protected documents require a qualifying relationship and honor employee View
denials. Results and counts include only authorized document rows.
`GET /api/docutracker/document-operations` returns operational metadata for
authorized release and administrative recovery when full View is absent.
Custody responses may carry `content_redacted` and package verification
fields. Notification responses carry an authorized destination and omit
document identifiers when only operational access is available.

Custom PDF rendering checks current View and Download. Already delivered
content can be copied, captured, printed locally, or retained by the client.
OIC memo inspection retains the existing `memo_viewed` audit event.

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | /api/docutracker/documents | List authorized documents with optional filters |
| GET | /api/docutracker/documents/{id} | Get an authorized document bundle |
| POST | /api/docutracker/documents | Create a document |
| DELETE | /api/docutracker/documents/{id} | Delete an eligible unsubmitted DocuTracker draft with effective View and Delete access |
| POST | /api/docutracker/documents/{id}/transition | Perform a validated workflow action |
| GET | /api/docutracker/reviewed-departments | List departments (`id`, `name`) the caller reviews today as Department Head or backup reviewer |

Document list items may include `viewer_is_routing_assignee`, a viewer-specific
boolean used by the client to retain documents assigned through the routing
snapshot without exposing other assignees' user IDs.

Draft deletion checks submission, workflow, custody, signing, and OIC records
under a document lock. For an eligible external draft it records a soft deletion
and retains the registered original and custody audit. For an eligible native
draft it deletes the database record first and can clean up a verified,
unreferenced attachment after commit.

New documents record `originating_department_id`, the creator's department on
the creation date. It drives the Department Head step and the department queue.

`GET /api/docutracker/documents?scope=department` returns the department queue:
submitted documents whose `originating_department_id` is a department the caller
reviews today, including documents currently held by someone else. Drafts and
unsubmitted pending documents are excluded, and source-backed module rows are not
merged in. Callers who review no department receive an empty list. The same
department reviewers may open these documents read-only through
`GET /api/docutracker/documents/{id}`. They are not added to the default list,
and they gain no workflow actions: only current-step assignees may act.

Workflow transition requests use an idempotency key tied to the document state
observed by the client. Retrying the same action against the same state reuses
the key. A return, reassignment, or other confirmed state change produces a new
key so a later pass through the same workflow step is executed instead of
replaying an earlier response.

## Document attachments and printed forms

Create a native draft first, then upload its file with `POST /documents/{id}/attachment`.
Use a multipart upload for an external registration with an original file. The
server records the attachment against its document and verifies that association
before serving it. `file_path` in a document response is a managed relative
reference. Clients use the document attachment endpoint to retrieve bytes.

Inline preview, download, and physical signature evidence require document View
access. The effective System Access Download denial blocks both modes. With no
explicit Download rule, existing View access permits file retrieval. An absent,
unsafe, or unverifiable file returns 404. Legacy uploads with verifiable upload
metadata remain usable. Path-only legacy records stay stored and require a
separately authorized compatibility review.

Builder and document-specific print routes use the document View policy. Print
settings and render requests resolve the saved snapshot without updating it.
Legacy custom documents without a snapshot can resolve their current type
default for compatible print requests. Legacy Memo and Purchase Request records
without a snapshot use the official form. New native drafts created from a
published workflow snapshot its published form assignment. See [Published
Printed Forms](#published-printed-forms) for older workflows.

## Document Builder and E-Signatures

The HRMS Express API stores editor content as Quill Delta JSON per A4 page.
Signature field coordinates and sizes are normalized from `0` to `1`, so the
same geometry can be rendered on different screen sizes and in PDF output.

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/docutracker/documents/{id}/builder` | Load A4 pages, signature fields, signed images, revision, and effective capabilities |
| PUT | `/api/docutracker/documents/{id}/builder` | Save page Delta content and the complete unsigned signature-field layout using optimistic revision checking |
| GET | `/api/docutracker/signature-assets` | List saved signatures owned by the authenticated user |
| POST | `/api/docutracker/signature-assets` | Save a drawn or uploaded PNG/JPEG signature owned by the authenticated user |
| PATCH | `/api/docutracker/signature-assets/{assetId}` | Rename a saved signature owned by the authenticated user |
| DELETE | `/api/docutracker/signature-assets/{assetId}` | Remove a signature from the authenticated user's library without changing signed documents |
| GET | `/api/docutracker/sources/{module}/{table}/{recordId}` | Load a server-authorized, read-only L&D training report or RSP recruitment application with short-lived attachment links |
| POST | `/api/docutracker/documents/{id}/signature-fields/{fieldId}/sign` | Sign an unsigned field when the authenticated user has signing authority |
| POST | `/api/docutracker/documents/{id}/signature-fields/own` | Current-step reviewer adds and signs their own field on a submitted, non-terminal document (used for steps with `requires_signature`) |
| PATCH | `/api/docutracker/documents/{id}/signature-fields/{fieldId}/position` | Legacy route returns HTTP 409. Edit unsigned fields through the builder |
| GET | `/api/docutracker/sources/dtr/leave_requests/{leaveRequestId}/signatures` | Load fixed e-signature slots for an authorized linked DTR leave request |
| POST | `/api/docutracker/sources/dtr/leave_requests/{leaveRequestId}/signatures/applicant/sign` | Add or replace the authenticated applicant's signature while the leave request remains active |
| POST | `/api/docutracker/sources/dtr/leave_requests/{leaveRequestId}/signatures/department_head/sign` | Add or replace the assigned department head signature before endorsement |
| POST | `/api/docutracker/sources/dtr/leave_requests/{leaveRequestId}/signatures/hr_approver/sign` | Add or replace the authenticated HR/admin signature before final approval |
| GET | `/api/docutracker/sources/rsp/{table}/{recordId}/signatures` | Load the configured signature fields for an authorized saved RSP form |
| GET | `/api/docutracker/sources/rsp/signature-requests` | List saved RSP forms needing admin signer setup or a signature from the authenticated user, including the protected form preview payload; assigned signers keep completed forms visible |
| PUT | `/api/docutracker/sources/rsp/{table}/{recordId}/signatures/{slot}/assignment` | Admin-only assignment of an active HRMS user to an RSP signature field; overriding `creator` or `automatic` assignments requires `recovery_remarks` (min 5 characters) |
| POST | `/api/docutracker/sources/rsp/{table}/{recordId}/signatures/{slot}/sign` | Add or replace the authenticated assigned user's RSP form signature |
| GET | `/api/docutracker/sources/ld/{table}/{recordId}/signatures` | Load configured signature fields for an authorized saved L&D form |
| GET | `/api/docutracker/sources/ld/signature-requests` | List L&D forms needing admin signer setup or a signature from the authenticated user |
| POST | `/api/docutracker/sources/signature-assignments/re-resolve` | Admin-only backfill: re-resolve automatic signers for all RSP+L&D forms; fills empty slots only |
| POST | `/api/docutracker/sources/{module}/signature-assignments/re-resolve` | Same backfill scoped to `rsp` or `ld` |
| PUT | `/api/docutracker/sources/ld/{table}/{recordId}/signatures/{slot}/assignment` | Admin-only assignment of an active HRMS user to an L&D signature field; overriding `creator` or `automatic` assignments requires `recovery_remarks` (min 5 characters) |
| POST | `/api/docutracker/sources/ld/{table}/{recordId}/signatures/{slot}/sign` | Add or replace the authenticated assigned user's L&D form signature |

The RSP and L&D signature-request feeds return `503` when their required source
form or signature tables are not initialized. They do not convert a missing
schema into an empty Required Actions list.

Builder responses include `current_user_id` and a per-field `can_sign`
capability calculated from the authenticated backend user. The Flutter client
uses these server-authoritative values instead of deciding signer identity from
locally passed navigation data.

Drawn or uploaded signatures can be marked `is_saved` and reused through an
owned `signature_asset_id`. The backend verifies asset ownership and requires
the same authenticated department reviewer or HR/admin reviewer to sign the
corresponding fixed slot before approval.

Saved RSP forms use fixed signature slots defined by the official form layout.
Supported records are Applicants Profile (`prepared_by`, `checked_by`),
Selection Line-Up (`prepared_by`), Computation of Points (`prepared_by`), Work
Experience Sheet (`applicant`), and Turn Around Time (`prepared_by`,
`noted_by`). On create, DocuTracker snapshots automatic assignments in the same
transaction:

- `prepared_by` → authenticated form creator
- Applicants Profile `checked_by` → configured HRMDO official signatory
  (`leave_credit_certifier`)
- Turn Around Time `noted_by` → configured HRMDO official signatory

Only the assigned active account receives `can_sign: true` and may draw, select,
or replace its own saved signature. If a required automatic signer cannot be
resolved, that slot stays unassigned for administrator recovery. Assignment
changes and signature changes are transactional and recorded in the DocuTracker
governance audit. The BI Form has no signature field in its current official
layout.

Saved L&D forms use the same server-authorized assignment and signing rules.
Supported records are Individual Development Plan (`prepared_by`,
`reviewed_by`, `noted_by`, and `approved_by`) and Action Brainstorming and
Coaching (`certified_by`). On create:

- IDP `prepared_by` → authenticated form creator
- IDP `reviewed_by` → active Department Head for the form department name
- IDP `noted_by` → configured HRMDO official signatory
- IDP `approved_by` → active Mayor
- Action Brainstorming `certified_by` → active Department Head for the selected
  department

Department Head slots fall back to the department's rank-1 backup reviewer when
no Department Head is active on the creation date. If neither exists, the slot
stays empty for admin recovery.

Administrators can discover forms with unassigned fields through the signature-
request endpoints. Assigned users see only their own requests. Training Needs
Analysis and Performance Evaluation are not given artificial signature fields
because their current print layouts contain none.

Each returned signature includes field-level `can_assign` and
`assignment_source` (`creator`, `automatic`, `admin_recovery`, or `manual`). A
creator-owned field reports `assignment_source: "creator"` and hides casual
reassignment. Automatic fields report `assignment_source: "automatic"` and allow
admin recovery with `recovery_remarks`. Existing records without creator
ownership keep the legacy manual-assignment behavior.

Builder responses also include `format_version`. New builder content uses
version `2`, which renders the official `assets/forms/a4_letter.pdf` full-page
Municipality/HRMD letterhead background on every A4 page and includes it in
print/PDF output. Existing saved version `1` content keeps its original
plain-page layout.

New purchase-request templates may include a `docutracker-purchase-items` block
inside a page's existing Delta array. Its value is a JSON string containing
`rows` (six string cells per row: item number, unit, description, quantity, unit
cost, total cost) and `total` (an editable string). The Flutter builder renders
and edits this block as a ruled table. It uses the same builder GET/PUT and
revision checks; it does not approve a request or change procurement workflow.

The builder PUT body is:

```json
{
  "pages": [[{"insert": "Document text\n"}]],
  "signature_fields": [
    {
      "id": "optional-existing-uuid",
      "page_number": 1,
      "position_x": 0.58,
      "position_y": 0.72,
      "width": 0.30,
      "height": 0.12,
      "assigned_signer_id": "user-uuid",
      "label": "Sign Here"
    }
  ],
  "revision": 0
}
```

Only an effective document editor can change page content or unsigned field
layout. A signed native field retains its recorded position, size, assignee,
and image. Saved signature assets are private to their owner. Uploaded signature
enrollment is disabled in the accepted `warn` baseline. The `enforce` switch is
pending separate [operational readiness](../../../../../docs/docutracker-release-readiness-checklist.md).

Linked DTR leave requests remain authoritative in the Leave module. DocuTracker
stores only the applicant signature binding and audit metadata; it does not copy
leave dates, balances, status, attachments, or approval decisions. Source
signature responses expose a backend-calculated `can_sign` capability. Only the
leave applicant can use the applicant signing operation. A replacement appends
a new leave history event rather than overwriting the audit trail.

Source-only DTR leave rows returned by `GET /api/docutracker/documents` may also
contain `source_status`, `source_action`, and `source_action_label`. These are
server-calculated, viewer-specific hints for DocuTracker's Required Actions UI.
An absent `source_action` means the viewer has no current source-module action.
The hints do not authorize or perform a DTR transition; DTR remains responsible
for submission, endorsement, approval, return, rejection, and leave balances.

Linked L&D training reports and RSP recruitment applications also remain
authoritative in their source modules. DocuTracker returns only an allowlisted
read-only view. Employees may load only their own L&D reports and must retain
the L&D view permission; RSP application details remain admin-only. Attachment
links are short-lived and are revalidated by the existing source file policy.
Printing reuses the source module's existing official PDF builder with the
allowlisted `print_data` payload; physical attachment paths are never returned.

**Query params:**
- `document_type=eq.memo` - Filter by type
- `status=eq.pending` - Filter by status
- `current_holder_id=eq.{userId}` - Documents assigned to user
- `created_by=eq.{userId}` - Documents created by user
- `deadline_time=lt.now()` - Overdue documents

## Document History (Audit Trail)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | /api/docutracker/documents/{id}/history | Get the authorized document audit trail |
| POST | /api/docutracker/documents/{id}/history | Returns 405; history is generated by server-side operations |

Clients cannot supply workflow actions, actor names, steps, or statuses for the
audit trail. Transitions, remarks, signatures, metadata edits, escalation, and
administrative recovery append their own history entries transactionally.

## Document Updates and Recovery

| Method | Endpoint | Description |
|--------|----------|-------------|
| PUT | /api/docutracker/documents/{id} | Update permitted document metadata only |
| PATCH | /api/docutracker/documents/{id} | Admin-only recovery reassignment for the current step |

The metadata PUT rejects workflow-owned fields such as `status`,
`current_step`, `current_holder_id`, deadlines, and escalation state. The
recovery PATCH accepts `current_holder_id` and required `remarks`; the target
must be an active configured assignee for the current workflow step. Recovery
preserves the document's status and step while updating its holder, routing
record, assignee snapshot, deadline, history, and notification in one
transaction.

## Notifications

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | /docutracker_notifications?user_id=eq.{userId} | List user notifications |
| POST | /docutracker_notifications | Create notification |
| PATCH | /docutracker_notifications?id=eq.{id} | Mark as read |

## Permissions

These endpoints remain the system-security layer for administration, document
creation/download, and explicit user overrides. Workflow action authorization
comes from the active step assignment and its allowed actions.

The System Access screen uses the transactional API endpoints below. Both are
admin-only. `GET /api/docutracker/permission-policy` returns role defaults and,
when `user_id` is supplied, the employee's explicit and effective access in one
response. `PUT /api/docutracker/permission-policy` accepts `document_type` and
up to 100 `changes`. Each change targets exactly one `role_id` or `user_id`,
contains one of `view`, `create_draft`, `submit`, or `download`, and uses a
boolean `granted` value. `granted: null` removes an explicit rule so the broader
or role setting applies. The entire batch and its governance-audit entries are
committed or rolled back together.

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | /api/docutracker/permission-policy | Load role defaults and optional employee exceptions/effective access |
| PUT | /api/docutracker/permission-policy | Atomically save role defaults and employee exceptions |
| GET | /api/docutracker/permission-records | Compatibility endpoint for raw permission rows |
| POST | /api/docutracker/permissions | Compatibility endpoint for one validated permission change |
| DELETE | /api/docutracker/permissions | Reset validated explicit rules and create audit entries |
| GET | /api/docutracker/official-signatories | List effective-dated official signatories (admin only) |
| GET | /api/docutracker/official-signatories/automatic-mayor | Resolve the active Mayor used in leave forms (admin only) |
| PUT | /api/docutracker/official-signatories/:roleKey | Configure an official signatory period (admin only) |

Supported role keys are `leave_credit_certifier`, `dtr_office_hours_verifier`,
and `dtr_hr_officer`. DTR's Approvals & Signatories screen uses the same registry
and audited, effective-dated editor. DocuTracker continues to show its existing
Leave Credit Certifier and automatic Mayor sections.

`GET /api/dtr-report-signatories` requires authentication and returns the two DTR
roles only, each with `configured` and `current` (name and position title, or null).
It does not expose designation history or administrative write access. Printed DTR
officials are resolved for today's official HRMS date. A role with no history may
use the legacy position lookup; expired/future explicit designations do not.

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | /docutracker_permissions | List permissions (filter by role_id, user_id, document_type) |
| POST | /docutracker_permissions | Add permission |
| PATCH | /docutracker_permissions?id=eq.{id} | Update permission |

Permission write endpoints reject ambiguous user-and-role targets, inactive or
unknown employees, unsupported roles/actions, invalid identifiers, and
unconfigured document types. Workflow actions (`approve`, `forward`, `return`,
and `reject`) cannot be granted through these system-access endpoints.

## Routing Configs

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | /api/docutracker/routing-configs | List workflow configs |
| POST | /api/docutracker/routing-configs | Publish a workflow version with its step assignees and actions |
| GET | /api/docutracker/hr-workflow-mirrors | List read-only DTR routes grouped by saved workflow/version, with used_by type references (admin only) |

Each item in `steps` may include `user_ids` ordered as primary then backups and
`allowed_actions`, containing one or more of `approve`, `forward`, `return`, or
`reject`. A user ID cannot appear more than once in the same step. Publishing
creates the normalized step/assignee rows. Older configs
without `allowed_actions` retain their stored assignee actions and otherwise
use the legacy four-action default.

Each step's `assignee_source` selects how assignees are resolved:

- `specific_users` (default): the fixed `user_ids` list.
- `department_reviewers`: the primary reviewer (Department Head) and backups of
  the step's `department_id`, resolved when the document enters the step.
- `submitter_department_reviewers` ("Department reviewer of submitter"): the
  primary reviewer and backups of the submitter's active department assignment.
  The step stores no `department_id` or `user_ids`.

For both dynamic sources the order is primary reviewer, then backups by rank,
and the document creator is always excluded: a primary reviewer's own document
goes to the first eligible backup, and a backup's own document goes to the
primary reviewer. Only one reviewer is active: the persisted `current_holder_id`.
Backups are fallback candidates only; they are not snapshotted, notified, or
allowed to act while another reviewer holds the step. If the holder later stops
being an eligible reviewer (for example, Department Management changes), every
workflow action on that step fails with 400 "The assigned reviewer for this
department review step is no longer an eligible reviewer. An administrator must
reassign this document through Admin Recovery…" and `permission-explain`
returns reason `reassignment_required`; authority never moves implicitly. Admin
Recovery may reassign the step to any currently eligible reviewer (never the
creator), who then becomes the only active reviewer. The creator is also denied approve/forward/reject/return on
these steps at action time, and an explicit assignee override (including an
admin's) cannot name the creator.

Overdue escalation on these steps ignores the escalation config's
`escalation_target_role`. When the document type has an escalation config, the
worker moves the step to the next eligible reviewer after the holder (primary,
then backups by rank, never the creator): that reviewer becomes
`current_holder_id`, the routing record and its assignee snapshot are replaced
with that one reviewer, an `escalated` history row is written, and only that
reviewer (plus the creator when `notify_original_sender`) is notified. If the
holder is no longer eligible, or no later eligible reviewer exists, nobody is
reassigned: the document becomes `overdue` with `needs_admin_intervention = true`,
the history remarks state the reason and that Admin Recovery is required, and
admins receive an "Admin Recovery required" notification. An ineligible holder
is not notified. Admin Recovery then clears the flag and makes the chosen
eligible reviewer the only active reviewer.

Dynamic steps are resolved at transition time. When no eligible reviewer
remains, the transition fails with 400 and the document is unchanged, e.g.
"No eligible reviewer is configured for Engineering. The primary reviewer
cannot review their own document. Assign a backup reviewer before submitting."
or "No reviewer is configured for Engineering. Assign a primary reviewer
(Department Head) or a backup reviewer before submitting."

Admins can find these gaps before submitters hit them with
`GET /api/departments/reviewer-readiness` (admin only; optional
`effective_date=YYYY-MM-DD`). For each active department it returns
`staff_count`, `primary`, `backup_count`, and a `status`:

- `ready`: staff and the Head both have a reviewer.
- `head_only`: a Head but no backup, so the Head's own submissions fail.
- `no_reviewer`: staff but no Head or backup, so staff submissions fail.
- `no_staff`: nobody is assigned.

The workflow editor and the DTR Department page show these as warnings.

The HR workflow mirror endpoint is display-only. Its Leave and Locator stages
are resolved from effective department-head, department-backup, and final-HR
reviewer assignments. They are not inserted into DocuTracker routing tables and
cannot create DocuTracker approval tasks.

## Workflow Step Assignees

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | /api/docutracker/workflow-steps | List normalized workflow steps and assignees for an admin |
| PUT | /api/docutracker/workflow-steps/{stepId}/assignees | Replace the complete assignee set for one workflow step |

The PUT endpoint is retained for backward compatibility and advanced repair.
Normal workflow setup edits assignees and allowed actions directly inside each
step. The PUT body is `{"assignees": [...]}`. Sending `{"assignees": []}` leaves
the step unassigned. An assigned step must contain exactly one enabled primary
assignee. Documents cannot transition into an unassigned step until an admin
adds a valid assignee.

At runtime, only the current step's enabled primary or backup assignees may use
that step's allowed actions. This rule is enforced by the API for every actor,
including admins. Creators, reached-step assignees, signature assignees, and
admins retain relationship-based view access; future-step assignment alone does
not grant early access. Department reviewers also get read-only access to
submitted documents from their department (see the department queue above).

## Escalation Configs

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | /docutracker_escalation_configs | List escalation rules |
| POST | /docutracker_escalation_configs | Add rule |
| PATCH | /docutracker_escalation_configs?id=eq.{id} | Update rule |

## Backend Logic (Cron/Edge Function)

For Step 12 automation, implement a scheduled job:

```sql
-- Pseudocode: Run every 5 minutes
-- 1. Find documents where deadline_time < now() AND status NOT IN (approved, rejected)
-- 2. For each: create history entry, update status to escalated, create notification
-- 3. Reassign to escalation target from docutracker_escalation_configs
```

Supabase Edge Functions or external cron can call this logic.

## Published Printed Forms

Saving Printed Form settings creates a template version. Publishing the
workflow binds that version, or the intentional built-in form, to the
published workflow version. Native creation copies that assignment into the
existing document print snapshot. Publishing a different form leaves existing
document snapshots intact. Older workflows with an unbound custom form need
to be published once before new native documents can use that form.

The administrator-only `POST /api/docutracker/print/preview-background`
accepts multipart `print_layout` and either a new `file` or the
`document_type` whose saved artwork should be previewed. Placement is part of
the template version's layout JSON. Its mode is `fit`, `cover`, or `stretch`.
Scale is a multiplier, and positive offsets move right and down as fractions
of the configured page. New template versions retain the uploaded artwork and
render the same page-sized PDF for preview, fill, and export. Older templates
retain their already-positioned PDF.

The document render endpoint accepts a generated `file` overlay and an
optional `continuation` PDF for formatted content. The same snapshot and
export permission apply to both parts. The server appends verified supplemental
sign-off pages after both parts.

## Workflow actions after physical receipt

After a receipt succeeds, the client can request
`GET /api/docutracker/documents/{id}/signature-status?receipt_continuation=true`.
The existing View authorization applies. When the viewer can approve or forward
the current step, `receipt_continuation` supplies those actions, the viewer's
in-app signing authority for each, and an opaque `workflow_state` value. The
signature policy, fulfillment, and physical signing capabilities come from the
same response.

The optional `expected_workflow_state` field on transition and physical
signature requests binds the action to that viewer and workflow state. The
server checks it under the document lock and returns HTTP 409 if the document
has changed. Signature and workflow authorization still apply to each mutation.
The receipt request remains independent. A successful combined Receipt &
Approve has already completed that approval.

## Physical custody recovery

Migration 39 adds recovery events and incident problems. It does not receive a document or clear the physical receipt gate.

| Method | Endpoint | Who |
|--------|----------|-----|
| POST | /api/docutracker/physical-handoffs/:handoffId/incidents | Sender, designated receiver, destination-department member, or last confirmed custodian |
| POST | /api/docutracker/physical-incidents/:exceptionId/resolve | Supervisor, department head, or admin in the sending or destination department, or HR |
| GET | /api/docutracker/physical-handoffs/incidents | Same resolvers, read-only |
| GET | /api/docutracker/documents/:documentId/custody | Existing viewers. Returns physical summary and events |

The pending-receipt list includes `awaiting_receipt`, `missing`, and `disputed` handoffs the caller is allowed to see. Only `awaiting_receipt` can be confirmed. Search and QR lookup stay limited to `awaiting_receipt`.

`original_missing` sets the handoff to `missing`. `wrong_office`, `wrong_document`, and `conflicting_custody` set it to `disputed`. Those statuses reject Confirm Receipt for every method. In-hand problems (damaged pages, unreadable QR, and the other receipt-unlock problems) stay `awaiting_receipt`.

Recovery actions are `continue_search`, `return_to_custodian`, `cancel_transfer`, `found`, `redispatch`, `link_replacement`, and `escalate`. None of them set `received_by` or write `receipt_confirmed`. A physical return is recorded only when possession is explicitly acknowledged. Finding an original makes it eligible for a later normal receipt. Redispatch moves the gate to the new handoff and revokes the old QR. A replacement document is a separate record; linking it does not clear the original gate.

The physical deadline is `expected_receipt_at`, copied from the digital step deadline. There is no separate physical deadline field. The overdue pass sends one halfway reminder and one `physical_receipt_overdue` notice. It does not change digital status or the gate.

HR may resolve incidents organization-wide because that is the existing receiving-exception decision rule. A supervisor, department head, or admin may resolve only when their current department is the sending or destination department. An administrator outside both departments cannot report, receive, or resolve. Reporting does not grant resolution. Resolution does not grant receipt. There is no action that clears the gate when the original is missing.

Authorizing a return records the signed-in officer and the last confirmed custodian. It does not mark the original as returned. Only that custodian, in their own session, can acknowledge possession. That writes a separate `returned` event, updates confirmed custody, and leaves the receipt gate in place. A cancelled or returned handoff can be redispatched after identity and condition verification. The old record stays unchanged, a new handoff and QR token are created, and the gate moves to the new handoff. A completed receipt cannot be redispatched. Replacement links take one transaction-level lock so concurrent links cannot form a cycle.

Recovery and receipt retries share `docutracker_receive_requests`, scoped by handoff, authenticated actor, and idempotency key. Reusing a key for a different action, problem, or receipt method is rejected. The stored payload records a request fingerprint and never a QR secret. If a redispatch response is lost, an authorized user can reissue a label only while that new handoff is still awaiting receipt.

## Physical custody access (Migration 40)

Migration 40 adds six `docutracker_permissions` actions and does not seed grants or denials:

`receive_physical`, `report_physical_incident`, `resolve_physical_incident`, `redispatch_physical`, `reissue_physical_qr`, `view_department_custody`.

Precedence is unchanged: employee exception for the document type, employee exception for all types, role rule for the document type, then role rule for all types. The result is allow, deny, or no rule. A denial blocks that action. No rule keeps the relationship that already existed. An allow does not skip an active account, the handoff, the department, or the current handoff state. Administrator status does not grant these actions.

An employee with an explicit `resolve_physical_incident` allow can resolve incidents only when their current department is the sending or destination department. That does not change their HRMS role, and it does not receive the original or approve the digital workflow. Unconfigured HR recovery stays organization-wide. An explicit allow for an HR user is department-scoped. Redispatch also requires `redispatch_physical` unless that action has no rule. QR reissue stays limited to one awaiting handoff the person sent, created, or may receive by relationship. A receive denial does not remove reporting or reissue when that separate relationship still exists. `view_department_custody` requires an explicit allow and a current department. It returns only handoffs in that department, including an empty list when the grant is valid and no matching handoff exists. It does not include the document body.

`GET /api/docutracker/physical-handoffs/lookup` returns the same 404, `No pending physical handoff matches that code.`, when the code is unknown, the caller cannot receive it, the token is revoked, or the handoff is no longer awaiting receipt on the current gate. The error does not include document or account identifiers. Pending and search responses are already limited to handoffs the caller may receive. Those receiving responses include the handoff id, document id, tracking number, title, type, physical status, office ids and names, dispatch time, and receipt deadline. They do not include account ids. A restricted document still shows that identification to an authorized receiver; restriction continues to require sender confirmation before an exception receipt.

Receive Physical and Recovery review are available on the embedded Documents page and once in the standalone Documents header. Opening them does not require Create Draft or general document view. The receive screen does not list unrelated documents. A camera failure shows the reason and Switch to manual receive. A scan does not confirm possession.

Publishing a workflow rejects a physical-receipt step that has no designated receiver and no destination department. A specific-user step may require physical receipt without a department. Those receivers can confirm the original only when the account is active and physical receipt is not explicitly denied. Department-scoped recovery then depends on the document's sending office, or on unconfigured HR recovery. Publication does not require a recovery officer, because later assignment changes can remove one. Department-reviewer steps must name a department that currently has an active reviewer who is not explicitly denied receipt. Existing digital-only workflows are unchanged because the switch defaults off.

`GET /api/docutracker/physical-handoffs/department` is the department custody report. It requires an explicit grant and returns an empty list when that grant is valid but no handoff matches.

## Existing document registration (Migration 41)

### Scan and track physical registrations

| Method | Endpoint | Behavior |
| --- | --- | --- |
| POST | `/api/docutracker/documents/physical-registration/scan?document_type=TYPE` | With Create Draft permission for the type, accept one PNG, JPEG, or PDF in multipart `file`. Return editable field suggestions or `null`. |
| POST | `/api/docutracker/documents/physical-registration/matches` | Find possible matches by official reference or exact title using a JSON body. Return viewable matches only. |
| POST | `/api/docutracker/documents/physical-tracking/lookup` | Resolve JSON `tracking` containing a permanent QR payload or printed tracking reference. Return the authorized record ID and tracking reference. |
| GET | `/api/docutracker/documents/{id}/physical-tracking/label` | Return `tracking_reference` and `qr_payload` for an eligible external physical registration with effective View and Download access. |

OCR uses temporary files and returns suggestions only. It creates no registration
or attachment. The scanned issuing office is a hint. The recorded originating
department comes from the registering employee's assignment. A physical-only
registration can proceed without a file. The scan limit is 10 MB and 10 PDF pages.

Duplicate lookup supports an exact `official_document_number` or `title` with an
optional `document_type` and reports only viewable results. Physical registration
serializes matching references within type and originating department, with the
original date distinguishing reference reuse when both dates are known. A matching
title and original date can detect duplicates for documents without a reference.
Title-only matches are advisory. Hidden documents are excluded from duplicate
results and blocking decisions. The existing request key still covers retries.

The label encodes `docutracker:document:v1:<document UUID>` and displays only
DocuTracker and the human-readable reference. The code stays stable on reprint.
Unknown, inaccessible, and ineligible lookups return 404. In Receive Physical,
`GET /api/docutracker/physical-handoffs/lookup` recognizes the permanent label
in `token` and resolves the document's authorized pending handoff using the
existing receiving redaction rules. The client records this as a search-based
lookup and still requires possession confirmation. One-time handoff tokens
continue to use the separate transfer-token verification path. A lookup does
not record receipt, grant permissions, or consume a handoff token. External QR
codes embedded in original documents are never linked during registration.

Allows authorized employees to register externally created documents (printed originals, scanned PDFs/images, or both) while assigning a unique DocuTracker tracking number (`DOC-YYYY-NNNNNN`) and preserving the external `official_document_number`.

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/docutracker/registration-context` | Read-only originating department for the authenticated user |
| GET | `/api/docutracker/documents/check-duplicate` | Read-only, non-disclosing duplicate check by `official_document_number` (and optional `document_type`); returns `has_matches`, `match_count`, and only caller-viewable `visible_matches` |
| POST | `/api/docutracker/documents/register` | Register an external document (`multipart/form-data` with optional/required `file`, or JSON for `physical_only`); enforces `create_draft`, derives `originating_department_id` server-side, requires explicit `registration_acknowledged`, and supports `idempotency_key` replay/conflict checks |

Registration creates a `pending` document (`registration_mode = 'external'`) without creating a physical handoff, QR token, or automatic approval. Submitting it into a workflow step with `requires_physical_receipt` triggers the existing handoff and QR lifecycle. `PUT /api/docutracker/documents/:id/builder` rejects mutations on external registrations so original content is preserved.

`GET /api/docutracker/documents?q=` searches `official_document_number` and originating office name alongside `document_number` and `title`. `GET /api/docutracker/physical-handoffs/search?q=` searches `document_number`, `official_document_number`, and `title` across authorized awaiting-receipt handoffs without auto-receiving duplicates. Receiving payloads include safe verification fields (`official_document_number`, `registration_mode`, `document_format`, `physical_page_count`, `physical_condition`, `physical_condition_notes`, `supporting_attachments_summary`, `has_reference_attachment`) while continuing to omit `file_path`, `file_name`, document contents, signatures, account IDs, and QR secrets.
