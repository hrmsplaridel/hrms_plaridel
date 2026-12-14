const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument, PDFName } = require('pdf-lib');
const { appendSupplementalPdf } = require('../src/services/docutrackerSupplementalPdf');

test('supplemental PDF preserves original page content and appends one page per verified signature', async () => {
  const source = await PDFDocument.create();
  source.addPage([400, 600]).drawText('Original official page');
  source.addPage([300, 450]).drawText('Original second page');
  const bytes = await source.save();
  assert.equal(await appendSupplementalPdf(bytes, [], 'MEMO-1'), bytes);
  const specimen = {
    signature_image_base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    mime_type: 'image/png', integrity_status: 'verified', responsibility: 'Approved by',
    signer_name: 'Ana Reyes', step_label: 'Final review', action: 'supplemental_sign_and_approve',
    signed_at: new Date('2026-12-14T00:00:00Z'),
  };
  const completed = await appendSupplementalPdf(bytes, [specimen, { ...specimen, signer_name: 'José Cruz' }], 'MEMO-1');
  const original = await PDFDocument.load(bytes);
  const result = await PDFDocument.load(completed);
  assert.equal(result.getPageCount(), 4);
  for (let index = 0; index < original.getPageCount(); index++) {
    const prior = original.getPage(index);
    const current = result.getPage(index);
    assert.deepEqual(current.getSize(), prior.getSize());
    const key = PDFName.of('Contents');
    const contentBytes = (pdf, page) => pdf.context.lookup(page.node.get(key).get(0)).getContents();
    assert.deepEqual(Buffer.from(contentBytes(result, current)), Buffer.from(contentBytes(original, prior)));
  }
  await assert.rejects(appendSupplementalPdf(bytes, [{ ...specimen, integrity_status: 'invalid' }], 'MEMO-1'), { status: 409 });
});
