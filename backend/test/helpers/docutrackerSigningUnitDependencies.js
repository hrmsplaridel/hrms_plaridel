'use strict';

require('./isolatedSignatureDependencies');
const { withMockedModule } = require('./moduleMocks');
const restore = withMockedModule('../../src/services/signatureIntegrity', {
  ...require('../../src/services/signatureIntegrity'),
  // Workflow SQL fakes test authorization and persistence ordering independently
  // of the shared receipt projection. The signing-context tests use the real one.
  loadContent: async (_db, _scope, id) => ({ id, pages: [] }),
});
require('node:test').after(restore);
