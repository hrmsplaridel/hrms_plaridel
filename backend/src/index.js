const path = require('path');
require('dotenv').config({
  path: path.resolve(__dirname, '../.env'),
  override: true,
});
const express = require('express');
const cors = require('cors');
const { pool } = require('./config/db');
const { Pool } = require('pg');
const { HealthMonitor, createProbe } = require('./services/systemHealth');
const { createSystemHealthRouter } = require('./routes/systemHealth');
const { BackupService } = require('./services/systemBackups');
const { createSystemBackupsRouter } = require('./routes/systemBackups');
const { createAttendanceResetRouter } = require('./routes/attendanceReset');
const { createAttendanceResetService } = require('./services/attendanceReset');
const backupService = new BackupService({ db: pool });
const { initWebSocket } = require('./websockets/biometricStream');
const { initAppEventsWebSocket } = require('./websockets/appEvents');
const { scheduleLeaveMonthlyAccrualCron } = require('./jobs/leaveMonthlyAccrualScheduler');
const { scheduleYearEndForcedLeaveCron } = require('./jobs/leaveYearEndForcedLeaveScheduler');
const { scheduleAttendanceAlertCron } = require('./jobs/attendanceAlertScheduler');
const {
  scheduleAuthRefreshTokenCleanupCron,
} = require('./jobs/authRefreshTokenCleanupScheduler');
const {
  createApiRateLimits,
} = require('./middleware/rateLimiters');
const { registerLongBondPaperForm } = require('./utils/registerLongBondPaper');

const authRoutes = require('./routes/auth');
const departmentsRoutes = require('./routes/departments');
const officesRoutes = require('./routes/offices');
const positionsRoutes = require('./routes/positions');
const shiftsRoutes = require('./routes/shifts');
const assignmentsRoutes = require('./routes/assignments');
const weeklySchedulesRoutes = require('./routes/weeklySchedules');
const employeeOtherPositionsRoutes = require('./routes/employeeOtherPositions');
const employeesRoutes = require('./routes/employees');
const employmentStatusesRoutes = require('./routes/employmentStatuses');
const uploadRoutes = require('./routes/upload');
const filesRoutes = require('./routes/files');
const holidaysRoutes = require('./routes/holidays');
const dtrReportSignatoriesRoutes = require('./routes/dtrReportSignatories');
const attendancePoliciesRoutes = require('./routes/attendancePolicies');
const policyAssignmentsRoutes = require('./routes/policyAssignments');
const biometricDevicesRoutes = require('./routes/biometricDevices');
const biometricAttendanceLogsRoutes = require('./routes/biometricAttendanceLogs');
const overtimeRoutes = require('./routes/overtime');
const calendarRoutes = require('./routes/calendar');
const dtrDailySummaryRoutes = require('./routes/dtrDailySummary');
const dtrAssistantRoutes = require('./routes/dtrAssistant');
const docutrackerRoutes = require('./routes/docutracker');
const trainingDailyReportsRoutes = require('./routes/trainingDailyReports');
const ldTrainingRequirementsRoutes = require('./routes/ldTrainingRequirements');
const rspJobVacanciesRoutes = require('./routes/rspJobVacancies');
const rspExamQuestionsRoutes = require('./routes/rspExamQuestions');
const rspCustomExamsRoutes = require('./routes/rspCustomExams');
const rspExamTimeLimitsRoutes = require('./routes/rspExamTimeLimits');
const rspApplicationsRoutes = require('./routes/rspApplications');
const rspEmailVerificationPublicRoutes = require('./routes/rspEmailVerificationPublic');
const rspStorageRoutes = require('./routes/rspStorage');
const rspLdSavedEntriesRoutes = require('./routes/rspLdSavedEntries');
const formPrintTemplatesRoutes = require('./routes/formPrintTemplates');
const mayorEndorsementsRoutes = require('./routes/mayorEndorsements');
const leaveRoutes = require('./routes/leaveRoutes');
const notificationsRoutes = require('./routes/notifications');
const locatorSlipsRoutes = require('./routes/locatorSlips');
const contactPublicRoutes = require('./routes/contactPublic');
const {
  isEmailJsConfiguredForHireEmail,
  isEmailJsContactConfigured,
} = require('./utils/emailJsMail');
const { getPasswordResetSmsStatus } = require('./utils/passwordResetSms');

