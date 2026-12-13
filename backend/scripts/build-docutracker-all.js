/* Builds DocuTracker SQL rollups from its dedicated migration directory. */
const fs = require("fs");
const path = require("path");

const sqlDir = path.join(__dirname, "migrations", "docutracker");

const APPLY_ONCE_FILE = "migrate-docutracker-production-hardening-apply-once.sql";

const coreSections = [
  ["01 - BASE SCHEMA (tables, indexes)", "init-schema-docutracker.sql"],
  ["02 - MVP CONSTRAINTS (status checks, permissions, routing indexes)", "migrate-docutracker-mvp-constraints.sql"],
  ["03 - SUPABASE / STANDALONE PARITY (columns, nullable assignee)", "migrate-docutracker-supabase-parity.sql"],
  ["04 - WORKFLOW VERSIONING (routing_config_versions, workflow_version on documents)", "migrate-docutracker-workflow-versioning.sql"],
  ["05 - WORKFLOW STEPS + STEP ASSIGNEES (normalized selected-person)", "migrate-docutracker-workflow-step-assignees-v1.sql"],
  ["06 - STEP ASSIGNEE CONSTRAINT TRIGGER (primary + enabled rules)", "migrate-docutracker-workflow-step-assignees-constraints-v1.sql"],
  ["07 - ROUTING RECORD ASSIGNEES (junction + backfill)", "migrate-docutracker-routing-record-assignees-v1.sql"],
  ["08 - HARDENING V2 (numeric guards, notifications event_key, permissions uniqueness, transition_requests)", "migrate-docutracker-hardening-v2.sql"],
];

const postSections = [
  ["10 - STATUS SEMANTICS V2 (drop forwarded as document status)", "migrate-docutracker-status-semantics-v2.sql"],
  ["11 - ACTIVE ROUTING STEP INDEX (one active row per document)", "migrate-docutracker-active-step-index-v1.sql"],
  ["12 - SEED PERMISSION BASELINE (role rows)", "seed-docutracker-permission-baseline.sql"],
  ["13 - OPTIONAL VERIFY (checks source tables exist)", "verify-docutracker-source-parity.sql"],
  ["14 - SAFE SCHEMA IMPROVEMENTS (metadata, files, notifications)", "migrate-docutracker-safe-improvements-v1.sql"],
  ["15 - ALLOW UNASSIGNED WORKFLOW STEPS", "migrate-docutracker-allow-unassigned-workflow-steps-v2.sql"],
  ["16 - DOCUMENT BUILDER + E-SIGNATURES", "migrate-docutracker-document-builder-esign-v1.sql"],
  ["17 - E-SIGNATURE HISTORY ACTION", "migrate-docutracker-history-signed-action-v1.sql"],
  ["18 - LINKED DTR LEAVE E-SIGNATURES", "migrate-docutracker-leave-signatures-v1.sql"],
  ["19 - DEPARTMENT HEAD LEAVE E-SIGNATURE", "migrate-docutracker-leave-signatures-v2.sql"],
  ["20 - HR APPROVER LEAVE E-SIGNATURE", "migrate-docutracker-leave-signatures-v3.sql"],
  ["21 - LINKED RSP FORM E-SIGNATURES", "migrate-docutracker-rsp-source-signatures-v1.sql"],
  ["22 - LINKED L&D FORM E-SIGNATURES", "migrate-docutracker-ld-source-signatures-v1.sql"],
  ["23 - GOVERNANCE AUDIT TRAIL", "migrate-docutracker-governance-audit-v1.sql"],
  ["24 - EFFECTIVE-DATED OFFICIAL SIGNATORIES", "migrate-docutracker-official-signatories-v1.sql"],
  ["25 - AUTOMATIC MAYOR LEAVE SIGNATORY", "migrate-docutracker-automatic-mayor-signatory-v2.sql"],
  ["26 - SOURCE FORM PREPARER OWNERSHIP", "migrate-docutracker-source-preparer-ownership-v1.sql"],
  ["27 - SOURCE SIGNATURE ASSIGNMENT SOURCE", "migrate-docutracker-source-signature-assignment-source-v1.sql"],
  ["28 - SUBMITTER DEPARTMENT REVIEWERS + ORIGINATING DEPT", "migrate-docutracker-submitter-department-reviewers-v1.sql"],
  ["29 - HIDE TEST DOCUMENT TYPES FROM EMPLOYEES", "migrate-docutracker-hide-test-types-from-employees-v1.sql"],
  ["30 - PURCHASE REQUEST AUTHORIZED CREATORS ONLY", "migrate-docutracker-purchase-request-authorized-creators-v1.sql"],
  ["31 - MEMO AUTHORIZED PREPARERS ONLY", "migrate-docutracker-memo-authorized-preparers-v1.sql"],
  ["32 - DOCUMENT RELEASE / DISTRIBUTION", "migrate-docutracker-document-release-v1.sql"],
  ["33 - SIGNER IDENTITY SNAPSHOT (position + role at signing)", "migrate-docutracker-signature-identity-snapshot-v1.sql"],
  ["34 - PRINTED FORM TEMPLATES (background + designed layout)", "migrate-docutracker-print-templates-v1.sql"],
  ["35 - DEFAULT MEMORANDUM LETTERHEAD (HR A4 header and footer)", "migrate-docutracker-memo-letterhead-v1.sql"],
  ["36 - MEMORANDUM OFFICIAL SIGNATORIES (prepared, noted, and approved)", "migrate-docutracker-memo-official-signatories-v1.sql"],
  ["37 - DOCUMENT PRINTED FORM SNAPSHOT (per-document freeze)", "migrate-docutracker-document-print-form-snapshot-v1.sql"],
  ["38 - PHYSICAL CUSTODY (QR, receiving, chain of custody)", "migrate-docutracker-physical-custody-v1.sql"],
  ["39 - PHYSICAL RECOVERY (missing, disputed, redispatch, overdue)", "migrate-docutracker-physical-recovery-v1.sql"],
  ["40 - PHYSICAL CUSTODY ACCESS (permission actions, no seeded grants)", "migrate-docutracker-physical-access-v1.sql"],
  ["41 - EXISTING DOCUMENT REGISTRATION (external documents, dual ID, physical verification)", "migrate-docutracker-external-registration-v1.sql"],
  ["42 - DYNAMIC DIGITAL, PHYSICAL, AND HYBRID SIGNATURES (policies, occurrences, evidence)", "migrate-docutracker-dynamic-signatures-v1.sql"],
  ["43 - VERIFIED PERSONAL SIGNATURE ENROLLMENT (single active, independent verification, rollout)", "migrate-docutracker-signature-enrollment-v1.sql"],
  ["44 - ALTERNATE SIGNATORY WITH MANDATORY OIC MEMORANDUM & OCR VALIDATION", "migrate-docutracker-oic-designations-v1.sql"],
  ["45 - STEP-SPECIFIC OIC SCOPE INTEGRATION (primary/backup workflow step binding)", "migrate-docutracker-oic-step-scope-v1.sql"],
];

