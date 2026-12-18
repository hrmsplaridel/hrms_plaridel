# DocuTracker — implementation status and handoff

**Closeout recorded December 18, 2026.** Original handoff recorded October 21, 2026.

This note is a handoff. It does not authorize new features, schema changes, or workarounds.

## 1. Current status

The user completed final acceptance on December 18, 2026. Upload Background
and Printing passed the retest. The [manual acceptance record](docutracker-workflow-ui-manual-acceptance-checklist.md)
contains the five reported totals. The release covers published Printed Form
binding and layout snapshots, background upload and positioning, Memo and
Purchase Request pagination, supplemental signature rendering, post-receipt
workflow actions, and protected draft deletion. The designed-form editor opens
in Fit page mode.

The December 18 Scan & Register follow-up passed **8/8** in the user's manual
test, including the compact label, receipt from a printed document QR, duplicate
receipt prevention, and compatibility with the original handoff QR. The release
adds QR lookup, OCR-assisted registration, and manual registration in the
existing dialog. It requires no new database migration.

The [release checklist](docutracker-release-readiness-checklist.md) records
schema, storage, OCR, and signature-enrollment requirements. The verified
baseline needs no additional migration. Strict signature enrollment remains
pending operational readiness.

## 2. Completed major features

- **Native document workflow.** Documents move through the saved workflow. The backend decides who may act and records the result.
- **Department reviewer routing.** A step can assign the submitter’s department reviewer, or a fixed department’s reviewer, instead of a named person.
- **Primary/backup reviewer handling.** The designated primary reviewer acts. The backup acts when the primary is unavailable under the current rules.
- **No-self-review.** The submitter is not given their own review step.
- **Single active reviewer.** One reviewer holds the active review at a time.
- **Admin Recovery.** An administrator can recover a stuck document without approving it in place of the reviewer.
- **Escalation safety.** Escalation follows the configured limit and target. It does not skip the workflow rules.
- **System Access permissions.** Type-specific grants and denies are edited in System Access. A more specific row outranks a wildcard.
- **Required Actions.** The queue separates “Needs your review” from “Needs your signature,” then setup and waiting items.
- **Governance audit.** Permission and workflow changes that the product records stay available for review.
- **Release / Distribution.** When a type requires release, an authorized user releases the approved document to the chosen departments.
- **Released-department view-only visibility.** A department recipient with no active review, signature, or release duty sees the document as view only.
- **RSP/L&D signature integration.** RSP and L&D forms keep their own records. DocuTracker carries the signature request and the signed PDF.
- **RSP recruitment removed from normal DocuTracker browsing.** Recruitment is not part of ordinary DocuTracker document browsing.
- **Official Memo template.** Memorandum uses the locked Memo layout, not a free-form page.
- **Memo structured Prepared by / Approved by signing.** Those two blocks are fixed signatory slots.
- **Signer identity snapshots.** A signature keeps the name and position captured at signing.
- **Unicode-capable PDF fonts.** Official Memo PDFs and RSP/L&D form PDFs use bundled Noto Sans Regular and Bold. No italic file is bundled, so italic runs use the upright face.
- **Dark mode, CTA, and usability.** Release uses the same brand primary button as Create Draft. Approved documents that still need release say they are awaiting release. Compact System Access save stays reachable on a narrow screen.

## 3. Confirmed architectural rules

- The backend is authoritative.
- Workflow mutations stay transactional.
- There is no admin bypass for workflow approval.
- A user-specific view deny overrides visibility.
- A role-level view deny does not block relationship or released-department visibility where the current rules allow that visibility.
- Release is separate from workflow approval.
- Release does not change the stored workflow status from `approved`.
- RSP, L&D, and DTR keep ownership of their own records. DocuTracker does not become the system of record for those rows.

## 4. Historical Memo follow-up from October 2026

These items were recorded at the original handoff. The December acceptance
covers the tested Printed Form and printing flows. It does not independently
establish the disposition of each October artwork or directory item.

