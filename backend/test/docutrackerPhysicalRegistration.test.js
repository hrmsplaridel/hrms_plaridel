'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const test = require('node:test');
const { physicalScanSuggestions, scanPhysicalRegistration } = require('../src/services/docutrackerPhysicalRegistration');

test('registration OCR suggests bounded fields without including scan text', () => {
  assert.deepEqual(physicalScanSuggestions(`MEMORANDUM
Memo No.:ABC-2026-01
Date: 2026-12-18
From: Engineering
Subject: Inspection schedule
Sensitive body text`), {
    document_type: 'memo', title: 'Inspection schedule', official_document_number: 'ABC-2026-01',
    original_document_date: '2026-12-18', originating_office: 'Engineering',
  });
  assert.equal(physicalScanSuggestions('Date: 2026-02-30').original_document_date, null);
  assert.equal(physicalScanSuggestions('Date: December 18, 2026').original_document_date, '2026-12-18');
  assert.equal(physicalScanSuggestions('Date: 18 December 2026').original_document_date, '2026-12-18');
  assert.equal(physicalScanSuggestions('Date: 03/04/2026').original_document_date, null);
});

test('scan removes the incoming file and job artifacts on success, unavailable OCR and failure', async (t) => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dt-registration-test-'));
  t.after(() => fs.rm(tempRoot, { recursive: true, force: true }));
  const scan = Buffer.from('synthetic bytes');
  const config = { enabled: true, tempRoot };
  async function extract(file, { configOverride }) {
    assert.deepEqual(await fs.readFile(file), scan);
    await fs.writeFile(path.join(configOverride.tempRoot, 'raster'), 'temporary output');
    return { extracted_text: 'Subject: Walkthrough' };
  }
  assert.equal((await scanPhysicalRegistration(scan, { config, extract })).title, 'Walkthrough');
  assert.deepEqual(await fs.readdir(tempRoot), []);
  assert.equal(await scanPhysicalRegistration(scan, { config, extract: async () => ({}) }), null);
  assert.deepEqual(await fs.readdir(tempRoot), []);
  await assert.rejects(scanPhysicalRegistration(scan, { config, extract: async () => { throw new Error('bad scan'); } }), /bad scan/);
  assert.deepEqual(await fs.readdir(tempRoot), []);
  assert.equal(await scanPhysicalRegistration(scan, { config: { ...config, enabled: false }, extract }), null);
});