function readBody(file) {
  const p = path.join(sqlDir, file);
  if (!fs.existsSync(p)) {
    throw new Error(`Missing: ${p}`);
  }
  return fs.readFileSync(p, "utf8").trimEnd();
}

function buildRollup({ title, descriptionLines, tocLines, sections }) {
  const toc = tocLines.map((line) => `--   ${line}`).join("\n");
  let out = `-- =============================================================================
-- ${title}
-- =============================================================================
${descriptionLines.map((l) => `-- ${l}`).join("\n")}
--
-- TABLE OF CONTENTS
${toc}
--
-- =============================================================================

`;
  for (const [secTitle, file] of sections) {
    const body = readBody(file);
    out += "\n\n-- #############################################################################\n";
    out += `-- ${secTitle}\n`;
    out += `-- Source file: ${file}\n`;
    out += "-- #############################################################################\n\n";
    out += `${body}\n`;
  }
  return out;
}

// --- Phase 1: core (01-08)
const coreToc = coreSections.map(([t]) => t);
const coreOut = buildRollup({
  title: "HRMS Plaridel - DocuTracker: INSTALL PHASE 1 (core, 01-08)",
  descriptionLines: [
    "PREREQUISITE: psql -d YOUR_DB -f scripts/init-schema.sql",
    "Requires: uuid-ossp, users, departments (and related core HR tables).",
    "NEXT (required before post-hardening phases): run docutracker-install-production-hardening-apply-once.sql",
  ],
  tocLines: coreToc,
  sections: coreSections,
});

// --- Phase 2: production hardening apply-once (09) - standalone by design
const applyOnceBody = readBody(APPLY_ONCE_FILE);
const applyOnceOut = `-- =============================================================================
-- HRMS Plaridel - DocuTracker: PRODUCTION HARDENING (apply once)
-- =============================================================================
-- Source: ${APPLY_ONCE_FILE}
-- Run AFTER phase 1 (docutracker-install-core.sql) completes successfully.
-- Run BEFORE phase 3 (docutracker-install-post-production-hardening.sql).
--
-- This script is large and may require data fixes if constraints fail; fix rows,
-- then re-run with ON_ERROR_STOP.
--
-- USAGE:
--   psql -d hrms_plaridel -v ON_ERROR_STOP=1 -f backend/scripts/migrations/docutracker/docutracker-install-production-hardening-apply-once.sql
-- =============================================================================

${applyOnceBody}
`;