- Official Asenso Plaridel artwork is still needed.
- Bagong Pilipinas artwork is still needed.
- The official footer strip is still needed.
- If a preparer’s title should print, HR should correct that person’s directory position. This includes Kristoffer / the current preparer.
- If the printed Mayor line should be the actual mayor, HR should replace the generic Mayor’s Office account with the mayor’s employee account.
- Signature replacement policy still needs an HR decision.
- Physical A4 printing was pending at the October handoff. December acceptance
  covers the user's tested setup. Physical printer margins across other devices
  remain unverified.

## 5. Purchase Request

See [docutracker-purchase-request-requirements.md](docutracker-purchase-request-requirements.md).

The December release includes and tests the existing Purchase Request Printed
Form and pagination. Changes to the official HR / Procurement process, form,
or signature requirements require separate confirmation.

## 6. Real-user usability testing

Heuristic review is complete. Moderated real-user testing is still pending.

Prepared dev records for those sessions:

- `DOC-2026-000042` — reviewer scenario
- `DOC-2026-000043` — awaiting-release scenario
- `DOC-2026-000044` — released-department scenario

`DOC-2026-000041` is a protected Memo signing acceptance sample. Do not modify it.

Do not invent usability findings before the sessions occur. Run the usability cleanup scripts only after those sessions are finished.

## 7. Known limitations and operational follow-up

- A permanent DocuTracker QR identifies one registered physical document and
  stays the same on reprint. In Receive Physical it can find an authorized
  pending handoff. The one-time handoff QR identifies a specific transfer and
  retains its independent verification rules. Both paths require the receiver to
  confirm possession. An existing external QR, including one embedded in Word,
  remains on the original. Register using the official details and print a
  separate DocuTracker label for tracking and receipt.
- QR camera scanning in registration is available on supported web browsers
  and Android. Camera permission is required. Typed lookup is available when
  a camera is unavailable, including on other native registration clients.
  Document photo capture uses the browser's file-capture support when available.
  Native clients can upload an existing scan or use manual registration.
- Local OCR accepts PNG, JPEG, and PDF up to 10 MB and limits PDFs to 10 pages.
  Image quality, document layout, and configured recognition languages affect
  the results. Employees review the suggestions before saving. The issuing
  office extracted by OCR is a hint. The official originating department comes
  from the registering employee's assignment. Physical-only registration can
  proceed without retaining the scan.

- Preview, Print, and Export PDF passed the tested cases. Arbitrary custom
  widget-to-PDF geometry, historical custom signature placement, and margins
  across physical printers have limited coverage. Existing document snapshots
  and signed positions retain their stored values.
- Physical receipt records custody. It grants no independent approval or
  signature authority. A physical-signature acknowledgment records the actor's
  confirmation and any configured evidence. It cannot establish that ink was
  applied to the original. OCR assists OIC memo review, which still requires
  approval and an exact-step designation.
- Managed files require effective document View access and are subject to
  Download denials. Legacy path-only attachments with no verifiable ownership
  metadata remain stored and are unavailable through the managed file endpoint.
- Signature receipts protect canonical content and record authenticated signing
  evidence. They do not certify the exported PDF or independently establish
  human identity. Authorized viewers can copy visible signatures. Protect and
  back up the signature keyring and retain keys needed by existing receipts.
  See [signature security deployment](../backend/scripts/migrations/docutracker/SIGNATURE_SECURITY_DEPLOYMENT.md).

## 8. Current validation baseline

- The Scan & Register closeout passed all 422 DocuTracker backend unit tests.
  The separate real Tesseract and Poppler regression passed on synthetic files.
- All 61 tests across 10 DocuTracker integration files passed on disposable
  PostgreSQL 18 with zero failures or skips. Coverage included the existing
  Migration 41–45 suites. The Migration 41 and 42 fixtures include the shipped
  Printed Form ownership column and its foreign key.
- The full Flutter closeout passed 2,475 tests with zero failures. The existing
  browser-only Locator context-menu test was skipped in the desktop runner.

## 9. Do not change without new requirements

- Purchase Request workflow and template
- Memo visual structure
- Department reviewer semantics
- Release visibility semantics
- Recruitment separation from normal DocuTracker browsing
- Signature snapshot behavior
- The rule that admin cannot bypass workflow approval