const { startDocutrackerEscalationWorker } = require('./services/docutrackerEscalationWorker');
const { validateEmployeeSchema } = require('./services/employeeSchemaValidation');
const { validateAssignmentSchema } = require('./services/assignmentSchemaValidation');
const { validateHolidayTemplateSchema } = require('./services/holidayTemplateSchemaValidation');

const app = express();
app.disable('x-powered-by');

// Dedicated, bounded probe connection so an outage cannot exhaust the application pool.
const healthDatabase = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
  connectionTimeoutMillis: 5000,
  query_timeout: 5000,
  statement_timeout: 5000,
  idleTimeoutMillis: 10000,
  allowExitOnIdle: true,
});
healthDatabase.on('error', () => {}); // Failed probes are reported on the health page.
const healthMonitor = new HealthMonitor({
  directory: process.env.SYSTEM_HEALTH_DATA_DIR || path.resolve(__dirname, '../.system-health'),
  probe: createProbe(healthDatabase, process.env.SYSTEM_HEALTH_DISK_PATH || path.resolve(__dirname, '../uploads')),
});

// Behind nginx/Caddy on Kamatera (HTTPS) so req.ip / rate limits see real client IP
if (process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true') {
  app.set('trust proxy', 1);
}

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0'; // 0.0.0.0 = accessible from LAN

function assertProductionSecret(name, value, otherValue) {
  if (process.env.NODE_ENV !== 'production') return;
  if (!value || value.length < 32 || /change-in-production|your-secret/i.test(value)) {
    throw new Error(`${name} must be a non-placeholder secret of at least 32 characters`);
  }
  if (otherValue && value === otherValue) {
    throw new Error('JWT_SECRET and JWT_REFRESH_SECRET must be different');
  }
}
assertProductionSecret('JWT_SECRET', process.env.JWT_SECRET, process.env.JWT_REFRESH_SECRET);
assertProductionSecret('JWT_REFRESH_SECRET', process.env.JWT_REFRESH_SECRET);

if (!process.env.JWT_SECRET) {
  console.warn('[warn] JWT_SECRET not set; auth routes will fail. Add JWT_SECRET to .env');
}
if (!process.env.JWT_REFRESH_SECRET) {
  console.warn(
    '[warn] JWT_REFRESH_SECRET not set; login/register/refresh will fail. Add JWT_REFRESH_SECRET to .env',
  );
}

// Middleware (large limit: RSP/L&D forms e.g. turn-around tables with many JSON rows)
const corsOrigins = process.env.CORS_ORIGINS?.split(',').map((s) => s.trim()).filter(Boolean);
const isLocalDevelopment = process.env.NODE_ENV !== 'production';

function isLocalBrowserOrigin(origin) {
  try {
    const u = new URL(origin);
    const host = u.hostname.toLowerCase();
    const local =
      host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
    return local && (u.protocol === 'http:' || u.protocol === 'https:');
  } catch {
    return false;
  }
}

// Flutter web debug uses a random localhost port (not only :5000 / :5050).
// Allow those in development, plus CORS_ORIGINS. Native / curl have no Origin.
app.use(
  cors({
    exposedHeaders: ['Retry-After', 'RateLimit', 'RateLimit-Policy', 'X-Signature-Challenge'],
    origin(origin, callback) {
      if (
        !origin ||
        corsOrigins?.includes(origin) ||
        (isLocalDevelopment && isLocalBrowserOrigin(origin))
      ) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
  }),
);
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  // Public API is called from Flutter web on other localhost ports / 127.0.0.1.
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  next();
});
app.use(express.json({ limit: '15mb' }));
app.use(require('./services/signatureAuthorization').signingRequestContext);

// --- Routes ---
// Health
app.get('/health', (_req, res) => {
  res.json({ ok: true, message: 'HRMS API is running' });
});

app.get('/health/db', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({
      ok: true,
      message: 'PostgreSQL connection OK',
    });
  } catch (err) {
    console.error('[health/db]', err.message);
    res.status(503).json({
      ok: false,
      error: 'Database health check failed',
      message: 'PostgreSQL connection failed',
    });
  }
});

