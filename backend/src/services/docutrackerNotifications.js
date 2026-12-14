const { canUserPerformDocumentAction, createDocumentViewBatch } = require('./docutrackerWorkflowService');
const { isProtectedDocument } = require('./docutrackerConfidentiality');
const { pendingReceiptForNotification } = require('./docutrackerPhysicalCustodyService');
const { canVerifySignatureEnrollment } = require('./docutrackerSignatureEnrollmentService');
const { sameEntityId } = require('../utils/sameEntityId');

const ATTENTION_COPY = { title: 'Document update', body: 'A document requires your authorized attention.' };

async function projectIndependentNotice(db, user, notice) {
  if (notice.type === 'oic_designation') {
    const [, id, outcome] = String(notice.event_key || '').match(/^oic:([0-9a-f-]{36}):(approved|revoked)$/i) || [];
    if (!id) return null;
    const result = await db.query(
      `SELECT 1 FROM docutracker_oic_designations
       WHERE id::text = $1 AND (primary_user_id = $2 OR alternate_user_id = $2)
         AND status = $3 AND (status = 'revoked' OR effective_end_at > now())`,
      [id, user.id, outcome],
    );
    if (!result.rowCount) return null;
    return { title: 'OIC designation update', body: 'Review your OIC designation status.', destination: 'oic' };
  }
  if (notice.type.startsWith('signature_enrollment_')) {
    const [, id] = String(notice.event_key || '').match(/^sig_enroll_[a-z]+:([0-9a-f-]{36})(?::|$)/i) || [];
    if (!id) return null;
    const result = await db.query(
      'SELECT user_id, status FROM docutracker_signature_enrollments WHERE id::text = $1',
      [id],
    );
    const enrollment = result.rows[0];
    if (!enrollment) return null;
    if (notice.type === 'signature_enrollment_pending') {
      if (enrollment.status !== 'pending_verification' ||
          !(await canVerifySignatureEnrollment(db, user))) return null;
      return { title: 'Signature verification', body: 'A signature enrollment requires verification.', destination: 'signature_verification' };
    }
    if (sameEntityId(enrollment.user_id, user.id)) {
      return { title: 'Personal signature update', body: 'Review your signature enrollment status.', destination: 'signature_enrollment' };
    }
  }
  return null;
}

async function projectNotice(db, user, notice, decideDocument) {
  const common = { id: notice.id, read: notice.read, read_at: notice.read_at, created_at: notice.created_at };
  if (!notice.document_id) {
    const payload = await projectIndependentNotice(db, user, notice);
    return payload ? { ...common, ...payload, type: notice.type } : null;
  }
  const document = notice.access_document;
  if (!document || document.deleted_at) return null;
  const decision = await decideDocument(document, notice.type.startsWith('physical_'));
  if (decision === 'document') {
    const copy = isProtectedDocument(document) ? ATTENTION_COPY : { title: notice.title, body: notice.body };
    return { ...common, ...copy, document_id: notice.document_id, type: notice.type, destination: 'document' };
  }
  if (decision === 'receipt') {
    return {
      ...common, type: 'physical_receipt_pending', title: 'Physical receipt',
      body: 'A physical document is awaiting your receipt.', destination: 'physical_receipt',
    };
  }
  if (decision === 'oversight' && ['overdue', 'escalated'].includes(notice.type)) {
    return { ...common, ...ATTENTION_COPY, type: 'overdue', destination: 'oversight' };
  }
  return null;
}

async function listVisibleNotifications(db, user, { limit = 50, onlyUnread = false, id = null } = {}) {
  const visible = [];
  const decisions = new Map();
  const batch = createDocumentViewBatch(db, user);
  const decideDocument = (relationships) => (document, physicalEvent) => {
    const key = `${document.id}:${physicalEvent}`;
    if (!decisions.has(key)) {
      decisions.set(key, (async () => {
        const mayView = relationships.has(document.id) ? Boolean(relationships.get(document.id))
          : await canUserPerformDocumentAction(db, { user, document, action: 'view' });
        if (mayView) return 'document';
        if (physicalEvent && await pendingReceiptForNotification(db, user, document.id)) return 'receipt';
        if (user.role === 'admin' && document.needs_admin_intervention) return 'oversight';
        return null;
      })());
    }
    return decisions.get(key);
  };
  const batchSize = 100;
  for (let offset = 0; visible.length < limit; offset += batchSize) {
    const result = await db.query(
      `SELECT n.*, row_to_json(d) AS access_document
       FROM docutracker_notifications n
       LEFT JOIN docutracker_documents d ON d.id = n.document_id
       WHERE n.user_id = $1 AND ($2::uuid IS NULL OR n.id = $2)
         AND (NOT $3::boolean OR n.read IS NOT TRUE)
       ORDER BY n.created_at DESC, n.id DESC LIMIT $4 OFFSET $5`,
      [user.id, id, onlyUnread, batchSize, offset],
    );
    const documents = new Map(result.rows.filter((notice) => notice.access_document)
      .map((notice) => [notice.document_id, notice.access_document]));
    const projection = decideDocument(await batch([...documents.values()]));
    const page = await Promise.all(result.rows.map((notice) => projectNotice(db, user, notice, projection)));
    visible.push(...page.filter(Boolean));
    if (result.rows.length < batchSize) break;
  }
  return visible.slice(0, limit);
}

module.exports = { ATTENTION_COPY, listVisibleNotifications };
