// Statuses live in the employment_statuses table; every code other than
// active/inactive is a separation reason. The database FK guarantees existence.
const EMPLOYMENT_STATUS_CODE = /^[a-z][a-z0-9_]{1,39}$/;
const NON_SEPARATION_STATUSES = new Set(['active', 'inactive']);

function isEmploymentStatusCode(value) {
  return typeof value === 'string' && EMPLOYMENT_STATUS_CODE.test(value);
}

function isSeparationEmploymentStatus(value) {
  return isEmploymentStatusCode(value) && !NON_SEPARATION_STATUSES.has(value);
}

function normalizeEmploymentStatus(value) {
  return isEmploymentStatusCode(value) ? value : 'active';
}

function accountIsActiveForEmploymentStatus(employmentStatus) {
  return normalizeEmploymentStatus(employmentStatus) === 'active';
}

function leaveCreditEligibleForEmploymentStatus(
  employmentStatus,
  requestedEligibility
) {
  return (
    normalizeEmploymentStatus(employmentStatus) === 'active' &&
    requestedEligibility !== false
  );
}

module.exports = {
  EMPLOYMENT_STATUS_CODE,
  isEmploymentStatusCode,
  isSeparationEmploymentStatus,
  normalizeEmploymentStatus,
  accountIsActiveForEmploymentStatus,
  leaveCreditEligibleForEmploymentStatus,
};
