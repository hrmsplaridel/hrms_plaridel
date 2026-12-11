const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeStepSignaturePolicy,
  validateStepSignaturePolicyInput,
  evaluateWorkflowFormatCompatibility,
} = require('../src/services/docutrackerPhysicalSignatureService');

test('normalizeStepSignaturePolicy maps legacy requires_signature backward-compatibly', () => {
  assert.deepEqual(normalizeStepSignaturePolicy({ requires_signature: false }), {
    signature_policy: 'none',
    signature_evidence_policy: 'not_required',
    requires_signature: false,
  });

  assert.deepEqual(normalizeStepSignaturePolicy({ requires_signature: true }), {
    signature_policy: 'in_app',
    signature_evidence_policy: 'not_required',
    requires_signature: true,
  });

  // Physical-capable policies default to optional evidence when omitted.
  assert.deepEqual(normalizeStepSignaturePolicy({ signature_policy: 'physical' }), {
    signature_policy: 'physical',
    signature_evidence_policy: 'optional',
    requires_signature: true,
  });

  assert.deepEqual(
    normalizeStepSignaturePolicy({
      signature_policy: 'either',
      signature_evidence_policy: 'required',
    }),
    {
      signature_policy: 'either',
      signature_evidence_policy: 'required',
      requires_signature: true,
    }
  );

  // Forces not_required when signature_policy is none or in_app.
  assert.deepEqual(
    normalizeStepSignaturePolicy({
      signature_policy: 'in_app',
      signature_evidence_policy: 'required',
    }),
    {
      signature_policy: 'in_app',
      signature_evidence_policy: 'not_required',
      requires_signature: true,
    }
  );
});

test('validateStepSignaturePolicyInput rejects invalid enum or incompatible evidence policy', () => {
  assert.equal(
    validateStepSignaturePolicyInput(
      { signature_policy: 'physical', signature_evidence_policy: 'optional' },
      1
    ),
    null
  );
  assert.equal(
    validateStepSignaturePolicyInput(
      { signature_policy: 'both', signature_evidence_policy: 'required' },
      2
    ),
    null
  );
  assert.match(
    validateStepSignaturePolicyInput({ signature_policy: 'magic' }, 1) || '',
    /invalid signature_policy/i
  );
  assert.match(
    validateStepSignaturePolicyInput(
      { signature_policy: 'physical', signature_evidence_policy: 'always' },
      1
    ) || '',
    /invalid signature_evidence_policy/i
  );
  assert.match(
    validateStepSignaturePolicyInput(
      { signature_policy: 'in_app', signature_evidence_policy: 'required' },
      2
    ) || '',
    /cannot require or accept physical signing evidence/i
  );
  assert.match(
    validateStepSignaturePolicyInput(
      { signature_policy: 'none', signature_evidence_policy: 'optional' },
      1
    ) || '',
    /cannot require or accept physical signing evidence/i
  );
});

test('evaluateWorkflowFormatCompatibility enforces external physical, hybrid, and digital-only rules', () => {
  const physicalStep = {
    step_order: 1,
    label: 'Mayor',
    enabled: true,
    requires_physical_receipt: true,
    signature_policy: 'physical',
    signature_evidence_policy: 'optional',
  };
  const eitherStep = {
    step_order: 1,
    label: 'Approver',
    enabled: true,
    requires_physical_receipt: true,
    signature_policy: 'either',
    signature_evidence_policy: 'optional',
  };
  const inAppStep = {
    step_order: 1,
    label: 'Reviewer',
    enabled: true,
    requires_signature: true,
  };
  const bothStep = {
    step_order: 1,
    label: 'Dual Sign',
    enabled: true,
    requires_physical_receipt: true,
    signature_policy: 'both',
    signature_evidence_policy: 'optional',
  };
  const noSigNoReceipt = {
    step_order: 1,
    label: 'Review',
    enabled: true,
    requires_signature: false,
    requires_physical_receipt: false,
  };

  // External physical_only works with physical and either, blocked on in_app and both.
  assert.equal(
    evaluateWorkflowFormatCompatibility({
      steps: [physicalStep],
      documentType: 'custom_letter',
      registrationMode: 'external',
      documentFormat: 'physical_only',
    }).compatible,
    true
  );
  assert.equal(
    evaluateWorkflowFormatCompatibility({
      steps: [eitherStep],
      documentType: 'custom_letter',
      registrationMode: 'external',
      documentFormat: 'physical_and_digital',
    }).compatible,
    true
  );
  assert.equal(
    evaluateWorkflowFormatCompatibility({
      steps: [inAppStep],
      documentType: 'custom_letter',
      registrationMode: 'external',
      documentFormat: 'physical_only',
    }).compatible,
    false
  );
  assert.equal(
    evaluateWorkflowFormatCompatibility({
      steps: [bothStep],
      documentType: 'custom_letter',
      registrationMode: 'external',
      documentFormat: 'physical_and_digital',
    }).compatible,
    false
  );

  // External digital_only allowed ONLY when no physical receipt and no signature required.
  assert.equal(
    evaluateWorkflowFormatCompatibility({
      steps: [noSigNoReceipt],
      documentType: 'custom_letter',
      registrationMode: 'external',
      documentFormat: 'digital_only',
    }).compatible,
    true
  );
  assert.equal(
    evaluateWorkflowFormatCompatibility({
      steps: [physicalStep],
      documentType: 'custom_letter',
      registrationMode: 'external',
      documentFormat: 'digital_only',
    }).compatible,
    false
  );
  assert.equal(
    evaluateWorkflowFormatCompatibility({
      steps: [eitherStep],
      documentType: 'custom_letter',
      registrationMode: 'external',
      documentFormat: 'digital_only',
    }).compatible,
    false
  );

  // Official Memo rules: legacy v18 in_app blocks external memo, while explicit physical/either allows external paper memo.
  assert.equal(
    evaluateWorkflowFormatCompatibility({
      steps: [inAppStep],
      documentType: 'memo',
      registrationMode: 'external',
      documentFormat: 'physical_only',
    }).compatible,
    false
  );
  assert.equal(
    evaluateWorkflowFormatCompatibility({
      steps: [physicalStep],
      documentType: 'memo',
      registrationMode: 'external',
      documentFormat: 'physical_only',
    }).compatible,
    true
  );
  assert.equal(
    evaluateWorkflowFormatCompatibility({
      steps: [noSigNoReceipt],
      documentType: 'memo',
      registrationMode: 'external',
      documentFormat: 'digital_only',
    }).compatible,
    false
  );

  // Native digital document with physical-only step and no prior physical receipt is flagged.
  assert.equal(
    evaluateWorkflowFormatCompatibility({
      steps: [{ ...physicalStep, requires_physical_receipt: false }],
      documentType: 'custom_letter',
      registrationMode: 'native',
      documentFormat: 'digital_only',
    }).compatible,
    false
  );
  // Native document with requires_physical_receipt + both is allowed.
  assert.equal(
    evaluateWorkflowFormatCompatibility({
      steps: [bothStep],
      documentType: 'custom_letter',
      registrationMode: 'native',
      documentFormat: 'digital_only',
    }).compatible,
    true
  );
});
