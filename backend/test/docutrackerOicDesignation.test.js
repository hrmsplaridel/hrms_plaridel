const test = require('node:test');
const assert = require('node:assert/strict');
const oic = require('../src/services/docutrackerOicDesignationService');
const actions = require('../src/services/docutrackerSystemAccessActions');

const U_ADMIN = '11111111-1111-4111-8111-111111111111';
const U_PRIMARY = '22222222-2222-4222-8222-222222222222';
const U_ALT = '33333333-3333-4333-8333-333333333333';
const U_VERIFIER = '44444444-4444-4444-8444-444444444444';
const U_OTHER = '55555555-5555-4555-8555-555555555555';
const DESIG_ID = '66666666-6666-4666-8666-666666666666';
const MEMO_DOC_ID = '77777777-7777-4777-8777-777777777777';

test('OIC permission actions are registered and excluded from general admin shortcuts', () => {
  assert.equal(actions.MANAGE_OIC_DESIGNATIONS_ACTION, 'manage_oic_designations');
  assert.equal(actions.VERIFY_OIC_DESIGNATIONS_ACTION, 'verify_oic_designations');
  assert.ok(actions.OIC_DESIGNATION_ACTIONS.includes('manage_oic_designations'));
  assert.ok(actions.OIC_DESIGNATION_ACTIONS.includes('verify_oic_designations'));
  assert.equal(actions.GENERAL_PERMISSION_ACTIONS.has('manage_oic_designations'), false);
  assert.equal(actions.GENERAL_PERMISSION_ACTIONS.has('verify_oic_designations'), false);
});

test('parseEffectiveWindow converts Asia/Manila date-only bounds and enforces 90-day cap', () => {
  const { startDate, endDate } = oic.parseEffectiveWindow('2026-12-15', '2026-12-18');
  assert.equal(startDate.toISOString(), '2026-12-14T16:00:00.000Z');
  // Inclusive of 2026-12-18 in Asia/Manila -> expires 2026-12-19T00:00:00+08:00
  assert.equal(endDate.toISOString(), '2026-12-18T16:00:00.000Z');

  assert.throws(
    () => oic.parseEffectiveWindow('2026-12-18', '2026-12-15'),
    /Effective end must be after effective start/
  );
  assert.throws(
    () => oic.parseEffectiveWindow('2026-01-01', '2026-06-01'),
    /cannot exceed 90 days/
  );
});

test('computeEffectiveStatus derives scheduled, active, and expired directly from server time', () => {
  const now = new Date('2026-12-15T04:00:00Z');
  assert.equal(
    oic.computeEffectiveStatus(
      {
        status: 'approved',
        effective_start_at: '2026-12-16T00:00:00Z',
        effective_end_at: '2026-12-18T00:00:00Z',
      },
      now
    ),
    'scheduled'
  );
  assert.equal(
    oic.computeEffectiveStatus(
      {
        status: 'approved',
        effective_start_at: '2026-12-15T00:00:00Z',
        effective_end_at: '2026-12-16T00:00:00Z',
      },
      now
    ),
    'active'
  );
  assert.equal(
    oic.computeEffectiveStatus(
      {
        status: 'approved',
        effective_start_at: '2026-12-10T00:00:00Z',
        effective_end_at: '2026-12-15T04:00:00Z',
      },
      now
    ),
    'expired'
  );
  assert.equal(
    oic.computeEffectiveStatus(
      {
        status: 'revoked',
        effective_start_at: '2026-12-15T00:00:00Z',
        effective_end_at: '2026-12-18T00:00:00Z',
      },
      now
    ),
    'revoked'
  );
});

test('buildDocuTrackerSigningBinding changes when OIC designation, version, occurrence, or enrollment changes', () => {
  const base = {
    documentId: MEMO_DOC_ID,
    workflowVersion: 3,
    stepOccurrenceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    fieldId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    enrollmentId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    enrollmentVersionNo: 1,
    oicDesignationId: DESIG_ID,
    oicDesignationVersion: 1,
    intendedAction: 'oic_sign_field',
  };
  const d1 = oic.buildDocuTrackerSigningBinding(base);
  const d2 = oic.buildDocuTrackerSigningBinding({ ...base });
  assert.equal(d1, d2);
  assert.notEqual(d1, oic.buildDocuTrackerSigningBinding({ ...base, oicDesignationVersion: 2 }));
  assert.notEqual(d1, oic.buildDocuTrackerSigningBinding({ ...base, enrollmentVersionNo: 2 }));
  assert.notEqual(
    d1,
    oic.buildDocuTrackerSigningBinding({
      ...base,
      stepOccurrenceId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    })
  );
  assert.notEqual(d1, oic.buildDocuTrackerSigningBinding({ ...base, oicDesignationId: null }));
});