// --- Phase 3: post production hardening (10-43)
const postToc = postSections.map(([t]) => t);
const postOut = buildRollup({
  title: "HRMS Plaridel - DocuTracker: INSTALL PHASE 3 (post production hardening, 10-43)",
  descriptionLines: [
    "PREREQUISITE: phase 1 complete AND docutracker-install-production-hardening-apply-once.sql applied.",
    "Section 10 drops/replaces *_prod_v1 status constraints created in production hardening.",
    "Section 11 fails if multiple active routing rows exist per document; fix data then re-run.",
    "Section 13 raises if optional source-module tables are missing; comment it out for DocuTracker-only DBs.",
    "Section 14 is additive and keeps existing app-facing table/column names stable.",
    "Section 15 allows configuration steps with zero assignees while preserving assigned-step invariants.",
    "Section 16 adds A4 document content and server-locked e-signature persistence.",
    "Section 17 allows the server-audited signed history action.",
    "Section 18 links audited applicant signatures to DTR leave requests without copying leave data.",
    "Sections 19-20 add assigned department-head and HR approval signatures for leave forms.",
    "Sections 21-22 add assigned, audited signature fields to saved RSP and L&D forms.",
    "Section 23 adds the governance audit trail.",
    "Sections 24-25 assign effective-dated officials used by generated leave forms.",
    "Section 26 records authenticated source-form creators for automatic Prepared by assignment.",
    "Section 27 records how source signature slots were assigned (creator/automatic/recovery/manual).",
    "Section 28 adds submitter-department workflow assignees and originating_department_id on documents.",
    "Section 29 denies employee create on the memo/purchaseRequest test types.",
    "Section 30 limits purchaseRequest create/submit to admin-authorized users.",
    "Section 31 limits memo create/submit to admin-authorized preparers (Mayor issues).",
    "Section 32 adds the per-type release stage (approved -> released to a department).",
    "Section 33 freezes the signer's printed position and role on signed builder fields.",
    "Section 34 adds printed-form template versions (background PDF + designed layout) per document type.",
    "Section 35 installs the default HR memorandum letterhead.",
    "Section 36 widens the official-signatory role check for Prepared by, Noted by, and Approved by without changing existing rows.",
    "Section 37 freezes each document's printed form so later type-layout edits do not rewrite old documents.",
    "Section 38 adds physical handoffs, QR token hashes, receiving exceptions, and the physical receipt gate.",
    "Section 39 adds physical recovery events, incident problems, a replacement-document link, and the physical_missing notification.",
    "Section 40 adds physical custody permission actions without seeding grants or denials.",
    "Section 41 adds external document registration columns, constraints, dual-ID search index, and per-creator idempotency index.",
    "Section 42 adds dynamic signature/evidence policies, step occurrence IDs, physical signing attestations, and file_kind separation.",
    "Section 43 adds verified personal signature enrollment, single-active constraints, independent verification audit, and rollout settings.",
  ],
  tocLines: postToc,
  sections: postSections,
});

// --- Orchestrator: one psql command, same order (\ir is relative to this file's directory)
const orchestratorOut = `-- =============================================================================
-- HRMS Plaridel - DocuTracker: FULL INSTALL (orchestrator - runs phases in order)
-- =============================================================================
-- PREREQUISITE:
--   psql -d YOUR_DB -f scripts/init-schema.sql
--
-- This file uses psql \\ir (include relative to this file) to run, in order:
--   1) docutracker-install-core.sql                    (sections 01-08)
--   2) docutracker-install-production-hardening-apply-once.sql
--   3) docutracker-install-post-production-hardening.sql (sections 10-43)
--
-- USAGE (from repo root; path must point at this file - \\ir resolves next to it):
--   psql -d hrms_plaridel -v ON_ERROR_STOP=1 -f backend/scripts/migrations/docutracker/docutracker-install-all-in-order.sql
--
-- To run phases separately, execute those three -f files in order (see each file's header).
--
-- Regenerate rollups: node backend/scripts/build-docutracker-all.js
-- =============================================================================

\\echo 'DocuTracker phase 1/3: core (01-08)...'
\\ir docutracker-install-core.sql
\\echo 'DocuTracker phase 2/3: production hardening (apply once)...'
\\ir docutracker-install-production-hardening-apply-once.sql
\\echo 'DocuTracker phase 3/3: post production hardening (10-43)...'
\\ir docutracker-install-post-production-hardening.sql
\\echo 'DocuTracker install finished.'
`;

const writes = [
  ["docutracker-install-core.sql", coreOut],
  ["docutracker-install-production-hardening-apply-once.sql", applyOnceOut],
  ["docutracker-install-post-production-hardening.sql", postOut],
  ["docutracker-install-all-in-order.sql", orchestratorOut],
];

for (const [name, content] of writes) {
  const dest = path.join(sqlDir, name);
  fs.writeFileSync(dest, content, "utf8");
  console.log(`Wrote ${dest} (${content.length} bytes)`);
}
