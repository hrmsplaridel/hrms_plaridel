const { PDFDocument } = require('pdf-lib');
const { printLayoutPageSize, checkPrintBackgroundSize } = require('./printLayoutPageSettings');
const { validateLocatorBackground } = require('./locatorPrintTemplates');

function backgroundError(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function normalizeBackgroundPlacement(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw backgroundError('Invalid background placement.');
  }
  const { mode = 'fit', scale = 1, offset_x = 0, offset_y = 0 } = value;
  if (!['fit', 'cover', 'stretch'].includes(mode) ||
      !Number.isFinite(scale) || scale < .25 || scale > 4 ||
      ![offset_x, offset_y].every(offset => Number.isFinite(offset) && Math.abs(offset) <= 1)) {
    throw backgroundError('Choose a fitting mode, a scale from 25% to 400%, and offsets within one page.');
  }
  return { mode, scale, offset_x, offset_y };
}

async function prepareDocuTrackerBackground(bytes, mime, layout, placement = layout?.background_placement) {
  if (!bytes?.length || bytes.length > 5 * 1024 * 1024) {
    throw backgroundError('Choose a background file up to 5 MB.');
  }
  if (!['application/pdf', 'image/png', 'image/jpeg'].includes(mime)) {
    throw backgroundError('Choose a PNG, JPEG, or single-page PDF background.');
  }
  try {
    const pdf = await PDFDocument.create();
    const isPdf = mime === 'application/pdf';
    const artwork = isPdf ? (await pdf.embedPdf(await validateLocatorBackground(bytes, mime), [0]))[0]
      : mime === 'image/png' ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
    if (isPdf && !placement) {
      checkPrintBackgroundSize(artwork.width, artwork.height, layout);
    }
    const settings = normalizeBackgroundPlacement(placement);
    const [width, height] = printLayoutPageSize(layout);
    const ratio = (settings.mode === 'cover' ? Math.max : Math.min)(
      width / artwork.width, height / artwork.height);
    const imageWidth = settings.scale * (settings.mode === 'stretch' ? width : artwork.width * ratio);
    const imageHeight = settings.scale * (settings.mode === 'stretch' ? height : artwork.height * ratio);
    const rect = {
      x: (width - imageWidth) / 2 + settings.offset_x * width,
      y: (height - imageHeight) / 2 - settings.offset_y * height,
      width: imageWidth, height: imageHeight,
    };
    const page = pdf.addPage([width, height]);
    if (isPdf) page.drawPage(artwork, rect);
    else page.drawImage(artwork, rect);
    const normalized = Buffer.from(await pdf.save());
    if (normalized.length > 5 * 1024 * 1024) {
      throw backgroundError('The decoded background is too large. Reduce the image resolution and try again.');
    }
    return normalized;
  } catch (error) {
    if (error.status) throw error;
    throw backgroundError('The background could not be decoded. Choose a valid PNG, JPEG, or single-page PDF.');
  }
}

async function renderStoredDocuTrackerBackground(row, layout = row?.print_layout) {
  if (!row?.background_pdf) return null;
  const mime = row.print_layout?.background_source_mime;
  if (!mime) return row.background_pdf; // Historical, already positioned paper.
  return prepareDocuTrackerBackground(row.background_pdf, mime, layout,
    layout?.background_placement || row.print_layout?.background_placement || {});
}

module.exports = { normalizeBackgroundPlacement, prepareDocuTrackerBackground, renderStoredDocuTrackerBackground };
