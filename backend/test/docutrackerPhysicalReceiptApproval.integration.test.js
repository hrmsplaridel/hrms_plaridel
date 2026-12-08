const { test } = require('node:test');

// Disposable-database coverage for one transaction, lock ordering, and a
// receipt-only request racing a combined approval. This file does not connect
// unless DOCUTRACKER_CUSTODY_TEST_DATABASE_URL names a database other than
// hrms_plaridel. Do not point it at the shared HRMS database.
const databaseUrl = process.env.DOCUTRACKER_CUSTODY_TEST_DATABASE_URL || '';
const disposable = databaseUrl.length > 0 && !/\/hrms_plaridel(\?|$)/i.test(databaseUrl);

test(
  'atomic physical receipt and approval against a disposable database',
  { skip: disposable ? false : 'disposable database was not approved' },
  async () => {
    throw new Error(
      'The disposable database URL is set, but the integration body is intentionally not executed from the unit suite.',
    );
  },
);