function makeMockPool(handler) {
  const client = {
    query: (sql, params) => handler(sql, params),
    release: () => {},
  };
  return {
    query: (sql, params) => handler(sql, params),
    connect: async () => client,
  };
}

test('createOicDesignation rejects unauthorized user, self-delegation, wildcard doc types, and missing memo', async () => {
  const poolNoPerm = makeMockPool(async (sql) => {
    if (sql.includes('to_regclass')) return { rows: [{ ready: true }] };
    if (sql.includes('FROM users')) {
      return {
        rows: [{ id: U_ADMIN, full_name: 'Admin', role: 'admin', is_active: true, employment_status: 'active' }],
      };
    }
    if (sql.includes('FROM docutracker_permissions')) return { rows: [] };
    return { rows: [] };
  });

  await assert.rejects(
    () =>
      oic.createOicDesignation(poolNoPerm, { id: U_ADMIN, role: 'admin' }, {
        primary_user_id: U_PRIMARY,
        alternate_user_id: U_ALT,
      }),
    (err) => err.status === 403
  );

  const poolWithManage = makeMockPool(async (sql) => {
    if (sql.includes('to_regclass')) return { rows: [{ ready: true }] };
    if (sql.includes('FROM users')) {
      return {
        rows: [{ id: U_ADMIN, full_name: 'Manager', role: 'hr', is_active: true, employment_status: 'active' }],
      };
    }
    if (sql.includes('FROM docutracker_permissions')) {
      return {
        rows: [{ user_id: U_ADMIN, role_id: null, document_type: '*', action: 'manage_oic_designations', granted: true }],
      };
    }
    return { rows: [] };
  });

  // Same primary and alternate
  await assert.rejects(
    () =>
      oic.createOicDesignation(poolWithManage, { id: U_ADMIN, role: 'hr' }, {
        primary_user_id: U_PRIMARY,
        alternate_user_id: U_PRIMARY,
      }),
    /must be different employees/
  );

  // Wildcard document type prohibited
  await assert.rejects(
    () =>
      oic.createOicDesignation(poolWithManage, { id: U_ADMIN, role: 'hr' }, {
        primary_user_id: U_PRIMARY,
        alternate_user_id: U_ALT,
        acting_title: 'Officer-in-Charge, Accounting Office',
        reason: 'Official travel',
        memo_number: 'OIC-2026-01',
        memo_date: '2026-12-10',
        effective_start_at: '2026-12-15',
        effective_end_at: '2026-12-18',
        allowed_actions: ['sign_in_app'],
        document_types: ['*'],
        memo_source: 'docutracker_document',
        memo_document_id: MEMO_DOC_ID,
      }),
    /Wildcard '\*' is not allowed/
  );

  // Missing memo file when uploaded_file
  await assert.rejects(
    () =>
      oic.createOicDesignation(poolWithManage, { id: U_ADMIN, role: 'hr' }, {
        primary_user_id: U_PRIMARY,
        alternate_user_id: U_ALT,
        acting_title: 'Officer-in-Charge, Accounting Office',
        reason: 'Official travel',
        memo_number: 'OIC-2026-01',
        memo_date: '2026-12-10',
        effective_start_at: '2026-12-15',
        effective_end_at: '2026-12-18',
        allowed_actions: ['sign_in_app'],
        document_types: ['memo'],
        memo_source: 'uploaded_file',
      }),
    /Supporting OIC memorandum file/i
  );
});