// API routes
app.use('/api', ...createApiRateLimits());
app.use('/api/signature-security',require('./routes/signatureSecurity'));
app.use('/auth', authRoutes);
app.use('/auth/password-reset-assistance', require('./routes/passwordResetAssistance').publicRouter);
app.use('/api/password-reset-requests', require('./routes/passwordResetAssistance').adminRouter);
app.use('/api/departments', departmentsRoutes);
app.use('/api/offices', officesRoutes);
app.use('/api/positions', positionsRoutes);
app.use('/api/shifts', shiftsRoutes);
app.use('/api/assignments', assignmentsRoutes);
app.use('/api/weekly-schedules', weeklySchedulesRoutes);
app.use('/api/employee-other-positions', employeeOtherPositionsRoutes);
app.use('/api/employees', employeesRoutes);
app.use('/api/employment-statuses', employmentStatusesRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/files', filesRoutes);
app.use('/api/holidays', holidaysRoutes);
app.use('/api/dtr-report-signatories', dtrReportSignatoriesRoutes);
app.use('/api/attendance-policies', attendancePoliciesRoutes);
app.use('/api/policy-assignments', policyAssignmentsRoutes);
app.use('/api/biometric-devices', biometricDevicesRoutes);
app.use('/api/biometric-attendance-logs', biometricAttendanceLogsRoutes);
app.use('/api/overtime', overtimeRoutes);
app.use('/api/calendar', calendarRoutes);
app.use('/api/dtr-daily-summary', dtrDailySummaryRoutes);
app.use('/api/system-audit', require('./routes/systemAudit'));
app.use('/api/system-health', createSystemHealthRouter(healthMonitor, undefined, backupService));
app.use('/api/system-backups', createSystemBackupsRouter(backupService));
app.use('/api/attendance-reset', createAttendanceResetRouter(createAttendanceResetService({ db: pool })));
app.use('/api/account-creation-access', require('./routes/accountCreationAccess'));
app.use('/api/dtr-access', require('./routes/dtrAccess'));
app.use('/api/rsp-access', require('./routes/rspAccess'));
app.use('/api/ld-access', require('./routes/ldAccess'));
app.use('/api/dtr-assistant', dtrAssistantRoutes);
app.use('/api/docutracker', docutrackerRoutes);
app.use('/api/training-daily-reports', trainingDailyReportsRoutes);
app.use('/api/ld/training-requirements', ldTrainingRequirementsRoutes);
app.use('/api/rsp/job-vacancies', rspJobVacanciesRoutes);
app.use('/api/rsp/exam-questions', rspExamQuestionsRoutes);
app.use('/api/rsp/custom-exams', rspCustomExamsRoutes);
app.use('/api/rsp/exam-time-limits', rspExamTimeLimitsRoutes);
app.use('/api/rsp/applications', rspApplicationsRoutes);
app.use('/api/rsp/email-verification', rspEmailVerificationPublicRoutes);
app.use('/api/rsp/storage', rspStorageRoutes);
app.use('/api/rsp-ld-saved-entries', rspLdSavedEntriesRoutes);
app.use('/api/form-print-templates', formPrintTemplatesRoutes);
app.use('/api/mayor/endorsements', mayorEndorsementsRoutes);
app.use('/api/approval-workflows', require('./middleware/auth').authMiddleware, require('./routes/approvalWorkflows'));
app.use('/api/leave', leaveRoutes);
app.use('/api/notifications', notificationsRoutes);
app.use('/api/locator-slips', locatorSlipsRoutes);
app.use('/api/contact', contactPublicRoutes);

// --- Start server ---
async function startServer() {
  await validateEmployeeSchema(pool);
  console.log('[startup] Employee database schema validated.');
  await validateAssignmentSchema(pool);
  console.log('[startup] Assignment database schema validated.');
  await validateHolidayTemplateSchema(pool);
  console.log('[startup] Holiday template database schema validated.');
  registerLongBondPaperForm();

  const server = app.listen(PORT, HOST, () => {
  console.log(`HRMS API listening on http://${HOST}:${PORT}`);
  console.log('  GET  /health           - app health');
  console.log('  GET  /health/db        - database health');
  if (isEmailJsConfiguredForHireEmail()) {
    console.log('  EmailJS hire email     - enabled (POST …/send-hire-email)');
  } else {
    console.log(
      '  EmailJS hire email     - off (set EMAILJS_SERVICE_ID, EMAILJS_PUBLIC_KEY, EMAILJS_TEMPLATE_HIRE_CREDENTIALS_ID; else SMTP)',
    );
  }
  if (isEmailJsContactConfigured()) {
    console.log('  EmailJS contact form   - enabled (POST /api/contact)');
  }
  const smsStatus = getPasswordResetSmsStatus();
  if (smsStatus.configured) {
    console.log(`  SMS OTP (${smsStatus.provider}) - enabled (POST /auth/forgot-password)`);
  } else {
    console.log(`  SMS OTP (${smsStatus.provider}) - off (check SMS provider configuration)`);
  }
  if (rspEmailVerificationPublicRoutes.rspEmailOtpEnrollmentActive?.()) {
    console.log(
      '  RSP email OTP          - enabled (GET/POST /api/rsp/email-verification/*)',
    );
    console.log(
      '  EmailJS OTP mail       - requires non-browser API + Private Key in EmailJS Security',
    );
  }
  if (isEmailJsConfiguredForHireEmail() || isEmailJsContactConfigured()) {
    console.log(
      '  EmailJS security      - allow non-browser API: https://dashboard.emailjs.com/admin/account/security',
    );
    console.log(
      '  EmailJS strict mode   - set EMAILJS_PRIVATE_KEY if dashboard requires Private Key (403)',
    );
  }
  console.log('  POST /auth/login       - login');
  console.log('  POST /auth/register    - disabled (use Create Account)');
  console.log('  POST /auth/refresh     - new access token (refresh token body)');
  console.log('  POST /auth/logout      - revoke refresh token');
  console.log('  GET  /auth/me          - current user (requires JWT)');
  console.log('  API  /api/departments  /api/positions  /api/shifts');
  console.log('  API  /api/assignments  /api/employees');
  console.log('  POST /api/upload/avatar  GET /api/files/avatar/:userId');
  console.log('  PUT   /api/rsp/job-vacancies  - update landing page vacancy entries');
  console.log('  PATCH /api/rsp/job-vacancies/accepting - hiring on/off (auto-save)');
  console.log('  PUT  /api/rsp/exam-questions/:examType - admin save exam questions');
  console.log('  GET  /api/rsp/exam-time-limits - public exam countdown limits');
  console.log('  PUT  /api/rsp/exam-time-limits - admin set per-exam time limits (seconds)');
  console.log('  DELETE /api/rsp/applications/:applicationId - admin delete applicant');
  console.log('  GET  /api/rsp/storage/view-token - admin token for /api/files/recruitment-attachment');
  console.log('  GET  /api/rsp/storage/signed-url - admin signed attachment URL (service role)');
  console.log('  API  /api/rsp-ld-saved-entries/:table - RSP/L&D saved forms (admin JWT, PostgreSQL)');
  scheduleLeaveMonthlyAccrualCron(pool);
  void healthMonitor.start();
  backupService.start();
  scheduleYearEndForcedLeaveCron(pool);
  scheduleAttendanceAlertCron(pool);
  scheduleAuthRefreshTokenCleanupCron(pool);
  // DocuTracker: server-side escalation worker (workflow control).
  try {
    startDocutrackerEscalationWorker();
  } catch (e) {
    console.error('[docutracker escalation worker] failed to start', e);
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(
      `[error] Port ${PORT} is already in use. Stop the other server or run: npm run dev`,
    );
    process.exit(1);
  }
  throw err;
});
server.on('close', () => {
  healthMonitor.stop();
  backupService.stop();
  void healthDatabase.end();
});

// Initialize WebSocket servers and route upgrade requests by path.
const biometricWss = initWebSocket();
const appEventsWss = initAppEventsWebSocket();

server.on('upgrade', (req, socket, head) => {
  let pathname;
  try {
    pathname = new URL(req.url, `http://${req.headers.host || 'localhost'}`)
      .pathname;
  } catch (_) {
    socket.destroy();
    return;
  }

  const targetWss =
    pathname === '/ws/biometrics'
      ? biometricWss
      : pathname === '/ws/app'
        ? appEventsWss
        : null;

  if (!targetWss) {
    socket.destroy();
    return;
  }

  targetWss.handleUpgrade(req, socket, head, (ws) => {
    targetWss.emit('connection', ws, req);
  });
});

  return server;
}

startServer().catch((error) => {
  console.error(`[startup] ${error.message}`);
  process.exit(1);
});
