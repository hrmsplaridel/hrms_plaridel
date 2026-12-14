const { PDFDocument, PDFHexString, PDFName, PDFOperator, StandardFonts } = require('pdf-lib');

const TITLE = 'SUPPLEMENTAL SIGN-OFF';
const LINE_WIDTH = 490;

function printable(text, font) {
  return Array.from(String(text ?? '').replace(/[\r\n\t]/g, ' '), (letter) => {
    if (letter === '₱') return letter;
    try {
      font.encodeText(letter);
      return letter;
    } catch (_) {
      return `U+${letter.codePointAt(0).toString(16).toUpperCase()}`;
    }
  }).join('');
}

function lineWidth(line, font) {
  return font.widthOfTextAtSize(line.replaceAll('₱', 'P'), 10);
}

function drawLine(page, font, line, y) {
  let x = 46;
  const runs = line.trimEnd().split('₱');
  const pesoWidth = lineWidth('P', font);
  for (const [index, run] of runs.entries()) {
    if (run) page.drawText(run, { font, size: 10, x, y });
    x += lineWidth(run, font);
    if (index === runs.length - 1) continue;
    // Helvetica has no peso glyph. Use its P outline and add the two
    // crossbars. The surrounding ActualText retains the Unicode character.
    page.drawText('P', { font, size: 10, x, y });
    for (const height of [3.5, 5]) {
      page.drawLine({ start: { x, y: y + height }, end: { x: x + pesoWidth, y: y + height }, thickness: 0.45 });
    }
    x += pesoWidth;
  }
}

function drawEntry(page, font, label, value, top) {
  const full = `${label} ${value ?? ''}`.trim();
  const visible = printable(full, font);
  let line = '';
  let y = top;
  const mark = page.doc.context.obj({ ActualText: PDFHexString.fromText(full) });
  page.pushOperators(PDFOperator.of('BDC', [PDFName.of('Span'), mark]));
  for (const letter of visible) {
    if (lineWidth(line + letter, font) > LINE_WIDTH) {
      const breakAt = line.lastIndexOf(' ');
      const rest = breakAt > 0 ? line.slice(breakAt + 1) : '';
      drawLine(page, font, breakAt > 0 ? line.slice(0, breakAt) : line, y);
      line = rest;
      y -= 14;
    }
    if (y < top - 70) throw Object.assign(new Error('Supplemental sign-off text exceeds the printable line limit.'), { status: 422 });
    if (!line && letter === ' ') continue;
    line += letter;
  }
  if (line) drawLine(page, font, line, y);
  page.pushOperators(PDFOperator.of('EMC'));
  return y - 22;
}

const ACTION_LABELS = {
  supplemental_sign: 'Standalone sign-off',
  supplemental_sign_and_approve: 'Sign and approve',
  supplemental_sign_and_forward: 'Sign and forward',
};

async function appendSupplementalPdf(original, entries, reference) {
  if (entries.length === 0) return original;
  const pdf = await PDFDocument.load(original, { updateMetadata: false });
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  for (const entry of entries) {
    if (!entry.signature_image_base64 || entry.integrity_status !== 'verified') {
      throw Object.assign(new Error('Supplemental signature integrity could not be verified.'), { status: 409 });
    }
    const page = pdf.addPage([595.28, 841.89]);
    page.drawText(TITLE, { font: bold, size: 19, x: 46, y: 770 });
    let y = 735;
    for (const [label, value] of [
      ['Tracking reference', reference],
      ['Official responsibility', entry.responsibility],
      ['Workflow step', entry.step_label],
      ['Actual signer', entry.signer_name],
      ['Position', entry.signer_position],
      ['Signed', new Date(entry.signed_at).toISOString()],
      ['Action', ACTION_LABELS[entry.action]],
      ['Acting capacity', entry.acting_capacity],
      ['OIC memorandum', entry.memo_reference],
    ]) {
      if (value) y = drawEntry(page, font, `${label}:`, value, y);
    }
    if (y < 190) throw Object.assign(new Error('Supplemental sign-off does not fit on the page.'), { status: 422 });
    const bytes = Buffer.from(entry.signature_image_base64, 'base64');
    const image = entry.mime_type === 'image/jpeg' ? await pdf.embedJpg(bytes) : await pdf.embedPng(bytes);
    const size = image.scaleToFit(260, 120);
    page.drawImage(image, { ...size, x: 46, y: y - size.height });
    page.drawText('The original signature remains preserved.', { font, size: 10, x: 46, y: 44 });
  }
  return Buffer.from(await pdf.save());
}

module.exports = { appendSupplementalPdf };