test('verifyOicDesignation blocks self-verification and maps GiST overlap (23P01) to 409 CONFLICT', async () => {
  const poolSelf = makeMockPool(async (sql) => {
    if (sql.includes('to_regclass')) return { rows: [{ ready: true }] };
    if (sql.includes('FROM users')) {
      return {
        rows: [{ id: U_VERIFIER, full_name: 'Verifier', role: 'hr', is_active: true, employment_status: 'active' }],
      };
    }
    if (sql.includes('FROM docutracker_permissions')) {
      return {
        rows: [{ user_id: U_VERIFIER, role_id: null, document_type: '*', action: 'verify_oic_designations', granted: true }],
      };
    }
    if (sql.includes('FROM docutracker_oic_designations WHERE id = $1::uuid FOR UPDATE')) {
      return {
        rows: [{
          id: DESIG_ID,
          status: 'pending_verification',
          submitted_by: U_VERIFIER,
          primary_user_id: U_PRIMARY,
          alternate_user_id: U_ALT,
          version_no: 1,
        }],
      };
    }
    return { rows: [] };
  });

  await assert.rejects(
    () => oic.verifyOicDesignation(poolSelf, { id: U_VERIFIER, role: 'hr' }, DESIG_ID, {}),
    (err) => err.status === 403 && /Independent verification is required/.test(err.message)
  );

  const poolOverlap = makeMockPool(async (sql) => {
    if (sql.includes('to_regclass')) return { rows: [{ ready: true }] };
    if (sql.includes('FROM users')) {
      return {
        rows: [{ id: U_VERIFIER, full_name: 'Verifier', role: 'hr', is_active: true, employment_status: 'active' }],
      };
    }
    if (sql.includes('FROM docutracker_permissions')) {
      return {
        rows: [{ user_id: U_VERIFIER, role_id: null, document_type: '*', action: 'verify_oic_designations', granted: true }],
      };
    }
    if (sql.includes('FROM docutracker_oic_designations WHERE id = $1::uuid FOR UPDATE')) {
      return {
        rows: [{
          id: DESIG_ID,
          status: 'pending_verification',
          submitted_by: U_ADMIN,
          primary_user_id: U_PRIMARY,
          alternate_user_id: U_ALT,
          version_no: 1,
        }],
      };
    }
    if (sql.includes('UPDATE docutracker_oic_designation_scopes')) {
      const err = new Error('exclusion constraint violation');
      err.code = '23P01';
      throw err;
    }
    return { rows: [] };
  });

  await assert.rejects(
    () => oic.verifyOicDesignation(poolOverlap, { id: U_VERIFIER, role: 'hr' }, DESIG_ID, {}),
    (err) => err.status === 409 && /overlapping effective period/.test(err.message)
  );
});

test('findActiveOicDesignationForAction fails closed on ambiguous multiple matches', async () => {
  const db = makeMockPool(async (sql) => {
    if (sql.includes('to_regclass')) return { rows: [{ ready: true }] };
    return {
      rows: [
        { id: DESIG_ID, primary_user_id: U_PRIMARY },
        { id: '88888888-8888-4888-8888-888888888888', primary_user_id: U_PRIMARY },
      ],
    };
  });

  await assert.rejects(
    () =>
      oic.findActiveOicDesignationForAction(db, {
        alternateUserId: U_ALT,
        primaryUserIds: [U_PRIMARY],
        documentType: 'memo',
        action: 'sign_in_app',
      }),
    (err) => err.status === 409 && /Multiple overlapping OIC designations/.test(err.message)
  );
});

test('getAuthorizedMemorandumDownload blocks unrelated employees from confidential OIC memoranda', async () => {
  const db = makeMockPool(async (sql) => {
    if (sql.includes('FROM docutracker_oic_designations')) {
      return {
        rows: [{
          id: DESIG_ID,
          submitted_by: U_ADMIN,
          primary_user_id: U_PRIMARY,
          alternate_user_id: U_ALT,
          memo_source: 'docutracker_document',
          memo_document_id: MEMO_DOC_ID,
        }],
      };
    }
    if (sql.includes('FROM users')) {
      return {
        rows: [{ id: U_OTHER, full_name: 'Other', role: 'employee', is_active: true, employment_status: 'active' }],
      };
    }
    if (sql.includes('FROM docutracker_permissions')) return { rows: [] };
    return { rows: [] };
  });

  await assert.rejects(
    () => oic.getAuthorizedMemorandumDownload(db, { id: U_OTHER, role: 'employee' }, DESIG_ID),
    (err) => err.status === 403 && /confidential OIC memorandum/.test(err.message)
  );
});
