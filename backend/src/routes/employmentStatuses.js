const express = require('express');
const { pool } = require('../config/db');
const { authMiddleware } = require('../middleware/auth');
const { requireAdmin } = require('../middleware/rbac');
const { requireDtrFeatureIfAdmin } = require('../middleware/dtrAccess');
const {
  EmploymentStatusError,
  listEmploymentStatuses,
  createSeparationReason,
  updateSeparationReason,
} = require('../services/employmentStatuses');

const router = express.Router();
const protect = [authMiddleware];
const manage = [requireAdmin, requireDtrFeatureIfAdmin('employees_allowed')];

function sendError(res, error, fallback) {
  if (error instanceof EmploymentStatusError) {
    return res.status(error.statusCode).json({ error: error.message });
  }
  console.error(fallback, error);
  return res.status(500).json({ error: fallback });
}

// GET /api/employment-statuses?include_disabled=true
// Labels are needed wherever a status is shown, so any signed-in user may read them.
router.get('/', ...protect, async (req, res) => {
  try {
    const includeDisabled = req.query.include_disabled === 'true';
    res.json(await listEmploymentStatuses(pool, { includeDisabled }));
  } catch (error) {
    sendError(res, error, 'Could not load employment statuses');
  }
});

// POST /api/employment-statuses { label, allows_return }
router.post('/', ...protect, ...manage, async (req, res) => {
  try {
    res.status(201).json(await createSeparationReason(pool, req.body, req.user.id));
  } catch (error) {
    sendError(res, error, 'Could not add the separation reason');
  }
});

// PATCH /api/employment-statuses/:code { label?, allows_return?, is_enabled?, sort_order? }
router.patch('/:code', ...protect, ...manage, async (req, res) => {
  try {
    res.json(await updateSeparationReason(pool, req.params.code, req.body, req.user.id));
  } catch (error) {
    sendError(res, error, 'Could not update the separation reason');
  }
});

module.exports = router;
