const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument, decodePDFRawStream } = require('pdf-lib');
const { prepareDocuTrackerBackground, renderStoredDocuTrackerBackground } = require('../src/services/docutrackerPrintBackground');
const { validateLocatorBackground, mergeLocatorBackground } = require('../src/services/locatorPrintTemplates');
const { printLayoutPageSize } = require('../src/services/printLayoutPageSettings');

const wide = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAADwAAAAeCAIAAAD/+uoYAAAAuklEQVR4nO2YsQ3CMBREL6fMwB4egElgh1RUNGmoqDIE8/yVKNJEKZAtXwwn85rIjhQ9nRz75OF0vsINwpBxfcz3GxyYH0/XpAlDCEMI3x9RS1ou22FMr5+W3uluJ0OnzqONM99+RzrHKYm8NdL5Nknhbbl7sP4TpeGl6rB7Tbo9hCFEn9JReNRF9dHYa9IoCS8UDUSWdI5NiDqTcnl8dgpdyxNX09XMrE8fZLmj492jMYQhw/8uD214A2yEKobZQqCTAAAAAElFTkSuQmCC', 'base64');
const tall = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAB4AAAA8CAIAAAD+Np3IAAAAvElEQVR4nGMUs41hoA1gopG5DAwMLBCqobqUioY2tHbT1tVMo0ajgtEAQQOjAYIGRgMEDYwGCBoYDRDsdSNBYDgxGpl7Pn8pFYw2RDUUWRC/BUxkmEukLBPZOgmqYaLEXPwq6Z6uDYl2Mh71o7lxoAPkPBH5mKD6gYjG80Q7HJdKfK4+T4TpeNQQCJDzeE3HL0u4UD0P1k+T8pq8NDOa0THBaMmHBkYDBA2MBggaGA0QNDAaIGiAcUiOTgIAJ7oqwnke95EAAAAASUVORK5CYII=', 'base64');

test('wide and tall backgrounds fit portrait and landscape paper without stretching', async () => {
  await assert.rejects(validateLocatorBackground(wide, 'image/png'), { status: 400 });
  for (const orientation of ['portrait', 'landscape']) {
    const layout = { orientation, paper_size: 'letter' };
    for (const [image, ratio] of [[wide, 2], [tall, .5]]) {
      const rendered = await prepareDocuTrackerBackground(image, 'image/png', layout);
      const background = await PDFDocument.load(rendered);
      const page = background.getPage(0);
      const [width, height] = printLayoutPageSize(layout);
      assert.deepEqual(page.getSize(), { width, height });
      const stream = background.context.lookup(page.node.Contents().get(0));
      const instructions = Buffer.from(decodePDFRawStream(stream).decode()).toString('ascii');
      const transforms = [...instructions.matchAll(/^([\d.]+) 0 0 ([\d.]+) ([\d.]+) ([\d.]+) cm$/gm)];
      const [, w, h] = transforms.find(([, sx, sy]) => Number(sx) > 1 && Number(sy) > 1).map(Number);
      assert.equal(Number(w) / Number(h), ratio);
      const [, , , x, y] = transforms[0].map(Number);
      assert.equal(x, (width - w) / 2);
      assert.equal(y, (height - h) / 2);
      const overlay = await PDFDocument.create();
      overlay.addPage([width, height]).drawText('Synthetic first page');
      overlay.addPage([width, height]).drawText('Synthetic continuation');
      const merged = await PDFDocument.load(await mergeLocatorBackground(rendered, await overlay.save(), layout));
      assert.equal(merged.getPageCount(), 2);
      assert.deepEqual(merged.getPage(1).getSize(), { width, height });
    }
  }
});

test('unexpected formats and corrupt images are rejected before saving a background', async () => {
  const layout = { orientation: 'portrait' };
  await assert.rejects(prepareDocuTrackerBackground(wide, 'image/gif', layout), /PNG, JPEG, or single-page PDF/);
  await assert.rejects(prepareDocuTrackerBackground(Buffer.from('invalid PNG'), 'image/png', layout), /could not be decoded/);
});

test('placement stays in page coordinates when a saved image is rendered again', async () => {
  for (const [mode, expected] of [
    ['fit', '306 0 0 153 0 0 cm'],
    ['cover', '792 0 0 396 0 0 cm'],
    ['stretch', '306 0 0 396 0 0 cm'],
  ]) {
    const print_layout = {
      orientation: 'portrait', paper_size: 'letter', background_source_mime: 'image/png',
      background_placement: { mode, scale: .5, offset_x: .25, offset_y: -.25 },
    };
    const row = { print_layout, background_pdf: wide };
    const doc = await PDFDocument.load(await renderStoredDocuTrackerBackground(row));
    const page = doc.getPage(0);
    const instructions = Buffer.from(decodePDFRawStream(doc.context.lookup(page.node.Contents().get(0))).decode())
      .toString('ascii');
    assert.ok(instructions.includes(expected));
    const translation = mode === 'fit' ? '306 517.5' : mode === 'cover' ? '63 396' : '306 396';
    assert.ok(instructions.includes(`1 0 0 1 ${translation} cm`));
  }
  await assert.rejects(prepareDocuTrackerBackground(wide, 'image/png', {
    orientation: 'portrait', background_placement: { scale: 0 },
  }), /scale from 25%/);
});
