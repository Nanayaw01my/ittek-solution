const PDFDocument = require('pdfkit');
const { modules } = require('./ean13');
const { DEFAULT_RETURNS_POLICY } = require('../config/receiptPolicy');
const https = require('https');
const http = require('http');

// Fetch a remote URL as a Buffer, following up to 5 redirects
// Sends browser-like headers so CDNs (e.g. Facebook) serve the image
const fetchBuf = (url, hops = 5) =>
  new Promise((resolve) => {
    if (!url || typeof url !== 'string') return resolve(null);
    const mod = url.startsWith('https') ? https : http;
    const reqOpts = {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36',
        'Accept': 'image/webp,image/apng,image/jpeg,image/png,image/*,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        'Referer': 'https://www.facebook.com/',
      },
    };
    const req = mod.get(url, reqOpts, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && hops > 0) {
        res.resume();
        return resolve(fetchBuf(res.headers.location, hops - 1));
      }
      // Accept image/* or application/octet-stream — magic bytes confirm real images
      const ct = res.headers['content-type'] || '';
      const couldBeImage = ct.startsWith('image/') || ct === 'application/octet-stream' || ct.includes('jpeg') || ct.includes('png');
      if (!couldBeImage) { res.resume(); return resolve(null); }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        if (buf.length < 4) return resolve(null);
        const isImg =
          (buf[0] === 0x89 && buf[1] === 0x50) ||
          (buf[0] === 0xFF && buf[1] === 0xD8) ||
          (buf[0] === 0x47 && buf[1] === 0x49) ||
          (buf[0] === 0x42 && buf[1] === 0x4D) ||
          buf.toString('ascii', 0, 4) === 'RIFF';
        resolve(isImg ? buf : null);
      });
      res.on('error', () => resolve(null));
    });
    req.on('error', () => resolve(null));
    req.setTimeout(10000, () => { req.destroy(); resolve(null); });
  });

const WATERMARK_ORANGE = '#e86b00';

/** Rotated company name, used when there is no logo image to fall back on. */
const drawTextWatermark = (doc) => {
  const pw = doc.page.width;
  const ph = doc.page.height;
  doc.opacity(0.10);
  doc.rotate(-40, { origin: [pw / 2, ph / 2] });
  doc.fontSize(52).font('Helvetica-Bold').fillColor(WATERMARK_ORANGE)
    .text('DAN & DOR\nSOLAR', 0, ph / 2 - 60, { width: pw, align: 'center', lineGap: 4 });
  doc.rotate(40, { origin: [pw / 2, ph / 2] });
};

/**
 * Draw the company logo faintly behind the content of the current page.
 *
 * Kept very light on purpose: this sits *under* body text, so anything much
 * stronger makes the text below it hard to read on a printed sheet.
 */
const drawWatermark = (doc, logoBuf, opts = {}) => {
  // doc.text moves the text cursor, and the watermark must not disturb where
  // the caller was about to write — save/restore only covers graphics state.
  const cx = doc.x;
  const cy = doc.y;
  doc.save();
  try {
    if (logoBuf) {
      const pw = doc.page.width;
      const ph = doc.page.height;
      const w = Math.min(opts.width || 330, pw * 0.62);
      doc.opacity(opts.opacity ?? 0.13);
      // Vertically a little above centre so the mark sits behind the body of
      // the page rather than the signature block at the foot.
      doc.image(logoBuf, (pw - w) / 2, ph * 0.34, { width: w });
    } else {
      drawTextWatermark(doc);
    }
  } catch {
    // Unsupported or corrupt image — the text mark still identifies the sheet.
    try { drawTextWatermark(doc); } catch {}
  }
  doc.restore();
  doc.fillColor('#000000').strokeColor('#000000').lineWidth(1);
  doc.x = cx;
  doc.y = cy;
};

/**
 * Watermark the current page and every page added afterwards.
 *
 * These generators add pages mid-flow (`doc.addPage()` when a section will not
 * fit), so a one-off call would only ever mark page 1. `pageAdded` fires before
 * any content is written to the new page, which is exactly what a watermark
 * needs — it has to be underneath.
 */
const attachWatermark = (doc, logoBuf, opts = {}) => {
  if (doc.page) drawWatermark(doc, logoBuf, opts);
  doc.on('pageAdded', () => drawWatermark(doc, logoBuf, opts));
};

/**
 * Generate a thermal receipt PDF for a sale.
 * @param {Object} saleData - Sale document with items populated
 * @returns {Promise<Buffer>}
 */
/**
 * A receipt, on a page only as long as the receipt.
 *
 * The page used to be a fixed 800pt — about 28cm — whatever was on it, so a
 * two-item sale fed most of a foot of blank roll after the last line. Paper
 * is a consumable the shop buys, and this prints on every sale.
 *
 * There is no way to resize a PDFKit page after the fact, so the receipt is
 * drawn twice: once into a throwaway document to find out where it ends, then
 * again onto a page cut to that height. Drawing is deterministic and a receipt
 * is a few dozen operations, so the second pass costs nothing worth measuring.
 */
const RECEIPT_W = 226;
const RECEIPT_MARGINS = { top: 10, bottom: 10, left: 10, right: 10 };

const generateReceipt = async (saleData, options = {}) => {
  const logoBuf = await fetchBuf(options.logoUrl || null);

  const measure = () => {
    // Tall enough that nothing spills onto a second page, where doc.y would
    // restart from the top and report a height far too small.
    const probe = new PDFDocument({ size: [RECEIPT_W, 4000], margins: RECEIPT_MARGINS });
    probe.on('error', () => {});
    let end = 800;
    try {
      drawReceipt(probe, saleData, options, logoBuf);
      end = probe.y + RECEIPT_MARGINS.bottom;
    } catch {
      // Measuring must never be what stops a receipt printing; fall back to
      // the old fixed height and let the real pass report any real problem.
    }
    // Consume the probe so it does not sit in memory holding its buffers.
    probe.end();
    probe.read?.();
    return Math.max(200, Math.min(4000, Math.ceil(end)));
  };

  const height = measure();

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: [RECEIPT_W, height],
        margins: RECEIPT_MARGINS,
      });

      const chunks = [];
      doc.on('data', (chunk) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      drawReceipt(doc, saleData, options, logoBuf);
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
};

/** Everything that goes on a receipt, onto whichever document it is given. */
const drawReceipt = (doc, saleData, options, logoBuf) => {
  const {
    invoice_no, customer_name, customer_phone, items,
    subtotal, discount, discount_type, cart_total, total_amount,
    debt_amount, payment_method, payment_status, sale_date, user_id,
    payments, points_earned, points_redeemed, loyalty_discount,
  } = saleData;

  const servedBy = options.servedBy || options.cashierName || user_id?.username || 'Staff';
  const companyName = options.companyName || 'DAN & DOR SOLAR COMPANY LIMITED';
  const companyAddress = options.companyAddress || 'Bogoso, Western Region';
  const companyPhone = options.companyPhone || '+233 595413632';
  const grandTotal = cart_total || total_amount || 0;
  const discountAmount = Math.max(0, (subtotal || 0) - grandTotal);

  const W = 206; // page width minus margins (226 - 10 - 10)

  // Header
  if (logoBuf) {
    try {
      doc.image(logoBuf, (226 - 80) / 2, doc.y, { width: 80 });
      doc.moveDown(0.4);
    } catch {}
  }
  doc.fontSize(9).font('Helvetica-Bold').text(companyName, 10, doc.y, { width: W, align: 'center' });
  if (companyAddress) doc.fontSize(7).font('Helvetica').text(companyAddress, 10, doc.y, { width: W, align: 'center' });
  if (companyPhone) doc.fontSize(7).text(`Tel: ${companyPhone}`, 10, doc.y, { width: W, align: 'center' });
  doc.moveDown(0.3);
  doc.fontSize(7).text('--------------------------------', { align: 'center' });
  doc.fontSize(8).font('Helvetica-Bold').text('SALES RECEIPT', { align: 'center' });
  doc.fontSize(7).font('Helvetica').text('--------------------------------', { align: 'center' });

  // Invoice info
  doc.fontSize(7);
  doc.text(`Invoice: ${invoice_no}`);
  doc.text(`Date: ${new Date(sale_date || Date.now()).toLocaleString('en-GH')}`);
  doc.text(`Served by: ${servedBy}`);
  if (customer_name) doc.text(`Customer: ${customer_name}`);
  if (customer_phone) doc.text(`Phone: ${customer_phone}`);

  doc.fontSize(7).text('--------------------------------', { align: 'center' });

  // Items header
  doc.fontSize(7).font('Helvetica-Bold');
  doc.text('Item                  Qty   Price    Total');
  doc.font('Helvetica');
  doc.fontSize(7).text('--------------------------------', { align: 'center' });

  (items || []).forEach((item) => {
    const name = (item.product_name || '').substring(0, 18).padEnd(18);
    const qty = String(item.quantity).padStart(4);
    const price = `GHC${Number(item.unit_price).toFixed(2)}`.padStart(8);
    const total = `GHC${Number(item.total).toFixed(2)}`.padStart(8);
    doc.text(`${name} ${qty} ${price} ${total}`);
  });

  doc.fontSize(7).text('--------------------------------', { align: 'center' });

  // Totals
  doc.fontSize(7);
  doc.text(`Subtotal:              GHC${Number(subtotal || 0).toFixed(2)}`);
  if (discountAmount > 0) {
    const discStr = discount_type === 'percentage' ? `${discount}%` : `GHC${discountAmount.toFixed(2)}`;
    doc.text(`Discount (${discStr}):  -GHC${discountAmount.toFixed(2)}`);
  }
  doc.fontSize(8).font('Helvetica-Bold');
  doc.text(`TOTAL:                 GHC${Number(grandTotal).toFixed(2)}`);
  doc.fontSize(7).font('Helvetica');
  if (debt_amount > 0) {
    doc.text(`Paid:                  GHC${Number(total_amount || 0).toFixed(2)}`);
    doc.font('Helvetica-Bold').text(`BALANCE DUE:           GHC${Number(debt_amount).toFixed(2)}`).font('Helvetica');
  }
  if (loyalty_discount > 0) {
    doc.text(`Points discount:      -GHC${Number(loyalty_discount).toFixed(2)}`);
  }
  doc.text(`Payment: ${(payment_method || '').replace(/_/g, ' ').toUpperCase()}`);
  // Split tenders, itemised so the customer can see how it was settled
  if (Array.isArray(payments) && payments.length > 1) {
    payments.forEach((p) => {
      const label = `  ${(p.method || '').replace(/_/g, ' ')}`.padEnd(22);
      doc.text(`${label}GHC${Number(p.amount).toFixed(2)}`);
    });
  }
  doc.text(`Status: ${(payment_status || '').toUpperCase()}`);

  if (points_earned > 0 || points_redeemed > 0) {
    doc.fontSize(7).text('--------------------------------', { align: 'center' });
    if (points_redeemed > 0) doc.text(`Points redeemed: ${points_redeemed}`);
    if (points_earned > 0) doc.text(`Points earned: ${points_earned}`);
  }

  doc.fontSize(7).text('--------------------------------', { align: 'center' });

  // QR code — scans through to the public receipt page
  if (options.qrBuffer) {
    try {
      const qrSize = 90;
      doc.moveDown(0.3);
      doc.image(options.qrBuffer, (226 - qrSize) / 2, doc.y, { width: qrSize });
      doc.y += qrSize + 4;
      doc.fontSize(6).text('Scan to view this receipt online', 10, doc.y, { width: W, align: 'center' });
      doc.fontSize(7).text('--------------------------------', { align: 'center' });
    } catch {}
  }

  // The receipt's own barcode. Scanning it at the refund screen pulls
  // this sale straight up, so a return does not depend on anybody reading
  // INV-20260930-0001 off a faded thermal slip and typing it back.
  const receiptBits = modulesFor(saleData.receipt_barcode);
  if (receiptBits) {
    try {
      // 1.6pt a module is about 4.5 dots on a 203dpi thermal head —
      // comfortably above the 2-3 a scanner needs, and still only 152pt
      // of the 206pt the roll gives us.
      const unit = 1.6;
      const barH = 34;
      const barW = ean13Width(receiptBits, unit);
      doc.moveDown(0.3);
      drawEan13(doc, receiptBits, (226 - barW) / 2, doc.y, { unit, height: barH });
      // Clear of the guard bars, which run 5pt past the rest. The digits
      // sat on top of them before, and ink over a guard bar is exactly
      // what stops a scanner finding the edge of the symbol.
      doc.y += barH + 5 + 4;
      doc.fontSize(7).font('Courier')
        .text(saleData.receipt_barcode, 10, doc.y, { width: W, align: 'center' });
      doc.font('Helvetica').fontSize(6)
        .text('Scan this to refund or look up the sale', 10, doc.y + 2, { width: W, align: 'center' });
      doc.fontSize(7).text('--------------------------------', { align: 'center' });
    } catch { /* a receipt without its barcode still prints */ }
  }

  doc.fontSize(7).text('Thank you for your business!', { align: 'center' });
  doc.text('Powered by ITTEK Solution', { align: 'center' });
};
/**
 * Generate a credit agreement PDF (A4).
 * @param {Object} agreementData - CreditAgreement document
 * @param {Object} options - { logoUrl }
 * @returns {Promise<Buffer>}
 */
const generateCreditAgreement = async (agreementData, options = {}) => {
  const [customerPhotoBuf, guarantorPhotoBuf, logoBuf] = await Promise.all([
    fetchBuf(agreementData.customer_passport_url),
    fetchBuf(agreementData.guarantor_passport_url),
    fetchBuf(options.logoUrl || null),
  ]);

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margins: { top: 40, bottom: 40, left: 50, right: 50 }, autoFirstPage: true });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const ML = 50;
      const W = 495;
      const ORANGE = '#e86b00';
      const LGRAY = '#777777';

      // These were read from an outer scope that does not exist here, so every
      // credit agreement threw a ReferenceError before a byte was written.
      const company = options.company || {};
      const companyAddress = company.address || 'Bogoso, Western Region';
      const companyPhone = company.phone || '+233 595413632';

      const {
        customer_name = '', customer_phone = '', customer_address = '',
        document_type = '', id_number = '',
        product_type = '', serial_number = '',
        total_amount = 0, down_payment = 0, payment_plan = 'weekly',
        guarantor_name = '', guarantor_phone = '', guarantor_address = '', guarantor_ghana_card = '',
        start_date,
      } = agreementData;

      const balance = Math.max(0, total_amount - down_payment);
      const installment = balance > 0 ? balance / 3 : 0;
      const planDays = { daily: 1, weekly: 7, monthly: 30 };
      const planLabel = { daily: 'Day', weekly: 'Week', monthly: 'Month' };
      const days = planDays[payment_plan] || 7;
      const start = new Date(start_date || new Date());
      const dueDates = [1, 2, 3].map((n) => {
        const d = new Date(start);
        d.setDate(d.getDate() + n * days);
        return d.toLocaleDateString('en-GH');
      });

      // ── Helpers ──────────────────────────────────────────────────────────────

      const resetColors = () => {
        doc.fillColor('#000000').strokeColor('#000000').lineWidth(1);
      };

      const sectionTitle = (text, y) => {
        doc.fontSize(8.5).font('Helvetica-Bold').fillColor(ORANGE).text(text, ML, y, { width: W });
        const lineY = y + 11;
        doc.moveTo(ML, lineY).lineTo(ML + W, lineY).lineWidth(0.8).strokeColor(ORANGE).stroke();
        resetColors();
        return lineY + 4;
      };

      const drawField = (label, value, x, y, width) => {
        doc.fontSize(6).font('Helvetica-Bold').fillColor(LGRAY).text(label, x, y, { width, lineBreak: false });
        doc.fontSize(8).font('Helvetica').fillColor('#111111').text(String(value || '—'), x, y + 8, { width, lineBreak: false });
        doc.moveTo(x, y + 18).lineTo(x + width, y + 18).lineWidth(0.3).strokeColor('#cccccc').stroke();
        resetColors();
      };

      const drawPhotoBox = (x, y, buf, topLabel) => {
        const PW = 62; const PH = 72;
        doc.rect(x, y, PW, PH).lineWidth(0.8).strokeColor('#aaaaaa').stroke();
        if (buf) {
          try { doc.image(buf, x + 2, y + 2, { width: PW - 4, height: PH - 4, cover: [PW - 4, PH - 4] }); } catch {}
        } else {
          doc.moveTo(x + 2, y + 2).lineTo(x + PW - 2, y + PH - 2).lineWidth(0.4).strokeColor('#dddddd').stroke();
          doc.moveTo(x + PW - 2, y + 2).lineTo(x + 2, y + PH - 2).lineWidth(0.4).strokeColor('#dddddd').stroke();
          doc.fontSize(6.5).fillColor('#aaaaaa').text('PASSPORT\nPHOTO', x, y + PH / 2 - 8, { width: PW, align: 'center' });
        }
        doc.fontSize(6).fillColor(LGRAY).text(topLabel, x, y + PH + 3, { width: PW, align: 'center' });
        resetColors();
      };

      // Watermark on this page and on any continuation page.
      attachWatermark(doc, logoBuf);

      // ── Header: passport photos + company info ─────────────────────────────
      const H_Y = 42;
      const PHOTO_W = 62;
      const PHOTO_H = 72;

      drawPhotoBox(ML, H_Y, customerPhotoBuf, 'CUSTOMER');
      drawPhotoBox(ML + W - PHOTO_W, H_Y, guarantorPhotoBuf, 'GUARANTOR');

      const cX = ML + PHOTO_W + 5;
      const cW = W - PHOTO_W * 2 - 10;
      doc.fontSize(12).font('Helvetica-Bold').fillColor('#111111')
        .text('DAN & DOR SOLAR COMPANY LIMITED', cX, H_Y + 8, { width: cW, align: 'center' });
      doc.fontSize(8).font('Helvetica').fillColor(LGRAY)
        .text(`${companyAddress}  |  Tel: ${companyPhone}`, cX, H_Y + 28, { width: cW, align: 'center' });
      doc.fontSize(9.5).font('Helvetica-Bold').fillColor(ORANGE)
        .text('CREDIT SALE AGREEMENT', cX, H_Y + 46, { width: cW, align: 'center' });
      resetColors();

      let y = H_Y + PHOTO_H + 14;

      // ── Separator ─────────────────────────────────────────────────────────────
      doc.moveTo(ML, y).lineTo(ML + W, y).lineWidth(1.2).strokeColor(ORANGE).stroke();
      resetColors();
      y += 10;

      // ── Customer Details ──────────────────────────────────────────────────────
      y = sectionTitle('CUSTOMER DETAILS', y);
      const c3 = (W - 10) / 3;
      drawField('Customer Name', customer_name, ML, y, c3 - 4);
      drawField('Document Type', document_type, ML + c3, y, c3 - 4);
      drawField('ID Number', id_number, ML + c3 * 2, y, c3 - 4);
      y += 26;
      drawField('Date', start ? start.toLocaleDateString('en-GH') : '—', ML, y, c3 - 4);
      drawField('Location', customer_address, ML + c3, y, c3 - 4);
      drawField('Phone / Tel', customer_phone, ML + c3 * 2, y, c3 - 4);
      y += 24;

      // ── Product & Payment Terms ────────────────────────────────────────────────
      y = sectionTitle('PRODUCT AND PAYMENT TERMS', y);
      drawField('Product Type', product_type, ML, y, c3 - 4);
      drawField('Serial Number', serial_number || '—', ML + c3, y, c3 - 4);
      drawField('Down Payment (GHC)', 'GHC ' + Number(down_payment).toFixed(2), ML + c3 * 2, y, c3 - 4);
      y += 26;

      const c2 = (W - 6) / 2;
      drawField('Payment Plan', (planLabel[payment_plan] || 'Week') + 'ly', ML, y, c2 - 3);
      drawField('Loan Total Amount (GHC)', 'GHC ' + Number(total_amount).toFixed(2), ML + c2 + 6, y, c2 - 3);
      y += 26;

      // Balance display
      doc.fontSize(6.5).font('Helvetica-Bold').fillColor(LGRAY).text('Balance (Loan Total - Down Payment)', ML, y);
      doc.fontSize(11).font('Helvetica-Bold').fillColor(ORANGE)
        .text('GHC ' + balance.toFixed(2), ML, y + 8);
      resetColors();
      y += 26;

      // Payment schedule table
      doc.fontSize(8).font('Helvetica-Bold').fillColor('#111').text('Payment Schedule (3 equal instalments):', ML, y);
      y += 12;

      const TH = 15;
      const tCols = [W * 0.22, W * 0.44, W * 0.34];
      const tX = ML;

      // Table header
      doc.fillColor(ORANGE).rect(tX, y, W, TH).fill();
      ['Period', 'Due Date', 'Amount (GHC)'].forEach((h, i) => {
        const cx = tX + tCols.slice(0, i).reduce((a, b) => a + b, 0);
        doc.fontSize(7.5).font('Helvetica-Bold').fillColor('#fff')
          .text(h, cx + 4, y + 4, { width: tCols[i] - 6, align: 'center', lineBreak: false });
      });
      y += TH;

      [1, 2, 3].forEach((n, ri) => {
        doc.fillColor(ri % 2 === 0 ? '#fff9f5' : '#ffffff').rect(tX, y, W, TH).fill();
        doc.strokeColor('#e5e7eb').lineWidth(0.4).rect(tX, y, W, TH).stroke();
        resetColors();
        const row = [
          (planLabel[payment_plan] || 'Week') + ' ' + n,
          dueDates[n - 1],
          'GHC ' + installment.toFixed(2),
        ];
        row.forEach((cell, ci) => {
          const cx = tX + tCols.slice(0, ci).reduce((a, b) => a + b, 0);
          doc.fontSize(7.5).font('Helvetica').fillColor('#111')
            .text(cell, cx + 4, y + 4, { width: tCols[ci] - 6, align: 'center', lineBreak: false });
        });
        y += TH;
      });

      // Total row
      doc.fillColor('#fff3e0').rect(tX, y, W, TH).fill();
      doc.strokeColor(ORANGE).lineWidth(0.8).rect(tX, y, W, TH).stroke();
      doc.fontSize(7.5).font('Helvetica-Bold').fillColor(ORANGE)
        .text('TOTAL BALANCE', tX + 3, y + 4, { width: tCols[0] + tCols[1] - 6, align: 'right', lineBreak: false });
      doc.text('GHC ' + balance.toFixed(2), tX + tCols[0] + tCols[1] + 3, y + 4, { width: tCols[2] - 6, align: 'center', lineBreak: false });
      resetColors();
      y += TH + 8;

      // ── Guarantor Details ─────────────────────────────────────────────────────
      y = sectionTitle('GUARANTOR DETAILS', y);
      const c4 = (W - 12) / 4;
      drawField('Guarantor Name', guarantor_name, ML, y, c4 - 3);
      drawField('Ghana Card No.', guarantor_ghana_card || '—', ML + c4 + 4, y, c4 - 3);
      drawField('Location', guarantor_address, ML + (c4 + 4) * 2, y, c4 - 3);
      drawField('Phone Number', guarantor_phone, ML + (c4 + 4) * 3, y, c4 - 3);
      y += 24;

      // ── Agreement Text ────────────────────────────────────────────────────────
      y = sectionTitle('CUSTOMER AGREEMENT', y);
      const custText =
        'I, ' + customer_name + ', enter into this agreement with DAN & DOR SOLAR COMPANY LIMITED ("the Company") of my own free will. ' +
        'I confirm that the information I have given is true, and I understand that this is a legally binding contract.\n' +
        'I agree to pay each instalment in full and on the due date shown in the schedule above. Ownership of the goods remains ' +
        'with the Company until the total amount has been paid in full. Until then I may not sell, pledge, hire out, or part with ' +
        'the goods, and I must keep them in good condition.\n' +
        'If I fail to pay on the due date, I agree that the Company may repossess the goods and recover any outstanding balance, ' +
        'and that one third (1/3) of my down payment will be refunded to me.';
      doc.fontSize(7).font('Helvetica').fillColor('#222222').text(custText, ML, y, { width: W, lineGap: 0.5 });
      y = doc.y + 6;

      // ── Default and Enforcement ────────────────────────────────────────────
      // One sheet whenever the content allows, spilling to a second only when it
      // genuinely does not fit. The tail is measured with heightOfString rather
      // than estimated — a guessed allowance forced a page break that was not
      // needed once the layout was tightened.
      //
      // Enforcement, the guarantor undertaking and the signatures move together:
      // a signature block stranded alone on sheet two would let someone sign
      // without the terms in front of them.
      const enforceText =
        '1. If any instalment remains unpaid for fourteen (14) days after its due date, the whole outstanding balance becomes ' +
        'due immediately, and the Company may repossess the goods without further notice.\n' +
        '2. Should the customer refuse or neglect to pay, the Company shall be entitled to recover the outstanding balance ' +
        'through lawful debt-recovery proceedings before a court of competent jurisdiction in the Republic of Ghana. ' +
        'All reasonable costs of recovery, including legal fees, shall be borne by the customer.\n' +
        '3. The goods remain the property of the Company until paid for in full. Selling, pledging, hiding or otherwise ' +
        'disposing of them, or giving false information in order to obtain them, may constitute a criminal offence and may be ' +
        'reported to the Ghana Police Service for investigation and prosecution.\n' +
        '4. Where the customer defaults, the guarantor named below becomes liable for the full outstanding balance.';

      const guarText =
        'I, ' + guarantor_name + ', stand as guarantor for ' + customer_name + '. I confirm that I know the customer personally ' +
        'and I have read and understood this agreement. If the customer fails to pay any amount when it falls due, I undertake to ' +
        'pay that amount to the Company on demand, and I accept that the Company may pursue the same remedies against me as ' +
        'against the customer.';

      const A4_BOTTOM = 802 - 40;
      const SECTION_H = 15;   // heading + rule + gap
      const SIG_BLOCK_H = 86; // signature boxes, labels and date line

      doc.fontSize(7).font('Helvetica');
      const tailHeight =
        SECTION_H + doc.heightOfString(enforceText, { width: W, lineGap: 0.5 }) + 6 +
        SECTION_H + doc.heightOfString(guarText, { width: W, lineGap: 0.5 }) + 8 +
        SECTION_H + SIG_BLOCK_H;

      if (y + tailHeight > A4_BOTTOM) {
        doc.addPage();
        y = 50;
      }

      y = sectionTitle('DEFAULT AND ENFORCEMENT', y);
      doc.fontSize(7).font('Helvetica').fillColor('#222222').text(enforceText, ML, y, { width: W, lineGap: 0.5 });
      y = doc.y + 6;

      // ── Guarantor Section ─────────────────────────────────────────────────────
      y = sectionTitle('GUARANTOR SECTION', y);
      doc.fontSize(7).font('Helvetica').fillColor('#222222').text(guarText, ML, y, { width: W, lineGap: 0.5 });
      y = doc.y + 8;

      // ── Signatories ───────────────────────────────────────────────────────────
      // Backstop only: the tail measurement above normally keeps these with the
      // clauses. Never drag the block upwards to save a page — that printed the
      // signature boxes on top of the guarantor text.
      if (y + SIG_BLOCK_H > A4_BOTTOM) {
        doc.addPage();
        y = 50;
      }

      y = sectionTitle('SIGNATORIES', y);

      const sigLabels = ['CEO', 'MANAGER', 'CUSTOMER', 'GUARANTOR'];
      const sigSubNames = ['', '', customer_name, guarantor_name];
      const sigW = (W - 12) / 4;

      sigLabels.forEach((label, i) => {
        const sx = ML + i * (sigW + 4);
        doc.rect(sx, y, sigW, 36).lineWidth(0.5).strokeColor('#cccccc').stroke();
        doc.fontSize(6).fillColor('#bbbbbb').text('Signature', sx + 2, y + 4, { width: sigW - 4, align: 'center', lineBreak: false });
        doc.moveTo(sx + 6, y + 29).lineTo(sx + sigW - 6, y + 29).lineWidth(0.5).strokeColor('#999999').stroke();
        resetColors();
        doc.fontSize(7.5).font('Helvetica-Bold').fillColor('#111').text(label, sx, y + 39, { width: sigW, align: 'center', lineBreak: false });
        if (sigSubNames[i]) {
          doc.fontSize(6).font('Helvetica').fillColor(LGRAY).text(sigSubNames[i], sx, y + 48, { width: sigW, align: 'center', lineBreak: false });
        }
        resetColors();
      });

      y += 60;
      doc.fontSize(7).font('Helvetica').fillColor(LGRAY)
        .text('Date: ___________________________', ML + W / 2 - 60, y);
      resetColors();

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
};


/**
 * Generate a Pay & Pick Later (layaway) agreement — A4.
 *
 * Deliberately NOT a copy of the credit sale agreement. There the customer
 * takes the goods away and owes money, so the clauses are about repossession.
 * Here the shop keeps the goods until they are paid for, so the risks are the
 * reverse: the customer needs certainty that their money is held against
 * specific reserved items and that the price won't move, and the shop needs a
 * clear rule for abandoned plans and uncollected goods.
 *
 * @param {Object} layaway - Layaway document (plain object)
 * @param {Object} options - { logoUrl, company, terms }
 * @returns {Promise<Buffer>}
 */
const generateLayawayAgreement = async (layaway, options = {}) => {
  const logoBuf = await fetchBuf(options.logoUrl || null);

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margins: { top: 40, bottom: 40, left: 50, right: 50 } });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const ML = 50;
      const W = 495;
      const ORANGE = '#e86b00';
      const LGRAY = '#777777';
      const A4_BOTTOM = 802 - 40;

      attachWatermark(doc, logoBuf);

      const company = options.company || {};
      const companyName = company.name || 'DAN & DOR SOLAR COMPANY LIMITED';
      const companyAddress = company.address || 'Bogoso, Western Region';
      const companyPhone = company.phone || '+233 595413632';

      const terms = options.terms || {};
      const cancelFee = Number(terms.cancellation_fee_percent ?? 10);
      const collectionDays = Number(terms.collection_days ?? 30);
      const defaultDays = Number(terms.default_after_days ?? 30);

      const {
        reference, customer_name = '', customer_phone = '', customer_address = '',
        customer_id_type = '', customer_id_number = '', items = [],
        total_amount = 0, down_payment = 0, balance = 0,
        installments = 0, frequency = 'weekly', schedule = [], createdAt,
      } = layaway;

      const reset = () => doc.fillColor('#000000').strokeColor('#000000').lineWidth(1);

      const sectionTitle = (text, yy) => {
        doc.fontSize(9).font('Helvetica-Bold').fillColor(ORANGE).text(text, ML, yy, { width: W });
        const lineY = yy + 13;
        doc.moveTo(ML, lineY).lineTo(ML + W, lineY).lineWidth(0.8).strokeColor(ORANGE).stroke();
        reset();
        return lineY + 6;
      };

      const drawField = (lbl, value, x, yy, width) => {
        doc.fontSize(6.5).font('Helvetica-Bold').fillColor(LGRAY).text(lbl, x, yy, { width, lineBreak: false });
        doc.fontSize(8.5).font('Helvetica').fillColor('#111111').text(String(value || '—'), x, yy + 9, { width, lineBreak: false });
        doc.moveTo(x, yy + 21).lineTo(x + width, yy + 21).lineWidth(0.3).strokeColor('#cccccc').stroke();
        reset();
      };

      // ── Header ──────────────────────────────────────────────────────────────
      let y = 42;
      if (logoBuf) {
        try { doc.image(logoBuf, ML, y, { width: 52 }); } catch {}
      }
      doc.fontSize(13).font('Helvetica-Bold').fillColor('#111111')
        .text(companyName, ML + 60, y + 4, { width: W - 60 });
      doc.fontSize(8).font('Helvetica').fillColor(LGRAY)
        .text(companyAddress + '  |  Tel: ' + companyPhone, ML + 60, y + 22, { width: W - 60 });
      doc.fontSize(11).font('Helvetica-Bold').fillColor(ORANGE)
        .text('PAY & PICK LATER AGREEMENT', ML + 60, y + 36, { width: W - 60 });
      reset();

      y += 62;
      doc.moveTo(ML, y).lineTo(ML + W, y).lineWidth(1.2).strokeColor(ORANGE).stroke();
      reset();
      y += 10;

      doc.fontSize(8).font('Helvetica-Bold').fillColor('#111')
        .text('Agreement No: ' + (reference || '—'), ML, y, { width: W / 2, lineBreak: false });
      doc.font('Helvetica').fillColor(LGRAY)
        .text('Date: ' + new Date(createdAt || Date.now()).toLocaleDateString('en-GH'),
          ML + W / 2, y, { width: W / 2, align: 'right', lineBreak: false });
      reset();
      y += 18;

      // ── Customer ────────────────────────────────────────────────────────────
      y = sectionTitle('CUSTOMER DETAILS', y);
      const c3 = (W - 10) / 3;
      drawField('Full Name', customer_name, ML, y, c3 - 4);
      drawField('Phone Number', customer_phone, ML + c3, y, c3 - 4);
      drawField('Address / Location', customer_address, ML + c3 * 2, y, c3 - 4);
      y += 30;
      const c2 = (W - 6) / 2;
      drawField('ID Type', customer_id_type, ML, y, c2 - 3);
      drawField('ID Number', customer_id_number, ML + c2 + 6, y, c2 - 3);
      y += 30;

      // ── Goods reserved ──────────────────────────────────────────────────────
      y = sectionTitle('GOODS RESERVED', y);
      const TH = 17;
      const cols = [W * 0.50, W * 0.12, W * 0.19, W * 0.19];
      doc.fillColor(ORANGE).rect(ML, y, W, TH).fill();
      ['Item', 'Qty', 'Unit Price', 'Total'].forEach((h, i) => {
        const cx = ML + cols.slice(0, i).reduce((a, b) => a + b, 0);
        doc.fontSize(7.5).font('Helvetica-Bold').fillColor('#fff')
          .text(h, cx + 4, y + 5, { width: cols[i] - 8, align: i === 0 ? 'left' : 'center', lineBreak: false });
      });
      y += TH;

      items.forEach((it, ri) => {
        doc.fillColor(ri % 2 === 0 ? '#fff9f5' : '#ffffff').rect(ML, y, W, TH).fill();
        doc.strokeColor('#e5e7eb').lineWidth(0.4).rect(ML, y, W, TH).stroke();
        reset();
        const name = it.product_name + (it.variant_name ? ' — ' + it.variant_name : '');
        const row = [name, String(it.quantity), 'GHC ' + Number(it.unit_price).toFixed(2), 'GHC ' + Number(it.total).toFixed(2)];
        row.forEach((cell, ci) => {
          const cx = ML + cols.slice(0, ci).reduce((a, b) => a + b, 0);
          doc.fontSize(7.5).font('Helvetica').fillColor('#111')
            .text(cell, cx + 4, y + 5, { width: cols[ci] - 8, align: ci === 0 ? 'left' : 'center', lineBreak: false });
        });
        y += TH;
      });

      doc.fillColor('#fff3e0').rect(ML, y, W, TH).fill();
      doc.strokeColor(ORANGE).lineWidth(0.8).rect(ML, y, W, TH).stroke();
      doc.fontSize(8).font('Helvetica-Bold').fillColor(ORANGE)
        .text('AGREED PRICE', ML + 4, y + 5, { width: W * 0.62, align: 'right', lineBreak: false });
      doc.text('GHC ' + Number(total_amount).toFixed(2), ML + W * 0.62 + 4, y + 5, { width: W * 0.38 - 8, align: 'center', lineBreak: false });
      reset();
      y += TH + 10;

      // ── Payment plan ────────────────────────────────────────────────────────
      y = sectionTitle('PAYMENT PLAN', y);
      const c4 = (W - 12) / 4;
      drawField('Paid Today', 'GHC ' + Number(down_payment).toFixed(2), ML, y, c4 - 3);
      drawField('Balance', 'GHC ' + Number(balance).toFixed(2), ML + c4 + 4, y, c4 - 3);
      drawField('Instalments', String(installments), ML + (c4 + 4) * 2, y, c4 - 3);
      drawField('Frequency', frequency.charAt(0).toUpperCase() + frequency.slice(1), ML + (c4 + 4) * 3, y, c4 - 3);
      y += 30;

      if (schedule.length) {
        const SH = 15;
        const sCols = [W * 0.15, W * 0.5, W * 0.35];
        doc.fillColor('#f3f4f6').rect(ML, y, W, SH).fill();
        ['No.', 'Due Date', 'Amount (GHC)'].forEach((h, i) => {
          const cx = ML + sCols.slice(0, i).reduce((a, b) => a + b, 0);
          doc.fontSize(7).font('Helvetica-Bold').fillColor('#374151')
            .text(h, cx + 4, y + 4, { width: sCols[i] - 8, align: 'center', lineBreak: false });
        });
        reset();
        y += SH;

        // Cap the printed rows so a long plan can't run away with the page.
        schedule.slice(0, 12).forEach((entry, i) => {
          doc.strokeColor('#e5e7eb').lineWidth(0.3).rect(ML, y, W, SH).stroke();
          reset();
          const row = [
            String(i + 1),
            new Date(entry.due_date).toLocaleDateString('en-GH'),
            'GHC ' + Number(entry.amount).toFixed(2),
          ];
          row.forEach((cell, ci) => {
            const cx = ML + sCols.slice(0, ci).reduce((a, b) => a + b, 0);
            doc.fontSize(7.5).font('Helvetica').fillColor('#111')
              .text(cell, cx + 4, y + 4, { width: sCols[ci] - 8, align: 'center', lineBreak: false });
          });
          y += SH;
        });
        if (schedule.length > 12) {
          doc.fontSize(7).font('Helvetica-Oblique').fillColor(LGRAY)
            .text('… and ' + (schedule.length - 12) + ' further instalments as scheduled.', ML, y + 2, { width: W });
          reset();
          y += 14;
        }
        y += 8;
      }

      // ── Terms ───────────────────────────────────────────────────────────────
      const TAIL_H = 300;
      if (y + TAIL_H > A4_BOTTOM) { doc.addPage(); y = 50; }

      y = sectionTitle('TERMS OF THIS AGREEMENT', y);
      const termsText =
        '1. The goods listed above are reserved for the customer and remain in the custody and ownership of the ' +
        'Company until the agreed price has been paid in full. They will not be sold to any other person while ' +
        'this agreement is in force.\n' +
        '2. If the price of the goods increases before this agreement is paid off, the increase will be added to ' +
        'the balance the customer still has to pay. The customer will be told of the new balance when this ' +
        'happens.\n' +
        '3. The customer undertakes to pay each instalment on or before the due date shown above. Payments may be ' +
        'made in person at the shop, and a receipt will be issued for every payment.\n' +
        '4. The goods will be released to the customer only when the balance reaches zero. Proof of identity may ' +
        'be required at collection.\n' +
        '5. The customer should collect the goods within ' + collectionDays + ' days of the final payment.\n' +
        '6. If no payment is made for ' + defaultDays + ' days, the Company may cancel this agreement and return the ' +
        'goods to stock. In that event the amounts already paid will be refunded to the customer, less an ' +
        'administrative charge of ' + cancelFee + '% of the agreed price.\n' +
        '7. The customer may cancel at any time on the same terms as clause 6.\n' +
        '8. This agreement is governed by the laws of the Republic of Ghana. Any dispute that cannot be settled ' +
        'between the parties may be referred to a court of competent jurisdiction.';
      doc.fontSize(7.5).font('Helvetica').fillColor('#222222').text(termsText, ML, y, { width: W, lineGap: 1 });
      y = doc.y + 12;

      // ── Signatures ──────────────────────────────────────────────────────────
      const SIG_H = 96;
      if (y + SIG_H > A4_BOTTOM) { doc.addPage(); y = 50; }

      y = sectionTitle('SIGNATURES', y);
      const sig = [['CUSTOMER', customer_name], ['FOR THE COMPANY', '']];
      const sigW = (W - 20) / 2;
      sig.forEach(([lbl, sub], i) => {
        const sx = ML + i * (sigW + 20);
        doc.rect(sx, y, sigW, 44).lineWidth(0.5).strokeColor('#cccccc').stroke();
        doc.fontSize(6).fillColor('#bbbbbb').text('Signature', sx + 3, y + 4, { width: sigW - 6, lineBreak: false });
        doc.moveTo(sx + 8, y + 36).lineTo(sx + sigW - 8, y + 36).lineWidth(0.5).strokeColor('#999999').stroke();
        reset();
        doc.fontSize(8).font('Helvetica-Bold').fillColor('#111')
          .text(lbl, sx, y + 48, { width: sigW, align: 'center', lineBreak: false });
        if (sub) {
          doc.fontSize(6.5).font('Helvetica').fillColor(LGRAY)
            .text(sub, sx, y + 59, { width: sigW, align: 'center', lineBreak: false });
        }
        reset();
      });
      y += 74;
      doc.fontSize(7.5).font('Helvetica').fillColor(LGRAY)
        .text('Date: ______________________', ML, y, { width: sigW, align: 'center' });
      doc.text('Date: ______________________', ML + sigW + 20, y, { width: sigW, align: 'center' });
      reset();

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
};


/**
 * Generate a product price list — A4, two columns.
 *
 * Customer-facing: selling prices only. Cost price, profit margin and supplier
 * are never included, so this can be handed across the counter or pinned up in
 * the shop without leaking anything.
 *
 * @param {Array} groups - [{ category, products: [{ name, price, in_stock }] }]
 * @param {Object} options - { logoUrl, company, showStock }
 */
const generatePriceList = async (groups, options = {}) => {
  const logoBuf = await fetchBuf(options.logoUrl || null);

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margins: { top: 40, bottom: 45, left: 45, right: 45 } });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const ML = 45;
      const W = 505;
      const ORANGE = '#e86b00';
      const LGRAY = '#777777';
      const TOP = 40;
      const BOTTOM = 802 - 45;

      attachWatermark(doc, logoBuf);

      const company = options.company || {};
      const companyName = company.name || 'DAN & DOR SOLAR COMPANY LIMITED';
      const showStock = options.showStock !== false;

      const COL_GAP = 20;
      const COL_W = (W - COL_GAP) / 2;
      let col = 0;                 // 0 = left, 1 = right
      let y = 0;
      let pageNo = 0;

      const reset = () => doc.fillColor('#000000').strokeColor('#000000').lineWidth(1);

      const drawHeader = () => {
        pageNo += 1;
        let hy = TOP;
        if (logoBuf) {
          try { doc.image(logoBuf, ML, hy, { width: 40 }); } catch {}
        }
        doc.fontSize(13).font('Helvetica-Bold').fillColor('#111111')
          .text(companyName, ML + 48, hy + 2, { width: W - 48 });
        doc.fontSize(8).font('Helvetica').fillColor(LGRAY)
          .text([company.address, company.phone && 'Tel: ' + company.phone].filter(Boolean).join('  |  '),
            ML + 48, hy + 19, { width: W - 48 });
        doc.fontSize(11).font('Helvetica-Bold').fillColor(ORANGE)
          .text('PRICE LIST', ML + 48, hy + 32, { width: W - 48 });
        doc.fontSize(7.5).font('Helvetica').fillColor(LGRAY)
          .text(new Date().toLocaleDateString('en-GH', { day: '2-digit', month: 'long', year: 'numeric' }),
            ML, hy + 32, { width: W, align: 'right' });
        reset();

        hy += 50;
        doc.moveTo(ML, hy).lineTo(ML + W, hy).lineWidth(1.2).strokeColor(ORANGE).stroke();
        reset();
        return hy + 12;
      };

      const columnX = () => ML + col * (COL_W + COL_GAP);

      /** Move to the next column, or the next page when both are full. */
      const nextColumn = (startY) => {
        if (col === 0) { col = 1; y = startY; return; }
        col = 0;
        doc.addPage();
        y = drawHeader();
      };

      const ensureSpace = (needed, startY) => {
        if (y + needed > BOTTOM) nextColumn(startY);
      };

      const headerY = drawHeader();
      y = headerY;

      groups.forEach((group) => {
        // Keep a category heading with at least its first row.
        ensureSpace(30, headerY);

        doc.fontSize(9).font('Helvetica-Bold').fillColor(ORANGE)
          .text(group.category || 'Uncategorised', columnX(), y, { width: COL_W });
        const lineY = y + 12;
        doc.moveTo(columnX(), lineY).lineTo(columnX() + COL_W, lineY).lineWidth(0.6).strokeColor('#e5c9b0').stroke();
        reset();
        y = lineY + 5;

        group.products.forEach((p, i) => {
          ensureSpace(15, headerY);

          if (i % 2 === 0) {
            doc.fillColor('#fbfbfb').rect(columnX(), y - 2, COL_W, 14).fill();
            reset();
          }

          const priceStr = 'GHC ' + Number(p.price).toFixed(2);
          const priceW = 62;
          const nameW = COL_W - priceW - 6;

          doc.fontSize(8).font('Helvetica').fillColor('#111111')
            .text(p.name, columnX() + 2, y, { width: nameW, ellipsis: true, lineBreak: false });
          doc.font('Helvetica-Bold').fillColor(p.in_stock === false ? LGRAY : '#111111')
            .text(priceStr, columnX() + COL_W - priceW, y, { width: priceW - 2, align: 'right', lineBreak: false });
          reset();

          if (showStock && p.in_stock === false) {
            doc.fontSize(6).fillColor('#b91c1c')
              .text('out of stock', columnX() + 2, y + 8, { width: nameW, lineBreak: false });
            reset();
            y += 6;
          }

          y += 14;
        });

        y += 8;
      });

      // Footer note on the last page
      doc.fontSize(7).font('Helvetica-Oblique').fillColor(LGRAY)
        .text('Prices are in Ghana Cedis and may change without notice. Correct as at ' +
          new Date().toLocaleDateString('en-GH') + '.',
          ML, BOTTOM + 8, { width: W, align: 'center' });
      reset();

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
};

/**
 * Generate a general report PDF (A4).
 * @param {Object} reportData - Data for the report
 * @param {string} title - Report title
 * @returns {Promise<Buffer>}
 */
const generateReport = async (reportData, title = 'Report', options = {}) => {
  const logoBuf = await fetchBuf(options.logoUrl || null);

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margins: { top: 50, bottom: 50, left: 60, right: 60 } });
      const chunks = [];
      doc.on('data', (chunk) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      attachWatermark(doc, logoBuf);

      // Header
      doc.fontSize(16).font('Helvetica-Bold').text('DAN & DOR SOLAR COMPANY LIMITED', { align: 'center' });
      doc.fontSize(12).font('Helvetica').text('ITTEK Solution - Business Management', { align: 'center' });
      doc.moveDown(0.5);
      doc.moveTo(60, doc.y).lineTo(535, doc.y).stroke();
      doc.moveDown(0.5);
      doc.fontSize(14).font('Helvetica-Bold').text(title, { align: 'center' });
      doc.fontSize(9).font('Helvetica').text('Generated: ' + new Date().toLocaleString('en-GH'), { align: 'center' });
      doc.moveDown(1);

      // Summary section
      if (reportData.summary) {
        doc.fontSize(11).font('Helvetica-Bold').text('Summary:');
        doc.moveDown(0.3);
        Object.entries(reportData.summary).forEach(([key, value]) => {
          doc.fontSize(9).font('Helvetica-Bold').text(key + ': ', { continued: true });
          doc.font('Helvetica').text(String(value));
        });
        doc.moveDown(0.5);
      }

      // Data table
      if (reportData.rows && reportData.rows.length > 0) {
        doc.fontSize(11).font('Helvetica-Bold').text('Details:');
        doc.moveDown(0.3);
        reportData.rows.forEach((row, idx) => {
          doc.fontSize(9).font(idx % 2 === 0 ? 'Helvetica' : 'Helvetica-Oblique').text(
            Object.values(row).join('  |  ')
          );
        });
      }

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
};


/**
 * A blank A4 receipt form to be filled in by hand.
 *
 * Stationery, not a record of anything: there is no sale behind it. The shop
 * prints a stack and writes on them when the counter printer is down, the power
 * is out, or a receipt has to be written away from the system.
 *
 * The row height is derived from the space actually left between the header and
 * the signature block, so any sensible number of rows still fits on one sheet
 * rather than pushing the signatures under the footer.
 *
 * Products can optionally be filled in ahead of printing: any lines supplied
 * are printed into the top rows with their totals, and the rest stay blank for
 * the pen. Filling a form in never records a sale and never moves stock — it
 * is a sheet of paper, not a transaction.
 *
 * @param {Object} options - { logoUrl, company, rows, copies, items, customer, receiptNo, date }
 * @returns {Promise<Buffer>}
 */
const generateBlankReceiptForm = async (options = {}) => {
  const logoBuf = await fetchBuf(options.logoUrl || null);

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margins: { top: 40, bottom: 40, left: 50, right: 50 } });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const ML = 50;
      const W = 495;
      const ORANGE = '#e86b00';
      const LGRAY = '#777777';
      const RULE = '#c9c9c9';
      const PAGE_BOTTOM = 802;

      const company = options.company || {};
      const companyName = company.name || 'DAN & DOR SOLAR COMPANY LIMITED';
      const companyAddress = company.address || 'Bogoso, Western Region';
      const companyPhone = company.phone || '+233 595413632';

      const rows = Math.min(30, Math.max(5, Number(options.rows) || 17));
      const copies = Math.min(50, Math.max(1, Number(options.copies) || 1));

      // Pre-filled lines, if any. Everything below is written to work equally
      // well with none of them.
      // A line carries an amount, not a unit price to be multiplied out. The
      // sheet is written at whatever was agreed across the counter, which is
      // often not quantity times shelf price, and the arithmetic in between
      // only got in the way.
      const filled = (options.items || [])
        .filter((i) => i && i.name)
        .slice(0, rows)
        .map((i) => ({ name: String(i.name), qty: Number(i.quantity) || 0 }));
      const customer = options.customer || {};

      // Typed in, never worked out. Anything left empty prints as a blank box
      // to be written in by hand.
      const num = (v) => {
        const n = Number(v);
        return Number.isFinite(n) && n > 0 ? n : null;
      };
      const subtotal = num(options.subtotal);
      const discount = num(options.discount);
      const grandTotal = num(options.grandTotal);
      // Part payment: what was handed over, and what is still owed. Both only
      // appear when there is actually a balance.
      const amountPaid = num(options.amountPaid);
      // Typed if given, worked out only as a fallback.
      const balanceDue = num(options.balanceDue) ?? (
        grandTotal != null && amountPaid != null
          ? +(grandTotal - amountPaid).toFixed(2)
          : null
      );
      const gh = (n) => 'GHC' + Number(n).toFixed(2);

      const reset = () => doc.fillColor('#000000').strokeColor('#000000').lineWidth(1);

      /**
       * A label with an empty ruled line beside it. `rightX` is the absolute
       * right-hand edge of the rule, not a width.
       */
      /** Write a supplied value onto one of the ruled lines, if there is one. */
      const writeOnRule = (value, x, y, rightX) => {
        if (!value) return;
        doc.fontSize(9).font('Helvetica-Bold').fillColor('#111111')
          .text(String(value), x, y, { width: rightX - x - 4, lineBreak: false });
        reset();
      };

      const blankField = (label, x, y, rightX, labelW = 62) => {
        doc.fontSize(8).font('Helvetica-Bold').fillColor(LGRAY)
          .text(label, x, y + 2, { width: labelW, lineBreak: false });
        doc.moveTo(x + labelW, y + 11).lineTo(rightX, y + 11).lineWidth(0.6).strokeColor(RULE).stroke();
        reset();
      };

      const drawForm = () => {
        // ── Header ──────────────────────────────────────────────────────────
        let y = 42;
        if (logoBuf) {
          try { doc.image(logoBuf, ML, y, { width: 52 }); } catch { /* keep the gap */ }
        }
        doc.fontSize(14.5).font('Helvetica-Bold').fillColor('#111111')
          .text(companyName, ML + 62, y + 4, { width: W - 62 });
        doc.fontSize(8.5).font('Helvetica').fillColor(LGRAY)
          .text([companyAddress, companyPhone && 'Tel: ' + companyPhone].filter(Boolean).join('  |  '),
            ML + 62, y + 23, { width: W - 62 });
        reset();

        y += 58;
        doc.moveTo(ML, y).lineTo(ML + W, y).lineWidth(1.5).strokeColor(ORANGE).stroke();
        reset();

        // ── Title, receipt number and date ──────────────────────────────────
        y += 12;
        doc.fontSize(16).font('Helvetica-Bold').fillColor(ORANGE)
          .text('PACKAGES RECEIPT', ML, y, { width: 260 });
        blankField('Receipt No.', ML + 275, y - 2, ML + W, 62);
        blankField('Date', ML + 275, y + 18, ML + W, 62);
        writeOnRule(options.receiptNo, ML + 275 + 62 + 4, y - 1, ML + W);
        writeOnRule(options.date, ML + 275 + 62 + 4, y + 19, ML + W);
        reset();

        // ── Who it was received from ────────────────────────────────────────
        y += 46;
        blankField('Received from', ML, y, ML + W, 78);
        writeOnRule(customer.name, ML + 82, y + 1, ML + W);
        y += 22;
        blankField('Telephone', ML, y, ML + 235, 78);
        writeOnRule(customer.phone, ML + 82, y + 1, ML + 235);
        blankField('Address', ML + 255, y, ML + W, 50);
        writeOnRule(customer.address, ML + 309, y + 1, ML + W);

        // ── Items table ─────────────────────────────────────────────────────
        y += 30;
        // What was sold and how many of it. No money per line: the figures
        // that matter are typed once, in the totals box below, and a column of
        // per-line amounts only invited arithmetic nobody wanted to do at the
        // counter.
        const COLS = [
          { key: '#', x: ML, w: 26 },
          { key: 'DESCRIPTION', x: ML + 26, w: 403 },
          { key: 'QTY', x: ML + 429, w: 66 },
        ];

        doc.rect(ML, y, W, 20).fill(ORANGE);
        doc.fontSize(8).font('Helvetica-Bold').fillColor('#ffffff');
        COLS.forEach((c) => doc.text(c.key, c.x, y + 6.5, { width: c.w, align: 'center' }));
        reset();
        y += 20;

        const tableTop = y;

        // Everything below the table has a known height, so the rows take
        // whatever is left. Without this a larger row count simply ran the
        // signatures off the bottom of the sheet.
        const FOOTER_TOP = PAGE_BOTTOM - 40 - 42;
        const SIG_BLOCK_H = 96;
        const TOTALS_H = 22 + 22 + 26
          + (Number(options.balanceDue) > 0
            || (Number(options.amountPaid) > 0
                && Number(options.grandTotal) > Number(options.amountPaid))
            ? 22 + 24 : 0);
        const available = FOOTER_TOP - SIG_BLOCK_H - 12 - tableTop;
        const rowH = Math.min(26, Math.max(14, Math.floor((available - TOTALS_H) / rows)));

        for (let i = 0; i < rows; i += 1) {
          const ry = tableTop + i * rowH;
          if (i % 2 === 1) { doc.rect(ML, ry, W, rowH).fill('#faf6f2'); reset(); }
          // Pre-printed row numbers make it read as a form rather than a box.
          doc.fontSize(8.5).font('Helvetica').fillColor(filled[i] ? '#666666' : '#bbbbbb')
            .text(String(i + 1), COLS[0].x, ry + (rowH - 9) / 2, { width: COLS[0].w, align: 'center' });

          const line = filled[i];
          if (line) {
            const ty = ry + (rowH - 9) / 2;
            doc.fontSize(9).font('Helvetica').fillColor('#111111')
              .text(line.name, COLS[1].x + 6, ty, { width: COLS[1].w - 12, lineBreak: false });
            if (line.qty) {
              doc.text(String(line.qty), COLS[2].x, ty, { width: COLS[2].w, align: 'center' });
            }
          }
          doc.moveTo(ML, ry + rowH).lineTo(ML + W, ry + rowH).lineWidth(0.4).strokeColor(RULE).stroke();
          reset();
        }

        const tableBottom = tableTop + rows * rowH;
        doc.rect(ML, tableTop, W, rows * rowH).lineWidth(0.7).strokeColor('#b5b5b5').stroke();
        COLS.slice(1).forEach((c) => {
          doc.moveTo(c.x, tableTop).lineTo(c.x, tableBottom).lineWidth(0.5).strokeColor('#b5b5b5').stroke();
        });
        reset();
        y = tableBottom;

        // ── Totals, under the last two columns ──────────────────────────────
        // The totals box hangs off the right edge of the table, under the
        // quantity column and the tail of the description.
        const valueW = 110;
        const labelW = 110;
        const totalsX = ML + W - valueW - labelW;
        const valueX = totalsX + labelW;
        const totalsRow = (label, h, opts = {}) => {
          doc.rect(totalsX, y, labelW + valueW, h).lineWidth(0.7).strokeColor('#b5b5b5').stroke();
          doc.moveTo(valueX, y).lineTo(valueX, y + h).lineWidth(0.5).strokeColor('#b5b5b5').stroke();
          doc.fontSize(opts.big ? 10 : 8.5).font('Helvetica-Bold').fillColor(opts.color || '#333333')
            .text(label, totalsX + 8, y + (h - (opts.big ? 10 : 9)) / 2,
              { width: labelW - 16, align: 'left', lineBreak: false });
          if (opts.value) {
            doc.fontSize(opts.big ? 11 : 9).font('Helvetica-Bold').fillColor(opts.color || '#111111')
              .text(opts.value, valueX, y + (h - (opts.big ? 11 : 9)) / 2, { width: valueW - 8, align: 'right' });
          }
          reset();
          y += h;
        };
        totalsRow('SUBTOTAL', 22, { value: subtotal != null ? gh(subtotal) : null });
        totalsRow('DISCOUNT', 22, { value: discount != null ? '-' + gh(discount) : null });
        totalsRow('GRAND TOTAL', 26, { big: true, color: ORANGE, value: grandTotal != null ? gh(grandTotal) : null });
        if (balanceDue != null && balanceDue > 0) {
          totalsRow('PAID', 22, { value: amountPaid != null ? gh(amountPaid) : null });
          totalsRow('BALANCE DUE', 24, { big: true, color: '#b91c1c', value: gh(balanceDue) });
        }

        // Amount in words and payment method sit beside the totals.
        let leftY = tableBottom + 4;
        blankField('Amount in words', ML, leftY, totalsX - 10, 84);
        leftY += 22;
        doc.moveTo(ML, leftY + 11).lineTo(totalsX - 10, leftY + 11).lineWidth(0.6).strokeColor(RULE).stroke();
        reset();
        leftY += 22;
        blankField('Payment method', ML, leftY, totalsX - 10, 84);
        leftY += 22;

        // ── Signatories ─────────────────────────────────────────────────────
        y = Math.max(y, leftY) + 34;
        const sigW = (W - 40) / 2;
        [['CUSTOMER / RECEIVED BY', 'Name & Signature'], ['FOR THE COMPANY', 'Name & Signature']]
          .forEach(([lbl, sub], i) => {
            const sx = ML + i * (sigW + 40);
            doc.moveTo(sx, y).lineTo(sx + sigW, y).lineWidth(0.8).strokeColor('#888888').stroke();
            doc.fontSize(8).font('Helvetica-Bold').fillColor('#333333')
              .text(lbl, sx, y + 6, { width: sigW, align: 'center' });
            doc.fontSize(7).font('Helvetica').fillColor(LGRAY)
              .text(sub, sx, y + 17, { width: sigW, align: 'center' });
            reset();
          });
        y += 36;
        [0, 1].forEach((i) => {
          const sx = ML + i * (sigW + 40);
          blankField('Date', sx + 20, y, sx + sigW - 20, 30);
        });

        // ── Footer ──────────────────────────────────────────────────────────
        const fy = FOOTER_TOP;
        doc.moveTo(ML, fy).lineTo(ML + W, fy).lineWidth(0.6).strokeColor('#dddddd').stroke();
        reset();
        doc.fontSize(8).font('Helvetica-Bold').fillColor('#111111')
          .text('Thank you for your business!', ML, fy + 8, { width: W, align: 'center' });
        doc.fontSize(7.5).font('Helvetica').fillColor(LGRAY)
          .text(options.returnsPolicy || DEFAULT_RETURNS_POLICY,
            ML, fy + 20, { width: W, align: 'center' });
        reset();
      };

      attachWatermark(doc, logoBuf);
      drawForm();
      for (let c = 1; c < copies; c += 1) {
        doc.addPage();   // pageAdded redraws the watermark
        drawForm();
      }

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
};


/**
 * An installment offer sheet (A4) — freezers, power stations, anything sold on
 * a deposit and a schedule.
 *
 * Each package gets its own page by default — that is the sheet handed to a
 * customer who has already chosen a size. Pass layout:'combined' to put all
 * of them on one page instead, for comparing.
 *
 * Either way a package shows what it costs on installment, what it costs for
 * ready cash, and exactly what hardware is in the box. Both prices sit side by
 * side and the saving for paying cash is stated rather than left to be worked
 * out.
 *
 * Carries no customer, date or reference: it is a price sheet the shop hands
 * out, not a document raised for one person. It is signed off by the manager
 * and the company rather than by a buyer.
 *
 * @param {Object} options - { logoUrl, company, title, packages, layout, latePercent, lateAfterMonths }
 * @returns {Promise<Buffer>}
 */
const generateInstallmentPlanSheet = async (options = {}) => {
  const logoBuf = await fetchBuf(options.logoUrl || null);
  const packages = options.packages || [];

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margins: { top: 40, bottom: 40, left: 40, right: 40 } });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const ML = 40;
      const W = 515;
      const ORANGE = '#e86b00';
      const LGRAY = '#777777';
      const RULE = '#c9c9c9';

      const company = options.company || {};
      const companyName = company.name || 'DAN & DOR SOLAR COMPANY LIMITED';
      const companyAddress = company.address || 'Bogoso, Western Region';
      const companyPhone = company.phone || '+233 595413632';

      // Weekly figures can carry pesewas (1,406.25), so decimals are kept when
      // there are any and dropped when there are none.
      const gh = (n) => 'GHC' + Number(n || 0).toLocaleString('en-GB', {
        minimumFractionDigits: 0,
        maximumFractionDigits: 2,
      });

      // Late-payment terms, taken from the first package so the sheet and the
      // plans it prints cannot drift apart.
      const title = options.title || 'INSTALLMENT PLAN';
      const latePercent = options.latePercent ?? 3;
      // A number only when every plan agrees on it.
      const sharedMonths = packages.length && packages.every((p) => p.months === packages[0].months)
        ? packages[0].months
        : null;
      const lateAfterMonths = options.lateAfterMonths ?? sharedMonths;
      const reset = () => doc.fillColor('#000000').strokeColor('#000000').lineWidth(1);

      attachWatermark(doc, logoBuf);

      // ── Page furniture, drawn once per sheet ──────────────────────────────
      const drawHeader = (subtitle) => {
        let hy = 40;
        if (logoBuf) {
          try { doc.image(logoBuf, ML, hy, { width: 48 }); } catch { /* keep the gap */ }
        }
        doc.fontSize(14).font('Helvetica-Bold').fillColor('#111111')
          .text(companyName, ML + 58, hy + 2, { width: W - 58 });
        doc.fontSize(8.5).font('Helvetica').fillColor(LGRAY)
          .text([companyAddress, companyPhone && 'Tel: ' + companyPhone].filter(Boolean).join('  |  '),
            ML + 58, hy + 20, { width: W - 58 });
        reset();

        hy += 52;
        doc.moveTo(ML, hy).lineTo(ML + W, hy).lineWidth(1.5).strokeColor(ORANGE).stroke();
        reset();

        hy += 10;
        doc.fontSize(15).font('Helvetica-Bold').fillColor(ORANGE)
          .text(title, ML, hy, { width: W });
        if (subtitle) {
          doc.fontSize(10).font('Helvetica').fillColor('#555555')
            .text(subtitle, ML, hy + 19, { width: W });
          hy += 16;
        }
        reset();
        return hy + 26;
      };

      /**
       * `months` is the period the page is about. A page showing one plan says
       * that plan's length; a comparison page says a number only when every
       * plan on it runs the same length, and otherwise falls back to wording
       * that cannot contradict the schedules above it.
       */
      const drawFooter = (months) => {
        const fy = 802 - 40 - 88;
        doc.moveTo(ML, fy).lineTo(ML + W, fy).lineWidth(0.6).strokeColor('#dddddd').stroke();
        reset();
        // The late-payment charge, set apart so it is not skimmed over: it is
        // the one term on this sheet that costs the customer money.
        doc.roundedRect(ML, fy + 6, W, 30, 3).fill('#fdf2e9');
        const period = months ? months + ' months' : 'agreed payment period';
        doc.fontSize(8.5).font('Helvetica-Bold').fillColor('#b34700')
          .text('If the ' + period + ' pass' + (months ? '' : 'es')
            + ' and payment is not complete, an additional '
            + latePercent + '% of the total amount is charged for every week thereafter.',
            ML + 8, fy + 13, { width: W - 16, align: 'center', lineGap: 1 });
        reset();

        doc.fontSize(7.5).font('Helvetica').fillColor(LGRAY)
          .text('Goods remain the property of the Company until the agreed price is paid in full. Prices are subject to change without notice.',
            ML, fy + 44, { width: W, align: 'center' });

        const sigW = (W - 60) / 2;
        [['MANAGER', ''], ['FOR THE COMPANY', '']].forEach(([lbl], i) => {
          const sx = ML + i * (sigW + 60);
          doc.moveTo(sx, fy + 74).lineTo(sx + sigW, fy + 74).lineWidth(0.6).strokeColor('#999999').stroke();
          doc.fontSize(7).font('Helvetica-Bold').fillColor(LGRAY)
            .text(lbl, sx, fy + 78, { width: sigW, align: 'center' });
          reset();
        });
      };

      /** The compact block: three columns, used when all plans share a page. */
      const drawPackageCompact = (p, top) => {
        const balance = Math.max(0, p.total - p.deposit);
        const saving = p.total - p.cashPrice;
        const contents = p.contents || [];
        const BLOCK_H = 132;

        doc.roundedRect(ML, top, W, BLOCK_H, 5).lineWidth(0.8).strokeColor('#dddddd').stroke();
        doc.rect(ML, top, W, 20).fill(ORANGE);
        doc.fontSize(10).font('Helvetica-Bold').fillColor('#ffffff')
          .text(p.name.toUpperCase(), ML + 10, top + 6, { width: W - 20 });
        reset();

        const bodyY = top + 28;
        const colW = (W - 30) / 3;

        let cy = bodyY;
        doc.fontSize(7.5).font('Helvetica-Bold').fillColor(ORANGE)
          .text('INSTALLMENT PLAN', ML + 10, cy, { width: colW });
        cy += 12;
        const kv = (k, v, strong) => {
          doc.fontSize(8).font('Helvetica').fillColor('#555555')
            .text(k, ML + 10, cy, { width: colW * 0.52, lineBreak: false });
          doc.fontSize(strong ? 9 : 8).font('Helvetica-Bold').fillColor('#111111')
            .text(v, ML + 10 + colW * 0.52, cy - (strong ? 1 : 0), { width: colW * 0.48 - 6, align: 'right', lineBreak: false });
          reset();
          cy += 13;
        };
        kv('Total amount', gh(p.total), true);
        kv('Initial deposit', gh(p.deposit));
        kv('Balance', gh(balance), true);
        kv('Period', p.months + ' months');

        const c2 = ML + 10 + colW + 5;
        cy = bodyY;
        doc.fontSize(7.5).font('Helvetica-Bold').fillColor(ORANGE)
          .text('PAYING THE BALANCE', c2, cy, { width: colW });
        cy += 12;
        const sched = (k, per, times, total) => {
          doc.fontSize(8).font('Helvetica').fillColor('#555555')
            .text(k, c2, cy, { width: colW, lineBreak: false });
          cy += 11;
          doc.fontSize(9).font('Helvetica-Bold').fillColor('#111111')
            .text(`${gh(per)} × ${times}  =  ${gh(total)}`, c2, cy, { width: colW, lineBreak: false });
          reset();
          cy += 15;
        };
        sched('Every month', p.monthly, p.months, p.monthly * p.months);
        sched('Every week', p.weekly, p.weeks, p.weekly * p.weeks);

        if (p.cashPrice) {
          const c3 = ML + 10 + (colW + 5) * 2;
          cy = bodyY;
          doc.roundedRect(c3 - 6, cy - 4, colW + 6, 52, 4).fill('#f4f9f4');
          doc.fontSize(7.5).font('Helvetica-Bold').fillColor('#2f7d32')
            .text('READY CASH PRICE', c3, cy, { width: colW });
          doc.fontSize(14).font('Helvetica-Bold').fillColor('#2f7d32')
            .text(gh(p.cashPrice), c3, cy + 12, { width: colW });
          doc.fontSize(7.5).font('Helvetica').fillColor('#2f7d32')
            .text('You save ' + gh(saving), c3, cy + 31, { width: colW });
          reset();
        }

        // Nothing listed means nothing to head: a phone sold on its own would
        // otherwise print "PACKAGE INCLUDES" against an empty line.
        if (contents.length) {
          const listY = top + BLOCK_H - 34;
          doc.moveTo(ML + 10, listY - 6).lineTo(ML + W - 10, listY - 6)
            .lineWidth(0.4).strokeColor('#e5e5e5').stroke();
          doc.fontSize(7).font('Helvetica-Bold').fillColor(LGRAY)
            .text('PACKAGE INCLUDES', ML + 10, listY, { width: 100, lineBreak: false });
          doc.fontSize(8).font('Helvetica').fillColor('#111111')
            .text(contents.join('   •   '), ML + 100, listY, { width: W - 110, lineBreak: false });
          reset();
        }

        return top + BLOCK_H;
      };

      /**
       * The sheet-per-plan block. Not the compact one scaled up — at larger
       * type the three columns collide, so this stacks instead: the plan and
       * the cash price side by side, then the two payment schedules in boxes
       * of their own, then the contents as a list.
       */
      const drawPackageFull = (p, top) => {
        const balance = Math.max(0, p.total - p.deposit);
        const saving = p.total - p.cashPrice;
        const contents = p.contents || [];
        const TITLE_H = 30;
        const BLOCK_H = 300 + contents.length * 19;

        doc.roundedRect(ML, top, W, BLOCK_H, 6).lineWidth(0.8).strokeColor('#dddddd').stroke();
        doc.rect(ML, top, W, TITLE_H).fill(ORANGE);
        doc.fontSize(14).font('Helvetica-Bold').fillColor('#ffffff')
          .text(p.name.toUpperCase(), ML + 14, top + 8, { width: W - 28 });
        reset();

        // ── The plan, and the cash alternative beside it ────────────────────
        const secY = top + TITLE_H + 18;
        const leftW = 290;
        doc.fontSize(9).font('Helvetica-Bold').fillColor(ORANGE)
          .text('INSTALLMENT PLAN', ML + 14, secY, { width: leftW });
        let ry = secY + 18;
        const row = (k, v, strong) => {
          doc.fontSize(10).font('Helvetica').fillColor('#555555')
            .text(k, ML + 14, ry, { width: 150, lineBreak: false });
          doc.fontSize(strong ? 12 : 10).font('Helvetica-Bold').fillColor('#111111')
            .text(v, ML + 150, ry - (strong ? 2 : 0), { width: leftW - 150, align: 'right', lineBreak: false });
          reset();
          ry += strong ? 20 : 18;
        };
        row('Total amount', gh(p.total), true);
        row('Initial deposit', gh(p.deposit));
        row('Balance to pay', gh(balance), true);
        row('Period', p.months + ' months');

        // Not every package has a ready-cash alternative; where there is none
        // the panel is left out rather than printed empty.
        if (p.cashPrice) {
          const cardX = ML + leftW + 30;
          const cardW = W - leftW - 44;
          doc.roundedRect(cardX, secY - 8, cardW, 92, 5).fill('#f1f8f1');
          doc.fontSize(9).font('Helvetica-Bold').fillColor('#2f7d32')
            .text('READY CASH PRICE', cardX + 12, secY + 2, { width: cardW - 24 });
          doc.fontSize(22).font('Helvetica-Bold').fillColor('#2f7d32')
            .text(gh(p.cashPrice), cardX + 12, secY + 20, { width: cardW - 24 });
          doc.fontSize(9).font('Helvetica').fillColor('#2f7d32')
            .text('Pay cash and save ' + gh(saving), cardX + 12, secY + 52, { width: cardW - 24 });
          reset();
        }

        // ── The two ways of clearing the balance ────────────────────────────
        const payY = top + TITLE_H + 122;
        doc.fontSize(9).font('Helvetica-Bold').fillColor(ORANGE)
          .text('PAYING THE BALANCE', ML + 14, payY, { width: W - 28 });

        const boxW = (W - 40) / 2;
        [
          ['EVERY MONTH', p.monthly, p.months, p.monthly * p.months],
          ['EVERY WEEK', p.weekly, p.weeks, p.weekly * p.weeks],
        ].forEach(([label, per, times, total], i) => {
          const bx = ML + 14 + i * (boxW + 12);
          const by = payY + 18;
          doc.roundedRect(bx, by, boxW, 62, 5).lineWidth(0.7).strokeColor('#e3e3e3').stroke();
          doc.fontSize(8).font('Helvetica-Bold').fillColor(LGRAY)
            .text(label, bx + 12, by + 9, { width: boxW - 24 });
          doc.fontSize(15).font('Helvetica-Bold').fillColor('#111111')
            .text(gh(per) + ' × ' + times, bx + 12, by + 22, { width: boxW - 24 });
          doc.fontSize(8.5).font('Helvetica').fillColor('#666666')
            .text('Totalling ' + gh(total), bx + 12, by + 44, { width: boxW - 24 });
          reset();
        });

        // ── What is in the box ──────────────────────────────────────────────
        const listY = top + TITLE_H + 218;
        if (contents.length) {
          doc.moveTo(ML + 14, listY - 12).lineTo(ML + W - 14, listY - 12)
            .lineWidth(0.5).strokeColor('#e5e5e5').stroke();
          doc.fontSize(9).font('Helvetica-Bold').fillColor(ORANGE)
            .text('PACKAGE INCLUDES', ML + 14, listY, { width: W - 28 });
        }
        contents.forEach((item, i) => {
          const iy = listY + 22 + i * 19;
          doc.circle(ML + 22, iy + 4, 2).fill(ORANGE);
          doc.fontSize(10.5).font('Helvetica').fillColor('#111111')
            .text(item, ML + 34, iy, { width: W - 50 });
          reset();
        });

        return top + BLOCK_H;
      };

      // ── Lay the sheets out ────────────────────────────────────────────────
      // Default is the lot: a comparison page with every plan on it, then a
      // page each. That way one print run covers both jobs — the customer
      // choosing a size and the customer who has chosen one.
      //   'combined' — only the comparison page
      //   'separate' — only the page-per-plan sheets
      const layout = options.layout || 'all';
      const wantsCombined = layout === 'all' || layout === 'combined';
      const wantsSeparate = layout === 'all' || layout === 'separate';

      let page = 0;
      const nextPage = () => { if (page > 0) doc.addPage(); page += 1; };

      if (wantsCombined) {
        // Three blocks fit a page; a fourth ran under the footer. Each page of
        // the comparison gets its own header and footer rather than one long
        // list broken mid-block.
        const COMPACT_H = 132;
        const FOOTER_TOP = 802 - 40 - 88;
        nextPage();
        let y = drawHeader('All plans at a glance');
        packages.forEach((p) => {
          if (y + COMPACT_H > FOOTER_TOP - 8) {
            drawFooter(lateAfterMonths);
            nextPage();
            y = drawHeader('All plans at a glance (continued)');
          }
          y = drawPackageCompact(p, y) + 12;
        });
        drawFooter(lateAfterMonths);
      }

      if (wantsSeparate) {
        packages.forEach((p) => {
          nextPage();   // pageAdded redraws the watermark
          const y = drawHeader();
          drawPackageFull(p, y);
          drawFooter(p.months);
        });
      }

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
};


/**
 * A fixed price list (A4) — a product and what it costs, nothing more.
 *
 * Kept separate from the installment sheet on purpose. There is no deposit, no
 * schedule and no late-payment term here, and a sheet that borrowed that
 * furniture would imply terms that do not apply.
 *
 * @param {Object} options - { logoUrl, company, title, subtitle, items }
 * @returns {Promise<Buffer>}
 */
/**
 * A list of names on A4, and nothing else.
 *
 * For showing what the shop stocks without quoting what it costs — a customer
 * can see whether the model they want is carried, and the price stays a
 * conversation rather than a printed commitment.
 *
 * Laid out in columns, because thirty-odd short names down a single column
 * wastes most of the page and reads worse for it.
 *
 * @param {Object} options - { logoUrl, company, title, subtitle, names,
 *   columns, note }
 * @returns {Promise<Buffer>}
 */
const generateNameList = async (options = {}) => {
  const logoBuf = await fetchBuf(options.logoUrl || null);
  const names = (options.names || []).map((n) => String(n)).filter(Boolean);

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margins: { top: 40, bottom: 40, left: 40, right: 40 } });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const ML = 40;
      const W = 515;
      const PAGE_BOTTOM = 842;
      const ORANGE = '#e86b00';
      const LGRAY = '#777777';

      const company = options.company || {};
      const companyName = company.name || 'DAN & DOR SOLAR COMPANY LIMITED';
      const companyAddress = company.address || 'Bogoso, Western Region';
      const companyPhone = company.phone || '+233 595413632';

      const reset = () => doc.fillColor('#000000').strokeColor('#000000').lineWidth(1);

      attachWatermark(doc, logoBuf);

      const drawHeader = () => {
        let hy = 40;
        if (logoBuf) {
          try { doc.image(logoBuf, ML, hy, { width: 48 }); } catch { /* keep the gap */ }
        }
        doc.fontSize(14).font('Helvetica-Bold').fillColor('#111111')
          .text(companyName, ML + 58, hy + 2, { width: W - 58 });
        doc.fontSize(8.5).font('Helvetica').fillColor(LGRAY)
          .text([companyAddress, companyPhone && 'Tel: ' + companyPhone].filter(Boolean).join('  |  '),
            ML + 58, hy + 20, { width: W - 58 });
        reset();

        hy += 52;
        doc.moveTo(ML, hy).lineTo(ML + W, hy).lineWidth(1.5).strokeColor(ORANGE).stroke();
        reset();

        hy += 12;
        doc.fontSize(16).font('Helvetica-Bold').fillColor(ORANGE)
          .text(options.title || 'LIST', ML, hy, { width: W });
        hy += 22;
        if (options.subtitle) {
          doc.fontSize(9.5).font('Helvetica').fillColor('#555555')
            .text(options.subtitle, ML, hy, { width: W });
          hy += 15;
        }
        reset();
        return hy + 12;
      };

      const FOOTER_TOP = PAGE_BOTTOM - 40 - 34;
      const drawFooter = () => {
        doc.moveTo(ML, FOOTER_TOP).lineTo(ML + W, FOOTER_TOP)
          .lineWidth(0.5).strokeColor('#dddddd').stroke();
        reset();
        doc.fontSize(7.5).font('Helvetica').fillColor(LGRAY)
          .text(options.note || 'Availability changes daily — please ask for current stock and prices.',
            ML, FOOTER_TOP + 9, { width: W, align: 'center' });
        reset();
      };

      const cols = Math.max(1, Math.min(4, options.columns || 2));
      const GAP = 16;
      const colW = (W - GAP * (cols - 1)) / cols;
      const ROW_H = 22;

      let top = drawHeader();
      let y = top;
      let col = 0;

      const nextColumnOrPage = () => {
        col += 1;
        if (col < cols) { y = top; return; }
        col = 0;
        drawFooter();
        doc.addPage();          // pageAdded redraws the watermark
        top = drawHeader();
        y = top;
      };

      names.forEach((name, i) => {
        if (y + ROW_H > FOOTER_TOP - 6) nextColumnOrPage();

        const x = ML + col * (colW + GAP);

        // A dot rather than a number: the list is read for what is on it, not
        // for how far down something sits.
        doc.circle(x + 4, y + 7, 2).fill(ORANGE);
        reset();
        doc.fontSize(10.5).font('Helvetica').fillColor('#111111')
          .text(name, x + 14, y + 1.5, { width: colW - 18, lineBreak: false });
        doc.moveTo(x, y + ROW_H - 4).lineTo(x + colW, y + ROW_H - 4)
          .lineWidth(0.3).strokeColor('#eeeeee').stroke();
        reset();
        y += ROW_H;
      });

      if (names.length === 0) {
        doc.fontSize(10).font('Helvetica-Oblique').fillColor(LGRAY)
          .text('Nothing to list.', ML, y + 10, { width: W, align: 'center' });
        reset();
      }

      drawFooter();
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
};


const generateFixedPriceList = async (options = {}) => {
  const logoBuf = await fetchBuf(options.logoUrl || null);
  const items = options.items || [];

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margins: { top: 40, bottom: 40, left: 40, right: 40 } });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const ML = 40;
      const W = 515;
      const ORANGE = '#e86b00';
      const LGRAY = '#777777';
      const PAGE_BOTTOM = 802;

      const company = options.company || {};
      const companyName = company.name || 'DAN & DOR SOLAR COMPANY LIMITED';
      const companyAddress = company.address || 'Bogoso, Western Region';
      const companyPhone = company.phone || '+233 595413632';

      const gh = (n) => 'GHC' + Number(n || 0).toLocaleString('en-GB', {
        minimumFractionDigits: 0,
        maximumFractionDigits: 2,
      });
      const reset = () => doc.fillColor('#000000').strokeColor('#000000').lineWidth(1);

      attachWatermark(doc, logoBuf);

      const drawHeader = () => {
        let hy = 40;
        if (logoBuf) {
          try { doc.image(logoBuf, ML, hy, { width: 48 }); } catch { /* keep the gap */ }
        }
        doc.fontSize(14).font('Helvetica-Bold').fillColor('#111111')
          .text(companyName, ML + 58, hy + 2, { width: W - 58 });
        doc.fontSize(8.5).font('Helvetica').fillColor(LGRAY)
          .text([companyAddress, companyPhone && 'Tel: ' + companyPhone].filter(Boolean).join('  |  '),
            ML + 58, hy + 20, { width: W - 58 });
        reset();

        hy += 52;
        doc.moveTo(ML, hy).lineTo(ML + W, hy).lineWidth(1.5).strokeColor(ORANGE).stroke();
        reset();

        hy += 12;
        doc.fontSize(16).font('Helvetica-Bold').fillColor(ORANGE)
          .text(options.title || 'PRICE LIST', ML, hy, { width: W });
        if (options.subtitle) {
          doc.fontSize(10).font('Helvetica').fillColor('#555555')
            .text(options.subtitle, ML, hy + 21, { width: W });
          hy += 16;
        }
        reset();
        return hy + 30;
      };

      const FOOTER_TOP = PAGE_BOTTOM - 40 - 60;
      const drawFooter = () => {
        doc.moveTo(ML, FOOTER_TOP).lineTo(ML + W, FOOTER_TOP).lineWidth(0.6).strokeColor('#dddddd').stroke();
        reset();
        doc.fontSize(8).font('Helvetica').fillColor(LGRAY)
          .text('Prices are subject to change without notice. Installation and delivery are quoted separately.',
            ML, FOOTER_TOP + 10, { width: W, align: 'center' });

        const sigW = (W - 60) / 2;
        [['MANAGER', ''], ['FOR THE COMPANY', '']].forEach(([lbl], i) => {
          const sx = ML + i * (sigW + 60);
          doc.moveTo(sx, FOOTER_TOP + 44).lineTo(sx + sigW, FOOTER_TOP + 44)
            .lineWidth(0.6).strokeColor('#999999').stroke();
          doc.fontSize(7).font('Helvetica-Bold').fillColor(LGRAY)
            .text(lbl, sx, FOOTER_TOP + 48, { width: sigW, align: 'center' });
          reset();
        });
      };

      const ROW_H = 34;
      const drawTableHead = (y) => {
        doc.rect(ML, y, W, 24).fill(ORANGE);
        doc.fontSize(9).font('Helvetica-Bold').fillColor('#ffffff');
        doc.text('SYSTEM', ML + 14, y + 8, { width: W - 180 });
        doc.text('PRICE', ML + W - 160, y + 8, { width: 146, align: 'right' });
        reset();
        return y + 24;
      };

      let y = drawTableHead(drawHeader());
      const tableTop = y;

      items.forEach((item, i) => {
        if (y + ROW_H > FOOTER_TOP - 8) {
          doc.rect(ML, tableTop, W, y - tableTop).lineWidth(0.7).strokeColor('#dddddd').stroke();
          drawFooter();
          doc.addPage();       // pageAdded redraws the watermark
          y = drawTableHead(drawHeader());
        }
        if (i % 2 === 1) { doc.rect(ML, y, W, ROW_H).fill('#faf6f2'); reset(); }
        doc.fontSize(12).font('Helvetica').fillColor('#111111')
          .text(item.name, ML + 14, y + 10, { width: W - 180, lineBreak: false });
        doc.fontSize(13).font('Helvetica-Bold').fillColor('#111111')
          .text(gh(item.price), ML + W - 160, y + 9, { width: 146, align: 'right', lineBreak: false });
        doc.moveTo(ML, y + ROW_H).lineTo(ML + W, y + ROW_H).lineWidth(0.4).strokeColor('#e8e8e8').stroke();
        reset();
        y += ROW_H;
      });

      doc.rect(ML, tableTop, W, y - tableTop).lineWidth(0.7).strokeColor('#dddddd').stroke();
      reset();
      drawFooter();

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
};


/**
 * A report as an A4 table — the generic one, driven entirely by its columns.
 *
 * Column widths are given as weights rather than points, so a caller says
 * "this column is twice that one" and the table fills the page whatever the
 * orientation. Anything that would overflow its cell is truncated with an
 * ellipsis rather than wrapping, because a report is read down its columns and
 * one wrapped product name knocks every figure beside it out of line.
 *
 * @param {Object} options - { logoUrl, company, title, subtitle, columns,
 *   rows, summary, landscape, note }
 *   columns: [{ label, key, weight, align, format }]
 *   summary: [{ label, value }] — printed above the table
 * @returns {Promise<Buffer>}
 */
/**
 * The end-of-day sheet (A4): everything sold and refunded on one date, set out
 * under the person who did it.
 *
 * Written for closing up. The owner wants to see each till's takings against
 * the person who took them, what actually left the shop, and what went back —
 * so the sales are itemised under the cashier who rang them, and the refunds
 * name both who asked and who approved.
 *
 * @param {Object} options - { logoUrl, company, date, sellers, refunds, totals }
 * @returns {Promise<Buffer>}
 */
const generateDayEndReport = async (options = {}) => {
  const logoBuf = await fetchBuf(options.logoUrl || null);
  const sellers = options.sellers || [];
  const refunds = options.refunds || [];
  const totals = options.totals || {};

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margins: { top: 40, bottom: 40, left: 40, right: 40 } });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const ML = 40;
      const W = 515;
      const ORANGE = '#e86b00';
      const LGRAY = '#777777';
      const PAGE_BOTTOM = 842;
      const FOOTER_TOP = PAGE_BOTTOM - 40 - 78;

      const company = options.company || {};
      const companyName = company.name || 'DAN & DOR SOLAR COMPANY LIMITED';
      const companyAddress = company.address || 'Bogoso, Western Region';
      const companyPhone = company.phone || '+233 595413632';

      const gh = (n) => 'GHC' + Number(n || 0).toLocaleString('en-GB', {
        minimumFractionDigits: 2, maximumFractionDigits: 2,
      });
      const reset = () => doc.fillColor('#000000').strokeColor('#000000').lineWidth(1);
      const fit = (text, width, size) => {
        let t = String(text ?? '');
        doc.fontSize(size);
        if (doc.widthOfString(t) <= width) return t;
        while (t.length > 1 && doc.widthOfString(t + '…') > width) t = t.slice(0, -1);
        return t + '…';
      };

      attachWatermark(doc, logoBuf);

      const drawHeader = () => {
        let hy = 40;
        if (logoBuf) {
          try { doc.image(logoBuf, ML, hy, { width: 44 }); } catch { /* keep the gap */ }
        }
        doc.fontSize(13).font('Helvetica-Bold').fillColor('#111111')
          .text(companyName, ML + 54, hy + 1, { width: W - 54 });
        doc.fontSize(8).font('Helvetica').fillColor(LGRAY)
          .text([companyAddress, companyPhone && 'Tel: ' + companyPhone].filter(Boolean).join('  |  '),
            ML + 54, hy + 17, { width: W - 54 });
        reset();

        hy += 46;
        doc.moveTo(ML, hy).lineTo(ML + W, hy).lineWidth(1.5).strokeColor(ORANGE).stroke();
        reset();

        hy += 9;
        doc.fontSize(15).font('Helvetica-Bold').fillColor(ORANGE)
          .text('END OF DAY REPORT', ML, hy, { width: W });
        doc.fontSize(9).font('Helvetica').fillColor('#555555')
          .text(options.date || '', ML, hy + 19, { width: W });
        doc.fontSize(7.5).font('Helvetica').fillColor(LGRAY)
          .text('Printed ' + new Date().toLocaleString('en-GB'), ML, hy + 32, { width: W });
        reset();
        return hy + 50;
      };

      const drawFooter = () => {
        doc.moveTo(ML, FOOTER_TOP).lineTo(ML + W, FOOTER_TOP).lineWidth(0.5).strokeColor('#dddddd').stroke();
        reset();
        doc.fontSize(7).font('Helvetica').fillColor(LGRAY)
          .text('Figures are taken from the system records for the day named above.',
            ML, FOOTER_TOP + 8, { width: W, align: 'center' });

        const sigW = (W - 40) / 3;
        ['CASHIER', 'MANAGER', 'CEO'].forEach((lbl, i) => {
          const sx = ML + i * (sigW + 20);
          doc.moveTo(sx, FOOTER_TOP + 52).lineTo(sx + sigW, FOOTER_TOP + 52)
            .lineWidth(0.6).strokeColor('#999999').stroke();
          doc.fontSize(7).font('Helvetica-Bold').fillColor(LGRAY)
            .text(lbl, sx, FOOTER_TOP + 56, { width: sigW, align: 'center' });
          reset();
        });
      };

      let y = drawHeader();

      /** Start a fresh page when `needed` points will not fit above the footer. */
      const room = (needed) => {
        if (y + needed <= FOOTER_TOP - 6) return;
        drawFooter();
        doc.addPage();          // pageAdded redraws the watermark
        y = drawHeader();
      };

      // ── The day in figures ────────────────────────────────────────────────
      const boxes = [
        { label: 'SALES', value: String(totals.sale_count || 0) },
        { label: 'TAKINGS', value: gh(totals.sales_total) },
        { label: 'REFUNDS', value: gh(totals.refunds_total) },
        { label: 'NET', value: gh((totals.sales_total || 0) - (totals.refunds_total || 0)) },
      ];
      const boxW = (W - 3 * 8) / 4;
      boxes.forEach((b, i) => {
        const bx = ML + i * (boxW + 8);
        doc.roundedRect(bx, y, boxW, 40, 3).fill('#fdf2e9');
        doc.fontSize(6.5).font('Helvetica-Bold').fillColor('#b34700')
          .text(b.label, bx + 8, y + 8, { width: boxW - 16, lineBreak: false });
        doc.fontSize(11).font('Helvetica-Bold').fillColor('#111111')
          .text(fit(b.value, boxW - 16, 11), bx + 8, y + 20, { width: boxW - 16, lineBreak: false });
        reset();
      });
      y += 54;

      const sectionHeading = (text) => {
        room(28);
        doc.rect(ML, y, W, 18).fill(ORANGE);
        doc.fontSize(8).font('Helvetica-Bold').fillColor('#ffffff')
          .text(text, ML + 8, y + 5.5, { width: W - 16, lineBreak: false });
        reset();
        y += 24;
      };

      // ── Sales, grouped by whoever rang them up ────────────────────────────
      sectionHeading('SALES BY USER');

      if (sellers.length === 0) {
        doc.fontSize(9).font('Helvetica-Oblique').fillColor(LGRAY)
          .text('No sales recorded for this day.', ML, y + 4, { width: W, align: 'center' });
        reset();
        y += 26;
      }

      sellers.forEach((seller) => {
        room(40);
        doc.rect(ML, y, W, 17).fill('#f3f3f3');
        doc.fontSize(8.5).font('Helvetica-Bold').fillColor('#111111')
          .text(fit(seller.username || 'Unknown user', W - 200, 8.5), ML + 8, y + 4.5, { lineBreak: false });
        doc.fontSize(8.5).font('Helvetica-Bold').fillColor('#111111')
          .text(`${seller.count} sale${seller.count === 1 ? '' : 's'}   ${gh(seller.total)}`,
            ML + W - 208, y + 4.5, { width: 200, align: 'right', lineBreak: false });
        reset();
        y += 21;

        seller.sales.forEach((sale) => {
          const itemsLine = (sale.items || [])
            .map((i) => `${i.product_name}${i.quantity > 1 ? ` x${i.quantity}` : ''}`)
            .join(', ');
          const needed = itemsLine ? 24 : 14;
          room(needed);

          doc.fontSize(7.5).font('Helvetica').fillColor('#555555')
            .text(sale.time || '', ML + 8, y, { width: 34, lineBreak: false });
          doc.fontSize(7.5).font('Helvetica-Bold').fillColor('#111111')
            .text(fit(sale.invoice_no || '', 96, 7.5), ML + 44, y, { lineBreak: false });
          doc.fontSize(7.5).font('Helvetica').fillColor('#333333')
            .text(fit(sale.customer_name || 'Walk-in', 150, 7.5), ML + 146, y, { lineBreak: false });
          doc.fontSize(8).font('Helvetica-Bold').fillColor('#111111')
            .text(gh(sale.amount), ML + W - 108, y - 0.5, { width: 100, align: 'right', lineBreak: false });
          reset();
          y += 10;

          if (itemsLine) {
            doc.fontSize(7).font('Helvetica').fillColor(LGRAY)
              .text(fit(itemsLine, W - 60, 7), ML + 44, y, { lineBreak: false });
            reset();
            y += 10;
          }

          doc.moveTo(ML + 8, y + 1).lineTo(ML + W - 8, y + 1)
            .lineWidth(0.3).strokeColor('#eeeeee').stroke();
          reset();
          y += 4;
        });

        y += 6;
      });

      // ── Refunds ───────────────────────────────────────────────────────────
      y += 4;
      sectionHeading('REFUNDS');

      if (refunds.length === 0) {
        doc.fontSize(9).font('Helvetica-Oblique').fillColor(LGRAY)
          .text('No refunds recorded for this day.', ML, y + 4, { width: W, align: 'center' });
        reset();
        y += 26;
      }

      refunds.forEach((r) => {
        const itemsLine = (r.items || [])
          .map((i) => `${i.product_name}${i.quantity > 1 ? ` x${i.quantity}` : ''}`)
          .join(', ');
        room(itemsLine ? 34 : 24);

        doc.fontSize(7.5).font('Helvetica').fillColor('#555555')
          .text(r.time || '', ML + 8, y, { width: 34, lineBreak: false });
        doc.fontSize(7.5).font('Helvetica-Bold').fillColor('#111111')
          .text(fit(r.invoice_ref || '—', 96, 7.5), ML + 44, y, { lineBreak: false });
        doc.fontSize(7.5).font('Helvetica').fillColor('#333333')
          .text(fit(r.customer_name || '', 150, 7.5), ML + 146, y, { lineBreak: false });
        doc.fontSize(8).font('Helvetica-Bold').fillColor('#b3261e')
          .text('-' + gh(r.amount), ML + W - 108, y - 0.5, { width: 100, align: 'right', lineBreak: false });
        reset();
        y += 10;

        // Both names, because a refund is two decisions: asking and allowing.
        doc.fontSize(7).font('Helvetica').fillColor(LGRAY)
          .text(fit(`Refunded by ${r.refunded_by || 'unknown'}`
            + (r.approved_by ? `  ·  approved by ${r.approved_by}` : '  ·  not yet approved')
            + (r.reason ? `  ·  ${r.reason}` : ''), W - 60, 7),
            ML + 44, y, { lineBreak: false });
        reset();
        y += 10;

        if (itemsLine) {
          doc.fontSize(7).font('Helvetica').fillColor(LGRAY)
            .text(fit(itemsLine, W - 60, 7), ML + 44, y, { lineBreak: false });
          reset();
          y += 10;
        }

        doc.moveTo(ML + 8, y + 1).lineTo(ML + W - 8, y + 1)
          .lineWidth(0.3).strokeColor('#eeeeee').stroke();
        reset();
        y += 4;
      });

      // ── What the day came to ──────────────────────────────────────────────
      room(64);
      y += 6;
      doc.roundedRect(ML, y, W, 52, 3).lineWidth(0.8).strokeColor(ORANGE).stroke();
      const line = (label, value, ly, strong, colour) => {
        doc.fontSize(strong ? 9 : 8).font(strong ? 'Helvetica-Bold' : 'Helvetica')
          .fillColor(strong ? '#111111' : '#555555')
          .text(label, ML + 12, ly, { lineBreak: false });
        doc.fontSize(strong ? 10 : 8.5).font('Helvetica-Bold').fillColor(colour || '#111111')
          .text(value, ML + W - 162, ly - 1, { width: 150, align: 'right', lineBreak: false });
        reset();
      };
      line('Total sales for the day', gh(totals.sales_total), y + 10);
      line('Less refunds', '-' + gh(totals.refunds_total), y + 24, false, '#b3261e');
      doc.moveTo(ML + 12, y + 35).lineTo(ML + W - 12, y + 35)
        .lineWidth(0.5).strokeColor('#dddddd').stroke();
      reset();
      line('NET TAKINGS', gh((totals.sales_total || 0) - (totals.refunds_total || 0)), y + 40, true);
      y += 60;

      drawFooter();
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
};


const generateTableReport = async (options = {}) => {
  const logoBuf = await fetchBuf(options.logoUrl || null);
  const columns = options.columns || [];
  const rows = options.rows || [];
  const summary = options.summary || [];

  return new Promise((resolve, reject) => {
    try {
      const landscape = !!options.landscape;
      const doc = new PDFDocument({
        size: 'A4',
        layout: landscape ? 'landscape' : 'portrait',
        margins: { top: 40, bottom: 40, left: 40, right: 40 },
      });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const ML = 40;
      const W = (landscape ? 842 : 595) - ML * 2;
      const PAGE_BOTTOM = landscape ? 595 : 842;
      const ORANGE = '#e86b00';
      const LGRAY = '#777777';

      const company = options.company || {};
      const companyName = company.name || 'DAN & DOR SOLAR COMPANY LIMITED';
      const companyAddress = company.address || 'Bogoso, Western Region';
      const companyPhone = company.phone || '+233 595413632';

      const reset = () => doc.fillColor('#000000').strokeColor('#000000').lineWidth(1);

      const totalWeight = columns.reduce((s, c) => s + (c.weight || 1), 0) || 1;
      const widths = columns.map((c) => ((c.weight || 1) / totalWeight) * W);
      const colX = (i) => ML + widths.slice(0, i).reduce((s, w) => s + w, 0);

      /** Cut to fit rather than wrap — a wrapped cell misaligns the whole row. */
      const fit = (text, width, size) => {
        let s = String(text ?? '');
        doc.fontSize(size);
        if (doc.widthOfString(s) <= width) return s;
        while (s.length > 1 && doc.widthOfString(s + '…') > width) s = s.slice(0, -1);
        return s + '…';
      };

      // Fainter on a sheet meant to be written on — a pencil figure over a
      // strong watermark is hard to read back.
      attachWatermark(doc, logoBuf, {
        width: landscape ? 300 : 330,
        opacity: options.grid ? 0.05 : 0.13,
      });

      const drawHeader = () => {
        let hy = 40;
        if (logoBuf) {
          try { doc.image(logoBuf, ML, hy, { width: 44 }); } catch { /* keep the gap */ }
        }
        doc.fontSize(13).font('Helvetica-Bold').fillColor('#111111')
          .text(companyName, ML + 54, hy + 1, { width: W - 54 });
        doc.fontSize(8).font('Helvetica').fillColor(LGRAY)
          .text([companyAddress, companyPhone && 'Tel: ' + companyPhone].filter(Boolean).join('  |  '),
            ML + 54, hy + 17, { width: W - 54 });
        reset();

        hy += 46;
        doc.moveTo(ML, hy).lineTo(ML + W, hy).lineWidth(1.5).strokeColor(ORANGE).stroke();
        reset();

        hy += 9;
        doc.fontSize(14).font('Helvetica-Bold').fillColor(ORANGE)
          .text(options.title || 'REPORT', ML, hy, { width: W });
        hy += 18;
        if (options.subtitle) {
          doc.fontSize(8.5).font('Helvetica').fillColor('#555555')
            .text(options.subtitle, ML, hy, { width: W });
          hy += 13;
        }
        doc.fontSize(7.5).font('Helvetica').fillColor(LGRAY)
          .text('Generated ' + new Date().toLocaleString('en-GB'), ML, hy, { width: W });
        reset();
        return hy + 18;
      };

      /** The headline figures, boxed above the detail. */
      const drawSummary = (y) => {
        if (summary.length === 0) return y;
        const perRow = Math.min(4, summary.length);
        const boxW = (W - (perRow - 1) * 8) / perRow;
        const lines = Math.ceil(summary.length / perRow);
        summary.forEach((s, i) => {
          const bx = ML + (i % perRow) * (boxW + 8);
          const by = y + Math.floor(i / perRow) * 44;
          doc.roundedRect(bx, by, boxW, 38, 3).fill('#fdf2e9');
          doc.fontSize(6.5).font('Helvetica-Bold').fillColor('#b34700')
            .text(String(s.label).toUpperCase(), bx + 8, by + 7, { width: boxW - 16, lineBreak: false });
          doc.fontSize(11).font('Helvetica-Bold').fillColor('#111111')
            .text(String(s.value), bx + 8, by + 19, { width: boxW - 16, lineBreak: false });
          reset();
        });
        return y + lines * 44 + 8;
      };

      const FOOTER_TOP = PAGE_BOTTOM - 40 - 34;
      const drawFooter = () => {
        doc.moveTo(ML, FOOTER_TOP).lineTo(ML + W, FOOTER_TOP).lineWidth(0.5).strokeColor('#dddddd').stroke();
        reset();
        doc.fontSize(7).font('Helvetica').fillColor(LGRAY)
          .text(options.note || 'This report is generated from the system records and is for internal use.',
            ML, FOOTER_TOP + 8, { width: W, align: 'center' });
        reset();
      };

      const HEAD_H = 22;
      // Taller rows when the sheet is meant to be written on by hand.
      const ROW_H = options.rowHeight || 17;
      // Vertical rules between columns. Without them a hand-written figure
      // drifts into the next column and the sheet is hard to read back.
      const grid = !!options.grid;

      const drawTableHead = (y) => {
        doc.rect(ML, y, W, HEAD_H).fill(ORANGE);
        doc.font('Helvetica-Bold').fillColor('#ffffff');
        columns.forEach((c, i) => {
          doc.fontSize(7).text(fit(c.label, widths[i] - 10, 7), colX(i) + 5, y + 7.5,
            { width: widths[i] - 10, align: c.align || 'left', lineBreak: false });
        });
        reset();
        reset();
        return y + HEAD_H;
      };

      let y = drawTableHead(drawSummary(drawHeader()));
      let tableTop = y;

      const closeTable = () => {
        doc.rect(ML, tableTop, W, y - tableTop).lineWidth(0.6).strokeColor('#dddddd').stroke();
        reset();
      };

      if (rows.length === 0) {
        doc.fontSize(9).font('Helvetica-Oblique').fillColor(LGRAY)
          .text('No records for this period.', ML, y + 12, { width: W, align: 'center' });
        reset();
        y += 34;
      }

      rows.forEach((row, ri) => {
        if (y + ROW_H > FOOTER_TOP - 6) {
          closeTable();
          drawFooter();
          doc.addPage();          // pageAdded redraws the watermark
          // No summary on continuation pages: it describes the whole report,
          // and repeating it reads as a fresh set of totals for that page.
          y = drawTableHead(drawHeader());
          tableTop = y;
        }
        // Zebra striping is for reading, not for writing on: a shaded row
        // under a pencil figure is harder to read back than a plain one.
        if (ri % 2 === 1 && !grid) { doc.rect(ML, y, W, ROW_H).fill('#faf6f2'); reset(); }

        columns.forEach((c, i) => {
          if (grid && i > 0) {
            doc.moveTo(colX(i), y).lineTo(colX(i), y + ROW_H)
              .lineWidth(0.3).strokeColor('#e0e0e0').stroke();
            reset();
          }
          // A column left blank on purpose — somewhere to write the counted
          // figure. Nothing is printed in it.
          if (c.blank) return;

          const raw = c.format ? c.format(row[c.key], row) : row[c.key];
          const ty = y + (ROW_H - 9) / 2;
          doc.fontSize(7.5).font(c.bold ? 'Helvetica-Bold' : 'Helvetica').fillColor('#111111')
            .text(fit(raw ?? '', widths[i] - 10, 7.5), colX(i) + 5, ty,
              { width: widths[i] - 10, align: c.align || 'left', lineBreak: false });
        });

        doc.moveTo(ML, y + ROW_H).lineTo(ML + W, y + ROW_H)
          .lineWidth(0.3).strokeColor('#ebebeb').stroke();
        reset();
        y += ROW_H;
      });

      closeTable();
      drawFooter();
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
};


/**
 * An installment price table (A4) — one row per model.
 *
 * The block-per-package sheet reads well for a handful of solar packages, but
 * a phone catalogue runs to thirty-odd models: a page each would be a
 * thirty-page handout nobody reads, and the compact blocks still run to nine.
 * A table puts the whole range on two sheets, which is what is actually wanted
 * at a counter — the customer points at a row.
 *
 * Every figure is printed as supplied. The deposit, the monthly and the weekly
 * are worked out where the offers are defined, so this only lays them out.
 *
 * @param {Object} options - { logoUrl, company, title, subtitle, packages,
 *   latePercent, note }
 * @returns {Promise<Buffer>}
 */
const generateInstallmentTable = async (options = {}) => {
  const logoBuf = await fetchBuf(options.logoUrl || null);
  const packages = options.packages || [];

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margins: { top: 40, bottom: 40, left: 40, right: 40 } });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const ML = 40;
      const W = 515;
      const ORANGE = '#e86b00';
      const LGRAY = '#777777';
      const PAGE_BOTTOM = 802;

      const company = options.company || {};
      const companyName = company.name || 'DAN & DOR SOLAR COMPANY LIMITED';
      const companyAddress = company.address || 'Bogoso, Western Region';
      const companyPhone = company.phone || '+233 595413632';

      // No "GHC" on every cell — thirty rows of it is noise, and the column
      // headings say the currency once.
      const num = (n) => Number(n || 0).toLocaleString('en-GB', {
        minimumFractionDigits: 0,
        maximumFractionDigits: 2,
      });
      const reset = () => doc.fillColor('#000000').strokeColor('#000000').lineWidth(1);

      const latePercent = options.latePercent ?? 3;
      const months = packages.length && packages.every((p) => p.months === packages[0].months)
        ? packages[0].months : null;
      const weeks = packages.length && packages.every((p) => p.weeks === packages[0].weeks)
        ? packages[0].weeks : null;

      attachWatermark(doc, logoBuf);

      const drawHeader = () => {
        let hy = 40;
        if (logoBuf) {
          try { doc.image(logoBuf, ML, hy, { width: 48 }); } catch { /* keep the gap */ }
        }
        doc.fontSize(14).font('Helvetica-Bold').fillColor('#111111')
          .text(companyName, ML + 58, hy + 2, { width: W - 58 });
        doc.fontSize(8.5).font('Helvetica').fillColor(LGRAY)
          .text([companyAddress, companyPhone && 'Tel: ' + companyPhone].filter(Boolean).join('  |  '),
            ML + 58, hy + 20, { width: W - 58 });
        reset();

        hy += 52;
        doc.moveTo(ML, hy).lineTo(ML + W, hy).lineWidth(1.5).strokeColor(ORANGE).stroke();
        reset();

        hy += 10;
        doc.fontSize(15).font('Helvetica-Bold').fillColor(ORANGE)
          .text(options.title || 'INSTALLMENT PRICE LIST', ML, hy, { width: W });
        hy += 19;
        if (options.subtitle) {
          doc.fontSize(9).font('Helvetica').fillColor('#555555')
            .text(options.subtitle, ML, hy, { width: W });
          hy += 14;
        }
        reset();
        return hy + 12;
      };

      const FOOTER_TOP = PAGE_BOTTOM - 40 - 92;
      const drawFooter = () => {
        doc.moveTo(ML, FOOTER_TOP).lineTo(ML + W, FOOTER_TOP).lineWidth(0.6).strokeColor('#dddddd').stroke();
        reset();

        // The one term that costs the customer money, set apart so it is not
        // skimmed past.
        doc.roundedRect(ML, FOOTER_TOP + 6, W, 30, 3).fill('#fdf2e9');
        const period = months ? months + ' months' : 'agreed payment period';
        doc.fontSize(8.5).font('Helvetica-Bold').fillColor('#b34700')
          .text('If the ' + period + ' pass' + (months ? '' : 'es')
            + ' and payment is not complete, an additional ' + latePercent
            + '% of the total amount is charged for every week thereafter.',
            ML + 8, FOOTER_TOP + 13, { width: W - 16, align: 'center', lineGap: 1 });
        reset();

        doc.fontSize(7.5).font('Helvetica').fillColor(LGRAY)
          .text('Goods remain the property of the Company until the agreed price is paid in full. Prices are subject to change without notice.',
            ML, FOOTER_TOP + 44, { width: W, align: 'center' });

        const sigW = (W - 60) / 2;
        [['MANAGER'], ['FOR THE COMPANY']].forEach(([lbl], i) => {
          const sx = ML + i * (sigW + 60);
          doc.moveTo(sx, FOOTER_TOP + 76).lineTo(sx + sigW, FOOTER_TOP + 76)
            .lineWidth(0.6).strokeColor('#999999').stroke();
          doc.fontSize(7).font('Helvetica-Bold').fillColor(LGRAY)
            .text(lbl, sx, FOOTER_TOP + 80, { width: sigW, align: 'center' });
          reset();
        });
      };

      // Model | Cash | Total | Deposit | Monthly | Weekly
      const COLS = [
        { key: 'name', label: 'MODEL', w: 150, align: 'left' },
        { key: 'cashPrice', label: 'CASH', w: 63, align: 'right' },
        { key: 'total', label: 'TOTAL', w: 63, align: 'right' },
        { key: 'deposit', label: 'DEPOSIT', w: 68, align: 'right' },
        { key: 'monthly', label: months ? `MONTHLY x${months}` : 'MONTHLY', w: 84, align: 'right' },
        { key: 'weekly', label: weeks ? `WEEKLY x${weeks}` : 'WEEKLY', w: 77, align: 'right' },
      ];
      const colX = (i) => ML + COLS.slice(0, i).reduce((s, c) => s + c.w, 0);

      const HEAD_H = 26;
      const ROW_H = 19;

      const drawTableHead = (y) => {
        doc.rect(ML, y, W, HEAD_H).fill(ORANGE);
        doc.fontSize(7.5).font('Helvetica-Bold').fillColor('#ffffff');
        COLS.forEach((c, i) => {
          doc.text(c.label, colX(i) + 6, y + 9, { width: c.w - 12, align: c.align, lineBreak: false });
        });
        reset();
        return y + HEAD_H;
      };

      let y = drawTableHead(drawHeader());
      let tableTop = y;

      const closeTable = () => {
        doc.rect(ML, tableTop, W, y - tableTop).lineWidth(0.7).strokeColor('#dddddd').stroke();
        reset();
      };

      packages.forEach((p, i) => {
        if (y + ROW_H > FOOTER_TOP - 6) {
          closeTable();
          drawFooter();
          doc.addPage();          // pageAdded redraws the watermark
          y = drawTableHead(drawHeader());
          tableTop = y;
        }

        if (i % 2 === 1) { doc.rect(ML, y, W, ROW_H).fill('#faf6f2'); reset(); }

        doc.fontSize(8).font('Helvetica-Bold').fillColor('#111111')
          .text(p.name, colX(0) + 6, y + 5.5, { width: COLS[0].w - 12, lineBreak: false });

        // A dash, not a blank: an empty cash cell reads as a missing figure,
        // where these models genuinely have no cheaper cash price.
        doc.fontSize(8).font('Helvetica').fillColor(p.cashPrice ? '#1a7f37' : '#bbbbbb')
          .text(p.cashPrice ? num(p.cashPrice) : '—',
            colX(1) + 6, y + 5.5, { width: COLS[1].w - 12, align: 'right', lineBreak: false });

        [['total', 2, 'Helvetica-Bold', '#111111'],
         ['deposit', 3, 'Helvetica', '#111111'],
         ['monthly', 4, 'Helvetica-Bold', '#b34700'],
         ['weekly', 5, 'Helvetica-Bold', '#b34700']].forEach(([key, ci, font, colour]) => {
          doc.fontSize(8).font(font).fillColor(colour)
            .text(num(p[key]), colX(ci) + 6, y + 5.5,
              { width: COLS[ci].w - 12, align: 'right', lineBreak: false });
        });

        doc.moveTo(ML, y + ROW_H).lineTo(ML + W, y + ROW_H)
          .lineWidth(0.35).strokeColor('#e8e8e8').stroke();
        reset();
        y += ROW_H;
      });

      closeTable();

      if (options.note) {
        doc.fontSize(8).font('Helvetica-Oblique').fillColor(LGRAY)
          .text(options.note, ML, y + 8, { width: W });
        reset();
      }

      drawFooter();
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
};


/**
 * Acceptance letter for an industrial attachment or internship (A4).
 *
 * Written for a named person and addressed to whoever asked for it — usually a
 * school. Everything but the name is optional: the sentences are assembled
 * from what was supplied, so a letter with only a name still reads properly
 * rather than printing "undefined" or an empty clause.
 *
 * Pronouns follow the title when one is given (Mr → he, Mrs/Ms/Miss → she) and
 * are they/them otherwise, since the shop will not always know and a wrong
 * guess is worse than the neutral form.
 *
 * @param {Object} options - { logoUrl, company, name, title, institution,
 *   programme, kind, startDate, endDate, department, addressee, reference,
 *   date, signatoryName, signatoryRole }
 * @returns {Promise<Buffer>}
 */
const generateAcceptanceLetter = async (options = {}) => {
  const logoBuf = await fetchBuf(options.logoUrl || null);

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margins: { top: 40, bottom: 40, left: 55, right: 55 } });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const ML = 55;
      const W = 485;
      const ORANGE = '#e86b00';
      const LGRAY = '#777777';

      const company = options.company || {};
      const companyName = company.name || 'DAN & DOR SOLAR COMPANY LIMITED';
      const companyAddress = company.address || 'Bogoso, Western Region';
      const companyPhone = company.phone || '+233 595413632';

      const name = String(options.name || '').trim();
      const title = String(options.title || '').trim();
      const fullName = [title, name].filter(Boolean).join(' ');
      const institution = String(options.institution || '').trim();
      const programme = String(options.programme || '').trim();
      const department = String(options.department || '').trim();
      const kind = options.kind === 'internship' ? 'internship' : 'industrial attachment';
      const addressee = String(options.addressee || '').trim();
      const reference = String(options.reference || '').trim();
      const letterDate = String(options.date || new Date().toLocaleDateString('en-GB', {
        day: 'numeric', month: 'long', year: 'numeric',
      })).trim();
      const signatoryName = String(options.signatoryName || '').trim();
      const signatoryRole = String(options.signatoryRole || 'Manager').trim();

      // he/she when the title says so, they/them when it does not.
      const t = title.toLowerCase().replace(/\./g, '');
      const subject = t === 'mr' ? 'he' : ['mrs', 'ms', 'miss', 'madam'].includes(t) ? 'she' : 'they';
      const possessive = subject === 'he' ? 'his' : subject === 'she' ? 'her' : 'their';
      const objectPron = subject === 'he' ? 'him' : subject === 'she' ? 'her' : 'them';
      const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1);

      const reset = () => doc.fillColor('#000000').strokeColor('#000000').lineWidth(1);

      attachWatermark(doc, logoBuf);

      // ── Letterhead ────────────────────────────────────────────────────────
      let y = 42;
      if (logoBuf) {
        try { doc.image(logoBuf, ML, y, { width: 52 }); } catch { /* keep the gap */ }
      }
      doc.fontSize(15).font('Helvetica-Bold').fillColor('#111111')
        .text(companyName, ML + 64, y + 4, { width: W - 64 });
      doc.fontSize(9).font('Helvetica').fillColor(LGRAY)
        .text(companyAddress, ML + 64, y + 24, { width: W - 64 });
      doc.text('Tel: ' + companyPhone, ML + 64, y + 37, { width: W - 64 });
      reset();

      y += 62;
      doc.moveTo(ML, y).lineTo(ML + W, y).lineWidth(1.5).strokeColor(ORANGE).stroke();
      reset();

      // ── Reference and date ────────────────────────────────────────────────
      y += 18;
      if (reference) {
        doc.fontSize(9.5).font('Helvetica').fillColor('#333333')
          .text('Our Ref: ' + reference, ML, y, { width: W / 2 });
      }
      doc.fontSize(9.5).font('Helvetica').fillColor('#333333')
        .text(letterDate, ML + W / 2, y, { width: W / 2, align: 'right' });
      reset();

      // ── Addressee ─────────────────────────────────────────────────────────
      y += 30;
      doc.fontSize(11).font('Helvetica-Bold').fillColor('#111111')
        .text(addressee || 'TO WHOM IT MAY CONCERN', ML, y, { width: W });
      y = doc.y + 20;

      doc.fontSize(11).font('Helvetica').fillColor('#111111').text('Dear Sir/Madam,', ML, y);
      y = doc.y + 16;

      // ── Subject line ──────────────────────────────────────────────────────
      const subjectLine = 'RE: ACCEPTANCE FOR ' + (kind === 'internship' ? 'INTERNSHIP' : 'INDUSTRIAL ATTACHMENT')
        + (name ? ' — ' + name.toUpperCase() : '');
      doc.fontSize(11).font('Helvetica-Bold').fillColor('#111111')
        .text(subjectLine, ML, y, { width: W, underline: true });
      y = doc.y + 18;

      // ── Body ──────────────────────────────────────────────────────────────
      const who = fullName || 'the applicant';
      const fromSchool = institution ? ' of ' + institution : '';
      const studying = programme ? ', offering ' + programme + ',' : '';

      const paragraphs = [];

      paragraphs.push(
        // 'has', not 'have': the subject of this sentence is the person's
        // name, which is singular even where the pronoun later is they.
        `We write to confirm that ${who}${fromSchool}${studying} has been accepted to undertake `
        + `${possessive} ${kind} with ${companyName}.`
      );

      if (options.startDate && options.endDate) {
        paragraphs.push(
          `The ${kind} is scheduled to run from ${options.startDate} to ${options.endDate}.`
          + (department ? ` ${cap(subject)} will be attached to our ${department} unit.` : '')
        );
      } else if (department) {
        paragraphs.push(`${cap(subject)} will be attached to our ${department} unit.`);
      }

      paragraphs.push(
        `${cap(subject)} will work under the supervision of our staff, and we shall provide the guidance and `
        + `practical exposure needed to meet the requirements of the programme. We will also report on `
        + `${possessive} conduct and performance at the end of the period should the institution require it.`
      );

      paragraphs.push(
        `We are pleased to receive ${objectPron} and trust that the period spent with us will be of `
        + `benefit to ${possessive} training.`
      );

      paragraphs.push('Thank you.');

      doc.fontSize(11).font('Helvetica').fillColor('#111111');
      paragraphs.forEach((para) => {
        doc.text(para, ML, y, { width: W, align: 'justify', lineGap: 3 });
        y = doc.y + 14;
      });

      // ── Signature ─────────────────────────────────────────────────────────
      y += 10;
      doc.fontSize(11).font('Helvetica').fillColor('#111111').text('Yours faithfully,', ML, y);
      y = doc.y + 46;

      doc.moveTo(ML, y).lineTo(ML + 220, y).lineWidth(0.7).strokeColor('#888888').stroke();
      reset();
      if (signatoryName) {
        doc.fontSize(11).font('Helvetica-Bold').fillColor('#111111')
          .text(signatoryName, ML, y + 6, { width: 220 });
        doc.fontSize(9.5).font('Helvetica').fillColor(LGRAY)
          .text(signatoryRole, ML, y + 20, { width: 220 });
      } else {
        doc.fontSize(9.5).font('Helvetica-Bold').fillColor(LGRAY)
          .text(signatoryRole.toUpperCase(), ML, y + 6, { width: 220 });
        doc.fontSize(8.5).font('Helvetica').fillColor(LGRAY)
          .text('Name, signature and company stamp', ML, y + 19, { width: 220 });
      }
      reset();

      // ── Footer ────────────────────────────────────────────────────────────
      const fy = 802 - 40 - 28;
      doc.moveTo(ML, fy).lineTo(ML + W, fy).lineWidth(0.6).strokeColor('#dddddd').stroke();
      doc.fontSize(8).font('Helvetica').fillColor(LGRAY)
        .text(companyName + '  |  ' + companyAddress + '  |  Tel: ' + companyPhone,
          ML, fy + 8, { width: W, align: 'center' });
      reset();

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
};

/**
 * Letter confirming an attachment or internship has been completed (A4).
 *
 * The other side of the acceptance letter: that one says a person is coming,
 * this one says they came, for how long, and how they did. Schools ask for it
 * on headed paper, so it is a letter rather than a certificate.
 *
 * Everything but the name is optional, and the sentences are assembled from
 * what was given — a letter written with only a name still reads properly.
 *
 * @param {Object} options - { logoUrl, company, name, title, institution,
 *   programme, kind, startDate, endDate, department, addressee, reference,
 *   date, conduct, remarks, signatoryName, signatoryRole }
 * @returns {Promise<Buffer>}
 */
const generateCompletionLetter = async (options = {}) => {
  const logoBuf = await fetchBuf(options.logoUrl || null);

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margins: { top: 40, bottom: 40, left: 55, right: 55 } });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const ML = 55;
      const W = 485;
      const ORANGE = '#e86b00';
      const LGRAY = '#777777';

      const company = options.company || {};
      const companyName = company.name || 'DAN & DOR SOLAR COMPANY LIMITED';
      const companyAddress = company.address || 'Bogoso, Western Region';
      const companyPhone = company.phone || '+233 595413632';

      const name = String(options.name || '').trim();
      const title = String(options.title || '').trim();
      const fullName = [title, name].filter(Boolean).join(' ');
      const institution = String(options.institution || '').trim();
      const programme = String(options.programme || '').trim();
      const department = String(options.department || '').trim();
      const kind = options.kind === 'internship' ? 'internship' : 'industrial attachment';
      const addressee = String(options.addressee || '').trim();
      const reference = String(options.reference || '').trim();
      const conduct = String(options.conduct || '').trim();
      const remarks = String(options.remarks || '').trim();
      const letterDate = String(options.date || new Date().toLocaleDateString('en-GB', {
        day: 'numeric', month: 'long', year: 'numeric',
      })).trim();
      const signatoryName = String(options.signatoryName || '').trim();
      const signatoryRole = String(options.signatoryRole || 'Manager').trim();

      const t = title.toLowerCase().replace(/\./g, '');
      const subject = t === 'mr' ? 'he' : ['mrs', 'ms', 'miss', 'madam'].includes(t) ? 'she' : 'they';
      const possessive = subject === 'he' ? 'his' : subject === 'she' ? 'her' : 'their';
      const objectPron = subject === 'he' ? 'him' : subject === 'she' ? 'her' : 'them';
      // they/them takes a plural verb where he/she takes a singular one. This
      // applies only where the PRONOUN is the subject — where the person's
      // name is, the verb stays singular however they are referred to later.
      const wasWere = subject === 'they' ? 'were' : 'was';
      const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1);

      const reset = () => doc.fillColor('#000000').strokeColor('#000000').lineWidth(1);

      attachWatermark(doc, logoBuf);

      let y = 42;
      if (logoBuf) {
        try { doc.image(logoBuf, ML, y, { width: 52 }); } catch { /* keep the gap */ }
      }
      doc.fontSize(15).font('Helvetica-Bold').fillColor('#111111')
        .text(companyName, ML + 64, y + 4, { width: W - 64 });
      doc.fontSize(9).font('Helvetica').fillColor(LGRAY)
        .text(companyAddress, ML + 64, y + 24, { width: W - 64 });
      doc.text('Tel: ' + companyPhone, ML + 64, y + 37, { width: W - 64 });
      reset();

      y += 62;
      doc.moveTo(ML, y).lineTo(ML + W, y).lineWidth(1.5).strokeColor(ORANGE).stroke();
      reset();

      y += 18;
      if (reference) {
        doc.fontSize(9.5).font('Helvetica').fillColor('#333333')
          .text('Our Ref: ' + reference, ML, y, { width: W / 2 });
      }
      doc.fontSize(9.5).font('Helvetica').fillColor('#333333')
        .text(letterDate, ML + W / 2, y, { width: W / 2, align: 'right' });
      reset();

      y += 30;
      doc.fontSize(11).font('Helvetica-Bold').fillColor('#111111')
        .text(addressee || 'TO WHOM IT MAY CONCERN', ML, y, { width: W });
      y = doc.y + 20;

      doc.fontSize(11).font('Helvetica').fillColor('#111111').text('Dear Sir/Madam,', ML, y);
      y = doc.y + 16;

      const subjectLine = 'RE: COMPLETION OF ' + (kind === 'internship' ? 'INTERNSHIP' : 'INDUSTRIAL ATTACHMENT')
        + (name ? ' — ' + name.toUpperCase() : '');
      doc.fontSize(11).font('Helvetica-Bold').fillColor('#111111')
        .text(subjectLine, ML, y, { width: W, underline: true });
      y = doc.y + 18;

      const who = fullName || 'the bearer';
      const fromSchool = institution ? ' of ' + institution : '';
      const studying = programme ? ', offering ' + programme + ',' : '';
      const period = options.startDate && options.endDate
        ? ` from ${options.startDate} to ${options.endDate}`
        : '';

      const paragraphs = [];

      paragraphs.push(
        // 'has', not 'have': the subject here is the name, which is singular.
        `This is to certify that ${who}${fromSchool}${studying} has successfully completed `
        + `${possessive} ${kind} with ${companyName}${period}.`
      );

      paragraphs.push(
        (department
          ? `${cap(subject)} ${wasWere} attached to our ${department} unit, where ${subject} `
          : `During the period ${subject} `)
        + `${wasWere} taken through the practical work of the company and given the guidance `
        + `required by the programme.`
      );

      if (conduct) {
        paragraphs.push(`${cap(subject)} ${wasWere} found to be ${conduct} throughout the period.`);
      }
      if (remarks) paragraphs.push(remarks);

      paragraphs.push(
        `We wish ${objectPron} every success in ${possessive} studies and in ${possessive} future career.`
      );

      paragraphs.push('Thank you.');

      doc.fontSize(11).font('Helvetica').fillColor('#111111');
      paragraphs.forEach((para) => {
        doc.text(para, ML, y, { width: W, align: 'justify', lineGap: 3 });
        y = doc.y + 14;
      });

      y += 10;
      doc.fontSize(11).font('Helvetica').fillColor('#111111').text('Yours faithfully,', ML, y);
      y = doc.y + 46;

      doc.moveTo(ML, y).lineTo(ML + 220, y).lineWidth(0.7).strokeColor('#888888').stroke();
      reset();
      if (signatoryName) {
        doc.fontSize(11).font('Helvetica-Bold').fillColor('#111111')
          .text(signatoryName, ML, y + 6, { width: 220 });
        doc.fontSize(9.5).font('Helvetica').fillColor(LGRAY)
          .text(signatoryRole, ML, y + 20, { width: 220 });
      } else {
        doc.fontSize(9.5).font('Helvetica-Bold').fillColor(LGRAY)
          .text(signatoryRole.toUpperCase(), ML, y + 6, { width: 220 });
        doc.fontSize(8.5).font('Helvetica').fillColor(LGRAY)
          .text('Name, signature and company stamp', ML, y + 19, { width: 220 });
      }
      reset();

      const fy = 802 - 40 - 28;
      doc.moveTo(ML, fy).lineTo(ML + W, fy).lineWidth(0.6).strokeColor('#dddddd').stroke();
      doc.fontSize(8).font('Helvetica').fillColor(LGRAY)
        .text(companyName + '  |  ' + companyAddress + '  |  Tel: ' + companyPhone,
          ML, fy + 8, { width: W, align: 'center' });
      reset();

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
};


/**
 * Certificate of internship or industrial attachment (A4 landscape).
 *
 * The thing the student frames, as opposed to the letter the school files.
 * Landscape with a ruled border, the name large in the middle, and two
 * signature lines at the foot.
 *
 * @param {Object} options - { logoUrl, company, name, title, institution,
 *   programme, kind, startDate, endDate, department, certificateNo, date,
 *   signatoryName, signatoryRole, secondSignatoryName, secondSignatoryRole }
 * @returns {Promise<Buffer>}
 */
const generateInternshipCertificate = async (options = {}) => {
  const logoBuf = await fetchBuf(options.logoUrl || null);

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: 'A4', layout: 'landscape',
        margins: { top: 30, bottom: 30, left: 30, right: 30 },
      });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const PW = 842;
      const PH = 595;
      const ORANGE = '#e86b00';
      const LGRAY = '#777777';

      const company = options.company || {};
      const companyName = company.name || 'DAN & DOR SOLAR COMPANY LIMITED';
      const companyAddress = company.address || 'Bogoso, Western Region';
      const companyPhone = company.phone || '+233 595413632';

      const name = String(options.name || '').trim();
      const title = String(options.title || '').trim();
      const fullName = [title, name].filter(Boolean).join(' ');
      const institution = String(options.institution || '').trim();
      const programme = String(options.programme || '').trim();
      const department = String(options.department || '').trim();
      const kind = options.kind === 'internship' ? 'Internship' : 'Industrial Attachment';
      const certificateNo = String(options.certificateNo || '').trim();
      const awardDate = String(options.date || new Date().toLocaleDateString('en-GB', {
        day: 'numeric', month: 'long', year: 'numeric',
      })).trim();

      const reset = () => doc.fillColor('#000000').strokeColor('#000000').lineWidth(1);

      // A very faint watermark: this one is looked at, not read through.
      attachWatermark(doc, logoBuf, { width: 260, opacity: 0.05 });

      // ── Border ────────────────────────────────────────────────────────────
      doc.rect(24, 24, PW - 48, PH - 48).lineWidth(2.5).strokeColor(ORANGE).stroke();
      doc.rect(32, 32, PW - 64, PH - 64).lineWidth(0.7).strokeColor('#e0b48a').stroke();
      reset();

      let y = 52;
      if (logoBuf) {
        try { doc.image(logoBuf, (PW - 54) / 2, y, { width: 54 }); y += 60; }
        catch { y += 6; }
      }

      doc.fontSize(15).font('Helvetica-Bold').fillColor('#111111')
        .text(companyName, 60, y, { width: PW - 120, align: 'center' });
      y = doc.y + 2;
      doc.fontSize(8.5).font('Helvetica').fillColor(LGRAY)
        .text(companyAddress + '  |  Tel: ' + companyPhone, 60, y, { width: PW - 120, align: 'center' });
      reset();

      y = doc.y + 22;
      doc.fontSize(26).font('Helvetica-Bold').fillColor(ORANGE)
        .text('CERTIFICATE OF ' + kind.toUpperCase(), 60, y, {
          width: PW - 120, align: 'center', characterSpacing: 1.5,
        });
      reset();

      y = doc.y + 18;
      doc.fontSize(11).font('Helvetica').fillColor('#444444')
        .text('This is to certify that', 60, y, { width: PW - 120, align: 'center' });

      // ── The name, which is what the certificate is for ────────────────────
      y = doc.y + 12;
      doc.fontSize(28).font('Helvetica-Bold').fillColor('#111111')
        .text(fullName || '________________________', 60, y, { width: PW - 120, align: 'center' });
      y = doc.y + 6;
      doc.moveTo(PW / 2 - 190, y).lineTo(PW / 2 + 190, y)
        .lineWidth(0.8).strokeColor('#cccccc').stroke();
      reset();

      // ── The sentence, assembled from what was given ───────────────────────
      const bits = [];
      if (institution) bits.push('of ' + institution);
      if (programme) bits.push('offering ' + programme);
      const fromLine = bits.join(', ');

      y += 16;
      if (fromLine) {
        doc.fontSize(11).font('Helvetica-Oblique').fillColor('#555555')
          .text(fromLine, 60, y, { width: PW - 120, align: 'center' });
        y = doc.y + 8;
      }

      const period = options.startDate && options.endDate
        ? ` from ${options.startDate} to ${options.endDate}`
        : '';
      const where = department ? ` in our ${department} unit` : '';

      doc.fontSize(12).font('Helvetica').fillColor('#222222')
        .text(`has successfully completed ${kind.toLowerCase()}${where} with ${companyName}${period}.`,
          100, y, { width: PW - 200, align: 'center', lineGap: 3 });
      reset();

      // ── Signatures, pinned to the foot rather than following the text ─────
      const sy = PH - 118;
      const sigW = 200;
      const sigs = [
        { name: options.signatoryName, role: options.signatoryRole || 'Manager' },
        { name: options.secondSignatoryName, role: options.secondSignatoryRole || 'For the Company' },
      ];
      sigs.forEach((sig, i) => {
        const sx = i === 0 ? 110 : PW - 110 - sigW;
        doc.moveTo(sx, sy).lineTo(sx + sigW, sy).lineWidth(0.7).strokeColor('#888888').stroke();
        reset();
        if (sig.name) {
          doc.fontSize(10.5).font('Helvetica-Bold').fillColor('#111111')
            .text(String(sig.name), sx, sy + 6, { width: sigW, align: 'center' });
          doc.fontSize(8.5).font('Helvetica').fillColor(LGRAY)
            .text(sig.role, sx, sy + 20, { width: sigW, align: 'center' });
        } else {
          doc.fontSize(8.5).font('Helvetica-Bold').fillColor(LGRAY)
            .text(String(sig.role).toUpperCase(), sx, sy + 6, { width: sigW, align: 'center' });
        }
        reset();
      });

      // Date in the middle, between the two signatures.
      doc.fontSize(9).font('Helvetica').fillColor('#444444')
        .text('Issued on ' + awardDate, PW / 2 - 110, sy + 6, { width: 220, align: 'center' });
      if (certificateNo) {
        doc.fontSize(8).font('Helvetica').fillColor(LGRAY)
          .text('Certificate No: ' + certificateNo, PW / 2 - 110, sy + 20, { width: 220, align: 'center' });
      }
      reset();

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
};


/**
 * Draw an EAN-13's bars.
 *
 * Shared by the product sheet and the staff badges so there is one piece of
 * code deciding how wide a bar is. Two copies would drift, and a barcode that
 * drifts is one a scanner stops reading.
 */
const drawEan13 = (doc, bits, x, y, { unit = 0.95, height = 50 } = {}) => {
  doc.fillColor('#000000');
  let run = 0;
  for (let i = 0; i <= bits.length; i += 1) {
    if (bits[i] === '1') { run += 1; continue; }
    if (run > 0) {
      // Guard bars run a little longer, as printed barcodes do.
      const guard = (i - run) < 3 || (i > 45 && i - run < 50) || i > 92;
      doc.rect(x + (i - run) * unit, y, run * unit, height + (guard ? 5 : 0)).fill();
    }
    run = 0;
  }
  doc.fillColor('#000000').strokeColor('#000000').lineWidth(1);
};

/**
 * A code's bars, or null when it is not a drawable EAN-13.
 *
 * Callers that already hold the modules pass them straight to drawEan13; this
 * is for the ones holding only the code — a receipt, which carries its
 * barcode as a string on the sale.
 */
const modulesFor = (code) => {
  if (!code) return null;
  try {
    const bits = modules(code);
    return bits && bits.length ? bits : null;
  } catch {
    return null;
  }
};

/** The width a code will occupy at a given bar unit. */
const ean13Width = (bits, unit = 0.95) => bits.length * unit;

/**
 * Staff badge cards, to cut out and hand over.
 *
 * Two to a row, six to a page, each with the person's name, their role and
 * the barcode they scan to sign in. The number is printed under the bars so
 * a card that will not scan can still be typed, and so a worn card can be
 * replaced without going back to the system to look it up.
 */
const generateBadgeCards = async (options = {}) => {
  const logoBuf = await fetchBuf(options.logoUrl || null);
  const staff = options.staff || [];

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margins: { top: 36, bottom: 36, left: 36, right: 36 } });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const ML = 36;
      const W = 523;
      const PAGE_BOTTOM = 800;
      const GRAY = '#777777';
      const ORANGE = '#e86b00';

      const company = options.company || {};
      const companyName = company.name || 'DAN & DOR SOLAR COMPANY LIMITED';

      const reset = () => doc.fillColor('#000000').strokeColor('#000000').lineWidth(1);

      // Card proportions close to a credit card, so they fit a lanyard sleeve.
      const COLS = 2;
      const CARD_W = W / COLS - 8;
      const CARD_H = 150;
      const BAR_UNIT = 0.92;
      const BAR_H = 44;

      const header = () => {
        doc.fillColor('#000000').font('Helvetica-Bold').fontSize(11)
          .text(`${companyName} — staff badges`, ML, 36);
        doc.font('Helvetica').fontSize(8).fillColor(GRAY)
          .text('Cut along the lines. One card per person — never shared.', ML, 52);
        reset();
        return 74;
      };

      let y = header();

      staff.forEach((person, idx) => {
        const col = idx % COLS;
        if (col === 0 && idx > 0) {
          y += CARD_H + 10;
          if (y + CARD_H > PAGE_BOTTOM) { doc.addPage(); y = header(); }
        }
        const x = ML + col * (CARD_W + 16);

        doc.roundedRect(x, y, CARD_W, CARD_H, 8).lineWidth(0.8).strokeColor('#bbbbbb').stroke();
        reset();

        let ty = y + 12;
        if (logoBuf) {
          try { doc.image(logoBuf, x + 12, ty, { width: 26 }); } catch { /* keep the gap */ }
        }
        doc.font('Helvetica-Bold').fontSize(7).fillColor(ORANGE)
          .text(companyName.slice(0, 34), x + (logoBuf ? 44 : 12), ty + 4, {
            width: CARD_W - (logoBuf ? 56 : 24), lineBreak: false, ellipsis: true,
          });

        ty += 30;
        doc.font('Helvetica-Bold').fontSize(13).fillColor('#000000')
          .text(String(person.username || '').slice(0, 22), x + 12, ty, {
            width: CARD_W - 24, lineBreak: false, ellipsis: true,
          });
        doc.font('Helvetica').fontSize(8).fillColor(GRAY)
          .text(person.role || '', x + 12, ty + 17);

        const bits = person.bits;
        if (bits) {
          const barW = ean13Width(bits, BAR_UNIT);
          drawEan13(doc, bits, x + (CARD_W - barW) / 2, ty + 32, { unit: BAR_UNIT, height: BAR_H });
          doc.font('Courier').fontSize(8).fillColor('#000000')
            .text(person.badge_code, x + 12, ty + 32 + BAR_H + 8, {
              width: CARD_W - 24, align: 'center',
            });
        } else {
          doc.font('Courier').fontSize(9).fillColor('#000000')
            .text(person.badge_code || 'no badge', x + 12, ty + 50, {
              width: CARD_W - 24, align: 'center',
            });
        }

        // What this particular card is worth, said on the card. An owner's
        // card identifies them and opens nothing, and printing "scan to sign
        // in" on it would be a standing invitation to try.
        const footer = person.login_allowed === false
          ? 'Identification only — sign in with your password'
          : (person.needs_pin ? 'Scan, then enter your 4-digit code' : '');
        if (footer) {
          doc.font('Helvetica-Bold').fontSize(6.5).fillColor(GRAY)
            .text(footer, x + 12, y + CARD_H - 16, {
              width: CARD_W - 24, align: 'center',
            });
        }
        reset();
      });

      if (staff.length === 0) {
        doc.font('Helvetica').fontSize(10).fillColor(GRAY)
          .text('Nobody has a badge yet. Issue one from the Users page.', ML, y);
      }

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
};

/**
 * A sheet of every product and its barcode, drawn so it can be scanned.
 *
 * The point is to cut them up and stick them on stock that came without a
 * label, so the code is drawn at a size a cheap scanner reads: bars a third
 * of a millimetre wide and about 18mm tall. Below the minimum and a laser
 * scanner starts missing reads, which is the one failure that makes the
 * whole exercise pointless.
 *
 * Products whose code cannot be drawn as an EAN-13 still appear, with the
 * number printed as text — better than a picture of a barcode that scans as
 * nothing. Products with no code at all are listed at the end, because that
 * list is what tells the shop what is left to do.
 */
const generateBarcodeSheet = async (options = {}) => {
  const logoBuf = await fetchBuf(options.logoUrl || null);
  const items = options.items || [];
  const missing = options.missing || [];

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margins: { top: 36, bottom: 36, left: 36, right: 36 } });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const ML = 36;
      const W = 523;
      const PAGE_BOTTOM = 806;
      const LGRAY = '#777777';

      const company = options.company || {};
      const companyName = company.name || 'DAN & DOR SOLAR COMPANY LIMITED';

      // No watermark on this one. Everything else the shop prints is a
      // document a person reads; this is read by a machine, and anything
      // crossing the bars is something the scanner has to see past.
      const reset = () => doc.fillColor('#000000').strokeColor('#000000').lineWidth(1);

      // Three labels across the page.
      const COLS = 3;
      const CELL_W = W / COLS;
      const CELL_H = 96;
      const BAR_UNIT = 0.95;   // points per module — about 0.33mm
      const BAR_H = 50;

      const drawBars = (bits, x, y) =>
        drawEan13(doc, bits, x, y, { unit: BAR_UNIT, height: BAR_H });

      let page = 0;
      const header = () => {
        page += 1;
        let hy = 36;
        if (logoBuf) {
          try { doc.image(logoBuf, ML, hy, { width: 38 }); } catch { /* keep the gap */ }
        }
        doc.fillColor('#000000').font('Helvetica-Bold').fontSize(12)
          .text(companyName, logoBuf ? ML + 48 : ML, hy + 2);
        // Said by the caller when the sheet is not simply "everything": a
        // run of forty labels for one product is forty labels, not forty
        // products, and a header that says otherwise is just wrong.
        const subtitle = options.subtitle
          || `Product barcodes · ${items.length} product${items.length === 1 ? '' : 's'}`;
        doc.font('Helvetica').fontSize(8).fillColor(LGRAY)
          .text(`${subtitle} · ${new Date().toLocaleDateString('en-GB')}`,
            logoBuf ? ML + 48 : ML, hy + 18);
        reset();
        return 78;
      };

      let y = header();

      items.forEach((item, idx) => {
        const col = idx % COLS;
        if (col === 0 && idx > 0) {
          y += CELL_H;
          if (y + CELL_H > PAGE_BOTTOM) { doc.addPage(); y = header(); }
        }
        const x = ML + col * CELL_W;

        // The name, cut to one line so every label is the same height.
        doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#000000')
          .text(String(item.name || '').slice(0, 34), x, y, {
            width: CELL_W - 10, height: 10, ellipsis: true, lineBreak: false,
          });

        const bits = item.bits;
        if (bits) {
          const barW = bits.length * BAR_UNIT;
          drawBars(bits, x + (CELL_W - 10 - barW) / 2, y + 12);
          doc.font('Courier').fontSize(8).fillColor('#000000')
            .text(item.barcode, x, y + 12 + BAR_H + 7, { width: CELL_W - 10, align: 'center' });
        } else {
          doc.font('Courier').fontSize(9).fillColor('#000000')
            .text(item.barcode, x, y + 34, { width: CELL_W - 10, align: 'center' });
          doc.font('Helvetica').fontSize(6.5).fillColor(LGRAY)
            .text('not an EAN-13 — cannot be drawn', x, y + 48, {
              width: CELL_W - 10, align: 'center',
            });
        }
        reset();
      });

      if (items.length > 0) y += CELL_H;

      // What is still to do.
      if (missing.length > 0) {
        if (y + 60 > PAGE_BOTTOM) { doc.addPage(); y = header(); }
        doc.font('Helvetica-Bold').fontSize(10).fillColor('#000000')
          .text(`${missing.length} product${missing.length === 1 ? '' : 's'} with no barcode yet`, ML, y);
        y += 16;
        doc.font('Helvetica').fontSize(8).fillColor('#333333');
        missing.forEach((name) => {
          if (y + 12 > PAGE_BOTTOM) { doc.addPage(); y = header(); doc.font('Helvetica').fontSize(8); }
          doc.text(`\u2022 ${name}`, ML, y, { width: W });
          y += 11;
        });
      }

      if (items.length === 0 && missing.length === 0) {
        doc.font('Helvetica').fontSize(10).fillColor(LGRAY)
          .text('No products.', ML, y);
      }

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
};


/**
 * Generate a Product Exchange Note for a credit agreement — A4, one page.
 *
 * The customer is handing back goods that are named, by serial number, on an
 * agreement they and a guarantor signed. From the moment they walk out with
 * something else, that signed paper describes an item they no longer hold.
 * This is what closes that gap: it names both items, says what each was
 * valued at, shows the balance before and after, and is signed by both sides.
 *
 * Deliberately one page and deliberately not a new agreement. Nothing about
 * the customer, the guarantor or the payments has changed, and reprinting all
 * of that would invite a second signature on terms nobody renegotiated.
 *
 * Two copies print on the one sheet, split by a cut line — one for the
 * customer, one for the shop's file. A note only we hold settles nothing.
 *
 * @param {Object} agreement - the credit agreement (plain object)
 * @param {Object} exchange - the exchange entry being printed
 * @param {Object} options - { logoUrl, company }
 * @returns {Promise<Buffer>}
 */
const generateExchangeNote = async (agreement = {}, exchange = {}, options = {}) => {
  const logoBuf = await fetchBuf(options.logoUrl || null);

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margins: { top: 36, bottom: 36, left: 50, right: 50 }, autoFirstPage: true });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const ML = 50;
      const W = 495;
      const ORANGE = '#e86b00';
      const LGRAY = '#777777';

      const company = options.company || {};
      const companyName = company.name || 'DAN & DOR SOLAR COMPANY LIMITED';
      const companyAddress = company.address || 'Bogoso, Western Region';
      const companyPhone = company.phone || '+233 595413632';

      const gh = (n) => 'GHC' + (Number(n) || 0).toFixed(2);
      const dateStr = (d) => (d ? new Date(d).toLocaleDateString('en-GH') : '—');

      const reset = () => doc.fillColor('#000000').strokeColor('#000000').lineWidth(1);

      const sectionTitle = (text, y) => {
        doc.fontSize(8.5).font('Helvetica-Bold').fillColor(ORANGE).text(text, ML, y, { width: W });
        doc.moveTo(ML, y + 11).lineTo(ML + W, y + 11).lineWidth(0.8).strokeColor(ORANGE).stroke();
        reset();
        return y + 15;
      };

      const field = (label, value, x, y, width) => {
        doc.fontSize(6).font('Helvetica-Bold').fillColor(LGRAY).text(label, x, y, { width, lineBreak: false });
        doc.fontSize(8).font('Helvetica').fillColor('#111111')
          .text(String(value || '—'), x, y + 8, { width, lineBreak: false, ellipsis: true });
        doc.moveTo(x, y + 18).lineTo(x + width, y + 18).lineWidth(0.3).strokeColor('#cccccc').stroke();
        reset();
      };

      attachWatermark(doc, logoBuf);

      /** One complete note. Drawn twice on the sheet. */
      const drawNote = (top, copyLabel) => {
        let y = top;

        doc.fontSize(10.5).font('Helvetica-Bold').fillColor('#111111')
          .text(companyName, ML, y, { width: W, align: 'center', lineBreak: false });
        doc.fontSize(7).font('Helvetica').fillColor(LGRAY)
          .text(`${companyAddress}  |  Tel: ${companyPhone}`, ML, y + 13, { width: W, align: 'center', lineBreak: false });
        doc.fontSize(9.5).font('Helvetica-Bold').fillColor(ORANGE)
          .text('PRODUCT EXCHANGE NOTE', ML, y + 25, { width: W, align: 'center', lineBreak: false });
        doc.fontSize(6.5).font('Helvetica').fillColor(LGRAY)
          .text(copyLabel, ML, y + 37, { width: W, align: 'center', lineBreak: false });
        reset();
        y += 48;

        doc.moveTo(ML, y).lineTo(ML + W, y).lineWidth(1.2).strokeColor(ORANGE).stroke();
        reset();
        y += 8;

        // ── Who, and against which agreement ────────────────────────────────
        const c3 = (W - 8) / 3;
        field('Exchange No.', exchange.reference, ML, y, c3 - 4);
        field('Date', dateStr(exchange.exchanged_on), ML + c3, y, c3 - 4);
        field('Agreement Date', dateStr(agreement.start_date), ML + c3 * 2, y, c3 - 4);
        y += 24;
        field('Customer', agreement.customer_name, ML, y, c3 - 4);
        field('Phone', agreement.customer_phone, ML + c3, y, c3 - 4);
        field('ID Number', agreement.id_number, ML + c3 * 2, y, c3 - 4);
        y += 28;

        // ── The swap itself, side by side so it reads at a glance ───────────
        y = sectionTitle('THE EXCHANGE', y);
        const half = (W - 10) / 2;
        const boxH = 60;

        const itemBox = (x, heading, desc, serial, value, extraLabel, extra) => {
          doc.rect(x, y, half, boxH).lineWidth(0.8).strokeColor('#cccccc').stroke();
          doc.rect(x, y, half, 13).fillColor('#f4f4f4').fill();
          doc.fontSize(7).font('Helvetica-Bold').fillColor('#333333')
            .text(heading, x + 5, y + 4, { width: half - 10, lineBreak: false });
          reset();
          doc.fontSize(8.5).font('Helvetica-Bold').fillColor('#111111')
            .text(String(desc || '—'), x + 5, y + 16, { width: half - 10, height: 20, ellipsis: true });
          doc.fontSize(6.5).font('Helvetica').fillColor(LGRAY)
            .text(`Serial: ${serial || '—'}`, x + 5, y + 34, { width: half - 10, lineBreak: false });
          if (extraLabel) {
            doc.fontSize(6.5).font('Helvetica').fillColor(LGRAY)
              .text(`${extraLabel}: ${extra || '—'}`, x + 5, y + 42, { width: half - 10, lineBreak: false });
          }
          doc.fontSize(10).font('Helvetica-Bold').fillColor(ORANGE)
            .text(gh(value), x + 5, y + boxH - 16, { width: half - 10, align: 'right', lineBreak: false });
          reset();
        };

        itemBox(ML, 'RETURNED BY CUSTOMER', exchange.returned_description,
          exchange.returned_serial, exchange.returned_value, 'Condition', exchange.returned_condition);
        itemBox(ML + half + 10, 'GIVEN TO CUSTOMER', exchange.replacement_description,
          exchange.replacement_serial, exchange.replacement_value, 'Type', exchange.replacement_type);

        // An arrow between the two, so nobody has to work out which way round.
        const midY = y + boxH / 2;
        doc.fontSize(14).font('Helvetica-Bold').fillColor(ORANGE)
          .text('>', ML + half, midY - 9, { width: 10, align: 'center', lineBreak: false });
        reset();
        y += boxH + 10;

        if (exchange.reason) {
          doc.fontSize(6.5).font('Helvetica-Bold').fillColor(LGRAY)
            .text('Reason', ML, y, { lineBreak: false });
          doc.fontSize(7.5).font('Helvetica').fillColor('#222222')
            .text(String(exchange.reason), ML + 38, y, { width: W - 38, height: 18, ellipsis: true });
          reset();
          y += 14;
        }

        // ── The money, as two separate debts ────────────────────────────────
        //
        // The old debt and the new one are kept apart on purpose. A single
        // blended figure gives the customer no way to check the shop's
        // arithmetic, and the question at the counter is always the same:
        // what did I owe before, and what do I owe now?
        const owing = Number(exchange.credit_due) > 0;
        const diff = Number(exchange.difference) || 0;

        const moneyRow = (label, value, ry, { bold = false, shade = false, negative = false } = {}) => {
          if (shade) { doc.rect(ML, ry, W, 12).fillColor('#fafafa').fill(); reset(); }
          doc.fontSize(8).font('Helvetica').fillColor('#333333')
            .text(label, ML + 6, ry + 3.5, { width: W - 120, lineBreak: false });
          doc.fontSize(8).font(bold ? 'Helvetica-Bold' : 'Helvetica').fillColor(negative ? '#1b7f4b' : '#111111')
            .text(value, ML + W - 106, ry + 3.5, { width: 100, align: 'right', lineBreak: false });
          reset();
        };

        const band = (label, value, colour, ry) => {
          doc.rect(ML, ry, W, 22).fillColor(colour).fill();
          doc.fontSize(8.5).font('Helvetica-Bold').fillColor('#ffffff')
            .text(label, ML + 8, ry + 6.5, { width: W / 2, lineBreak: false });
          doc.fontSize(11.5).font('Helvetica-Bold').fillColor('#ffffff')
            .text(gh(value), ML + W / 2 - 8, ry + 5.5, { width: W / 2, align: 'right', lineBreak: false });
          reset();
        };

        // The old debt, settled and closed off.
        y = sectionTitle('THE OLD DEBT', y);
        moneyRow('Price of the old item', gh(exchange.total_before), y, { shade: true });
        moneyRow('Paid by customer so far', gh(exchange.paid_to_date), y + 12);
        y += 24;
        band('OWED ON THE OLD ITEM', exchange.balance_before, '#555555', y);
        y += 26;

        // The new debt, built openly from the old one.
        y = sectionTitle('THE NEW DEBT', y);
        moneyRow('Brought forward from the old item', gh(exchange.balance_before), y, { shade: true });
        moneyRow('Price of the new item', gh(exchange.replacement_value), y + 12);
        moneyRow('Less credit for the item returned', '-' + gh(exchange.returned_value), y + 24,
          { negative: true });
        moneyRow(diff >= 0 ? 'Difference added' : 'Difference taken off',
          (diff >= 0 ? '+' : '-') + gh(Math.abs(diff)), y + 36, { bold: true, shade: true });
        y += 50;
        band(owing ? 'WE OWE THE CUSTOMER' : 'OWED ON THE NEW ITEM',
          owing ? exchange.credit_due : exchange.balance_after,
          owing ? '#1b7f4b' : ORANGE, y);
        y += 26;

        // ── How the new debt is to be paid ──────────────────────────────────
        //
        // The amount, how often, and the two dates the shop agreed with the
        // customer: when he starts and when he finishes. Not every due date
        // in between — that was a wall of dates nobody read, and one missed
        // by a day becomes an argument.
        const count = exchange.instalments
          || (Array.isArray(exchange.schedule) ? exchange.schedule.length : 0);
        if (count) {
          const planWord = { daily: 'day', weekly: 'week', monthly: 'month' }[exchange.plan] || 'week';
          y = sectionTitle('HOW THE NEW DEBT IS PAID', y);
          doc.rect(ML, y, W, 34).lineWidth(0.5).strokeColor('#dddddd').stroke();
          doc.fontSize(9.5).font('Helvetica-Bold').fillColor('#111111').text(
            `${gh(exchange.instalment_amount)} every ${planWord}, ${count} time${count === 1 ? '' : 's'}.`,
            ML + 8, y + 6, { width: W - 16, lineBreak: false }
          );
          doc.fontSize(8).font('Helvetica').fillColor('#333333').text(
            `Starts ${dateStr(exchange.first_payment_on)}`
            + `     Ends ${dateStr(exchange.last_payment_on)}`,
            ML + 8, y + 20, { width: W - 16, lineBreak: false }
          );
          reset();
          y += 38;
        }

        doc.fontSize(6.5).font('Helvetica').fillColor(LGRAY)
          .text('All other terms of the credit sale agreement, including the guarantor, stay as signed.',
          ML, y, { width: W, lineBreak: false, ellipsis: true });
        reset();
        y += 10;

        // ── Signatures ──────────────────────────────────────────────────────
        // A customer who is owed money must not be made to sign that they
        // still owe some.
        const consent = owing
          ? 'I confirm that I have returned the item shown on the left in the condition stated, that I have '
            + 'received the item shown on the right, and that the amount above is owed back to me by the '
            + 'Company. All other terms of the same agreement stand.'
          : 'I confirm that I have returned the item shown on the left in the condition stated, that I have '
            + 'received the item shown on the right, and that I accept the balance above as what I still owe '
            + 'under the same agreement, payable as set out above.';
        doc.fontSize(7).font('Helvetica');
        const consentH = doc.heightOfString(consent, { width: W, lineGap: 0.5 });
        doc.fillColor('#222222').text(consent, ML, y, { width: W, lineGap: 0.5, height: consentH });
        reset();
        y += consentH + 8;

        const sigW = (W - 16) / 3;
        ['CUSTOMER', 'RECEIVED BY (SHOP)', 'AUTHORISED BY'].forEach((label, i) => {
          const sx = ML + i * (sigW + 8);
          doc.moveTo(sx, y + 18).lineTo(sx + sigW, y + 18).lineWidth(0.5).strokeColor('#999999').stroke();
          doc.fontSize(7).font('Helvetica-Bold').fillColor('#111')
            .text(label, sx, y + 21, { width: sigW, align: 'center', lineBreak: false });
          reset();
        });
        doc.fontSize(6.5).font('Helvetica').fillColor(LGRAY)
          .text(agreement.customer_name || '', ML, y + 30, { width: sigW, align: 'center', lineBreak: false });
        reset();
        return y + 42;
      };

      // Two copies on the one sheet where they fit, split by a cut line —
      // one for the customer, one for the file. A long instalment plan makes
      // the note too tall for that, and a cramped note that runs off the
      // bottom is worse than a second sheet, so it then gets a page each.
      const TOP = 30;
      const PAGE_BOTTOM = 842 - 36;
      const bottomOfFirst = drawNote(TOP, 'CUSTOMER COPY');
      const noteHeight = bottomOfFirst - TOP;
      const bothFit = TOP + noteHeight * 2 + 18 <= PAGE_BOTTOM;

      if (!bothFit) {
        doc.addPage();
        attachWatermark(doc, logoBuf);
        drawNote(TOP, 'OFFICE COPY');
        doc.end();
        return;
      }

      const CUT = bottomOfFirst + 6;
      doc.moveTo(ML - 10, CUT).lineTo(ML + W + 10, CUT).lineWidth(0.5).dash(3, { space: 3 })
        .strokeColor('#bbbbbb').stroke();
      doc.undash();
      doc.fontSize(6).fillColor('#bbbbbb')
        .text('cut here', ML + W - 40, CUT + 2, { width: 40, align: 'right', lineBreak: false });
      reset();

      drawNote(CUT + 12, 'OFFICE COPY');

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
};


/**
 * Generate the Starlink packages flyer — A4 portrait, two pages.
 *
 * An advertisement rather than a document: the thing a customer is handed,
 * sent on WhatsApp or sees on a wall. So it is built on the house furniture
 * everything else here uses — the company logo, the watermark behind the
 * page, the orange rule — rather than a separate look nobody would recognise
 * as the shop's.
 *
 * Page one carries the three packages and the contact strip, so it stands on
 * its own when only one picture is being sent. Page two carries the other
 * services, why the shop, and the call to action.
 *
 * Every per-period figure arrives already worked out from the balance (see
 * config/starlinkFlyer.js). Nothing is calculated twice.
 *
 * @param {Object} options - { logoUrl, company, packages, services, whyUs, contact }
 * @returns {Promise<Buffer>}
 */
const generateStarlinkFlyer = async (options = {}) => {
  const logoBuf = await fetchBuf(options.logoUrl || null);

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: 'A4',
        // Every position on this flyer is set by hand, and the footer band is
        // deliberately full-bleed to the foot of the page. A bottom margin
        // would make PDFKit treat that band as an overflow and add pages.
        margins: { top: 36, bottom: 0, left: 36, right: 36 },
        info: {
          Title: 'Starlink Packages & Pricing',
          Author: (options.company && options.company.name) || 'DAN & DOR SOLAR COMPANY LIMITED',
          Subject: 'Starlink packages, prices and installment plans',
        },
      });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const ML = 36;
      const W = 523;
      const ORANGE = '#e86b00';
      const NAVY = '#0f2342';
      const LGRAY = '#6b7280';
      const packages = options.packages || [];
      const services = options.services || [];
      const whyUs = options.whyUs || [];
      const contact = options.contact || {};

      const company = options.company || {};
      const companyName = company.name || 'DAN AND DOR SOLAR COMPANY LIMITED';
      const companyAddress = company.address || 'Bogoso, Ghana';

      const reset = () => doc.fillColor('#000000').strokeColor('#000000').lineWidth(1);

      /**
       * Money. Whole cedis print clean; anything with pesewas prints both
       * of them — GHC 337.50, never GHC 337.5, which reads like a typo on a
       * price list.
       */
      const gh = (n) => {
        const v = Number(n || 0);
        const pesewas = Math.round(v * 100) % 100 !== 0;
        return 'GHC ' + v.toLocaleString('en-GB', {
          minimumFractionDigits: pesewas ? 2 : 0,
          maximumFractionDigits: 2,
        });
      };

      attachWatermark(doc, logoBuf);

      // ── Masthead ──────────────────────────────────────────────────────────
      const masthead = () => {
        doc.rect(0, 0, 595, 96).fillColor(NAVY).fill();
        reset();

        if (logoBuf) {
          try { doc.image(logoBuf, ML, 20, { fit: [56, 56] }); } catch { /* keep the gap */ }
        }
        const tx = logoBuf ? ML + 66 : ML;
        doc.fontSize(13).font('Helvetica-Bold').fillColor('#ffffff')
          .text(companyName, tx, 26, { width: W - (tx - ML), lineBreak: false });
        doc.fontSize(8.5).font('Helvetica').fillColor('#c7d2e4')
          .text(`${companyAddress}  |  ${(contact.phones || []).join('  ·  ')}`,
            tx, 44, { width: W - (tx - ML), lineBreak: false });
        doc.fontSize(8).font('Helvetica-Bold').fillColor(ORANGE)
          .text((contact.slogan || '').toUpperCase(), tx, 60, { width: W - (tx - ML), lineBreak: false });
        reset();

        // The orange seam the rest of the shop's paper uses.
        doc.rect(0, 96, 595, 4).fillColor(ORANGE).fill();
        reset();
      };

      /** A heading with the house rule under it. */
      const sectionTitle = (text, y, colour = NAVY) => {
        doc.fontSize(11).font('Helvetica-Bold').fillColor(colour)
          .text(text, ML, y, { width: W, lineBreak: false });
        doc.moveTo(ML, y + 15).lineTo(ML + W, y + 15).lineWidth(1.2).strokeColor(ORANGE).stroke();
        reset();
        return y + 23;
      };

      // ── Page 1: the offer ─────────────────────────────────────────────────
      masthead();
      let y = 116;

      doc.fontSize(23).font('Helvetica-Bold').fillColor(NAVY)
        .text('STARLINK PACKAGES & PRICING', ML, y, { width: W, align: 'center', lineBreak: false });
      y += 28;
      doc.fontSize(12.5).font('Helvetica-BoldOblique').fillColor(ORANGE)
        .text('Stay Connected Anywhere, Anytime!', ML, y, { width: W, align: 'center', lineBreak: false });
      y += 19;
      doc.fontSize(9).font('Helvetica').fillColor('#333333')
        .text('Get fast, reliable internet for your home, office, school, hotel or commercial hotspot business.',
          ML, y, { width: W, align: 'center' });
      y = doc.y + 12;

      /**
       * One package, as a card.
       *
       * The cash price and the installment price sit in separate boxes with
       * their own headings, because a customer reading two numbers off one
       * card and taking the smaller one as the installment price is the
       * misunderstanding this whole sheet exists to prevent.
       */
      const packageCard = (pkg, top) => {
        const H = pkg.featured ? 164 : 150;
        const headH = 30;

        doc.roundedRect(ML, top, W, H, 6)
          .lineWidth(pkg.featured ? 1.6 : 0.9)
          .strokeColor(pkg.featured ? ORANGE : '#d7dce5').stroke();
        reset();

        // Header band.
        doc.save();
        doc.roundedRect(ML, top, W, H, 6).clip();
        doc.rect(ML, top, W, headH).fillColor(pkg.featured ? ORANGE : NAVY).fill();
        doc.restore();
        reset();

        doc.fontSize(11.5).font('Helvetica-Bold').fillColor('#ffffff')
          .text(pkg.name, ML + 12, top + 7, { width: W - 150, lineBreak: false });
        doc.fontSize(8).font('Helvetica-Oblique').fillColor(pkg.featured ? '#ffe9d4' : '#bcd0ea')
          .text(pkg.strap || '', ML + 12, top + 19, { width: W - 150, lineBreak: false });
        if (pkg.featured) {
          doc.fontSize(7.5).font('Helvetica-Bold').fillColor('#ffffff')
            .text('MOST POPULAR', ML + W - 100, top + 11, { width: 88, align: 'right', lineBreak: false });
        }
        reset();

        let cy = top + headH + 9;
        const colW = (W - 26) / 2;
        const leftX = ML + 10;
        const rightX = ML + 16 + colW;

        // ── Left: ready cash ────────────────────────────────────────────────
        doc.fontSize(7.5).font('Helvetica-Bold').fillColor(LGRAY)
          .text('READY CASH PRICE', leftX, cy, { width: colW, lineBreak: false });
        doc.fontSize(19).font('Helvetica-Bold').fillColor(NAVY)
          .text(gh(pkg.cash), leftX, cy + 11, { width: colW, lineBreak: false });
        let ly = cy + 34;
        if (pkg.cash_parts) {
          // The Mini is quoted in two parts, so both are shown rather than
          // only the sum a customer cannot check.
          pkg.cash_parts.forEach((part) => {
            doc.fontSize(7.5).font('Helvetica').fillColor('#444444')
              .text(part.label, leftX, ly, { width: colW - 70, lineBreak: false });
            doc.fontSize(7.5).font('Helvetica-Bold').fillColor('#444444')
              .text(gh(part.amount), leftX + colW - 72, ly, { width: 70, align: 'right', lineBreak: false });
            ly += 10;
          });
          ly += 2;
        }
        doc.fontSize(7.5).font('Helvetica-Bold').fillColor(LGRAY)
          .text('IDEAL FOR', leftX, ly, { width: colW, lineBreak: false });
        ly += 10;
        doc.fontSize(7.5).font('Helvetica').fillColor('#333333')
          .text((pkg.who || []).join(' · '), leftX, ly, { width: colW - 6 });
        reset();

        // ── Right: the installment plan ─────────────────────────────────────
        const boxTop = cy - 4;
        const boxH = top + H - boxTop - 9;
        doc.roundedRect(rightX - 6, boxTop, colW + 6, boxH, 4)
          .fillColor('#fdf4ec').fill();
        reset();

        doc.fontSize(7.5).font('Helvetica-Bold').fillColor(ORANGE)
          .text('INSTALLMENT PLAN', rightX, boxTop + 6, { width: colW, lineBreak: false });

        let ry = boxTop + 17;
        const line = (label, value, bold) => {
          doc.fontSize(8).font('Helvetica').fillColor('#444444')
            .text(label, rightX, ry, { width: colW - 80, lineBreak: false });
          doc.fontSize(8).font(bold ? 'Helvetica-Bold' : 'Helvetica').fillColor(bold ? NAVY : '#444444')
            .text(value, rightX + colW - 84, ry, { width: 78, align: 'right', lineBreak: false });
          ry += 11;
        };
        line('Total installment price', gh(pkg.installment_total));
        line('Down payment', gh(pkg.down_payment));
        line('Remaining balance', gh(pkg.remaining), true);

        ry += 3;
        doc.moveTo(rightX, ry).lineTo(rightX + colW - 6, ry)
          .lineWidth(0.5).strokeColor('#e3c9b1').stroke();
        reset();
        ry += 5;

        doc.fontSize(7).font('Helvetica-Bold').fillColor(LGRAY)
          .text('PAY THE BALANCE EITHER WAY', rightX, ry, { width: colW, lineBreak: false });
        ry += 10;

        // The amounts the customer is really choosing between, given the
        // weight on the card that matches that.
        (pkg.options || []).forEach((o) => {
          doc.roundedRect(rightX, ry, colW - 6, 20, 3).fillColor('#ffffff').fill();
          doc.roundedRect(rightX, ry, colW - 6, 20, 3).lineWidth(0.6).strokeColor('#edd6c0').stroke();
          reset();
          doc.fontSize(8).font('Helvetica-Bold').fillColor(NAVY)
            .text(o.label, rightX + 6, ry + 6, { width: 60, lineBreak: false });
          doc.fontSize(10.5).font('Helvetica-Bold').fillColor(ORANGE)
            .text(`${o.approx ? '~' : ''}${gh(o.amount)}`, rightX + 60, ry + 4.5,
              { width: colW - 72, align: 'right', lineBreak: false });
          doc.fontSize(6.5).font('Helvetica').fillColor(LGRAY)
            .text(o.unit, rightX + 60, ry + 13.5, { width: colW - 72, align: 'right', lineBreak: false });
          reset();
          ry += 23;
        });

        return top + H + 9;
      };

      packages.forEach((pkg) => { y = packageCard(pkg, y); });

      // One line of plain English under the cards, because the commonest
      // question about an installment table is whether both rows are owed.
      doc.roundedRect(ML, y, W, 24, 4).fillColor('#f3f5f9').fill();
      reset();
      doc.fontSize(8).font('Helvetica-Bold').fillColor(NAVY)
        .text('Choose ONE payment schedule — monthly or weekly. You do not pay both. '
          + 'The down payment is paid once, up front, and is not part of these amounts.',
          ML + 10, y + 6, { width: W - 20, align: 'center' });
      reset();
      y += 34;

      // Three reasons, filling what was otherwise a hand's width of white
      // paper above the footer.
      const trust = [
        ['GENUINE', 'Starlink products'],
        ['PROFESSIONAL', 'Installation by our team'],
        ['FLEXIBLE', 'Pay weekly or monthly'],
      ];
      const tw = (W - 16) / 3;
      trust.forEach(([big, small], i) => {
        const tx = ML + i * (tw + 8);
        doc.roundedRect(tx, y, tw, 46, 5).lineWidth(0.9).strokeColor(ORANGE).stroke();
        reset();
        doc.fontSize(10).font('Helvetica-Bold').fillColor(ORANGE)
          .text(big, tx, y + 11, { width: tw, align: 'center', lineBreak: false });
        doc.fontSize(8).font('Helvetica').fillColor(NAVY)
          .text(small, tx, y + 26, { width: tw, align: 'center', lineBreak: false });
        reset();
      });
      y += 56;

      // ── Contact strip, so page one stands alone ───────────────────────────
      doc.rect(0, 762, 595, 80).fillColor(NAVY).fill();
      doc.rect(0, 758, 595, 4).fillColor(ORANGE).fill();
      reset();
      doc.fontSize(15).font('Helvetica-Bold').fillColor(ORANGE)
        .text(contact.cta || 'GET CONNECTED TODAY!', ML, 774, { width: W, align: 'center', lineBreak: false });
      doc.fontSize(12).font('Helvetica-Bold').fillColor('#ffffff')
        .text(`Call / WhatsApp:  ${(contact.phones || []).join('   |   ')}`,
          ML, 794, { width: W, align: 'center', lineBreak: false });
      doc.fontSize(8.5).font('Helvetica').fillColor('#c7d2e4')
        .text(`${companyName}  ·  ${companyAddress}`, ML, 812, { width: W, align: 'center', lineBreak: false });
      reset();

      // ── Page 2: everything else the shop does ─────────────────────────────
      doc.addPage();
      attachWatermark(doc, logoBuf);
      masthead();
      y = 118;

      y = sectionTitle('OTHER SERVICES WE OFFER', y);

      const cols = 2;
      const cw = (W - 12) / cols;
      const ROW = 34;
      services.forEach((s, i) => {
        const sx = ML + (i % cols) * (cw + 12);
        const sy = y + Math.floor(i / cols) * ROW;
        doc.roundedRect(sx, sy, cw, 28, 4).lineWidth(0.8).strokeColor('#e2e6ec').stroke();
        // A filled square rather than a bullet character: it survives any
        // font, on any printer.
        doc.roundedRect(sx + 9, sy + 10, 8, 8, 1.5).fillColor(ORANGE).fill();
        reset();
        doc.fontSize(9).font('Helvetica').fillColor('#222222')
          .text(s, sx + 24, sy + 10, { width: cw - 32, lineBreak: false, ellipsis: true });
        reset();
      });
      y += Math.ceil(services.length / cols) * ROW + 12;

      y = sectionTitle('WHY CHOOSE US?', y);
      whyUs.forEach((s, i) => {
        const sx = ML + (i % cols) * (cw + 12);
        const sy = y + Math.floor(i / cols) * ROW;
        doc.roundedRect(sx, sy, cw, 28, 4).fillColor('#fdf4ec').fill();
        reset();
        // A tick, drawn rather than typed, so no font has to carry the glyph.
        doc.moveTo(sx + 10, sy + 14.5).lineTo(sx + 14, sy + 19).lineTo(sx + 21, sy + 9)
          .lineWidth(2).strokeColor(ORANGE).stroke();
        reset();
        doc.fontSize(9).font('Helvetica-Bold').fillColor(NAVY)
          .text(s, sx + 28, sy + 10, { width: cw - 36, lineBreak: false, ellipsis: true });
        reset();
      });
      y += Math.ceil(whyUs.length / cols) * ROW + 12;

      // ── How an installment actually works ─────────────────────────────────
      //
      // The rule the shop is most often asked to repeat at the counter, set
      // out once so the flyer answers it without a phone call.
      y = sectionTitle('HOW THE INSTALLMENT WORKS', y);
      const steps = [
        ['1', 'Pay the down payment', 'Once, up front. It is not divided over the weeks or months.'],
        ['2', 'Choose monthly OR weekly', 'Whichever suits you. You do not pay both.'],
        ['3', 'Clear the balance', 'The amounts shown are the balance split over the period you chose.'],
      ];
      const sw = (W - 16) / 3;
      steps.forEach(([n, head, body], i) => {
        const sx = ML + i * (sw + 8);
        doc.roundedRect(sx, y, sw, 76, 5).lineWidth(0.8).strokeColor('#dfe4ec').stroke();
        reset();
        doc.circle(sx + 20, y + 20, 11).fillColor(NAVY).fill();
        reset();
        doc.fontSize(11).font('Helvetica-Bold').fillColor('#ffffff')
          .text(n, sx + 9, y + 16, { width: 22, align: 'center', lineBreak: false });
        doc.fontSize(8.5).font('Helvetica-Bold').fillColor(NAVY)
          .text(head, sx + 38, y + 12, { width: sw - 46 });
        doc.fontSize(7.5).font('Helvetica').fillColor('#555555')
          .text(body, sx + 10, y + 42, { width: sw - 20 });
        reset();
      });
      y += 88;

      // ── The ask ───────────────────────────────────────────────────────────
      doc.roundedRect(ML, y, W, 128, 8).fillColor(NAVY).fill();
      reset();
      doc.fontSize(24).font('Helvetica-Bold').fillColor(ORANGE)
        .text(contact.cta || 'GET CONNECTED TODAY!', ML, y + 18, { width: W, align: 'center', lineBreak: false });
      doc.fontSize(9.5).font('Helvetica').fillColor('#c7d2e4')
        .text('Call or WhatsApp us for a quote, a site visit, or to start an installment plan.',
          ML, y + 48, { width: W, align: 'center', lineBreak: false });
      doc.fontSize(20).font('Helvetica-Bold').fillColor('#ffffff')
        .text((contact.phones || []).join('      |      '), ML, y + 66, { width: W, align: 'center', lineBreak: false });
      doc.fontSize(10).font('Helvetica-BoldOblique').fillColor(ORANGE)
        .text(contact.slogan || '', ML, y + 98, { width: W, align: 'center', lineBreak: false });
      reset();
      y += 140;

      doc.fontSize(8.5).font('Helvetica-Bold').fillColor(NAVY)
        .text(companyName, ML, y, { width: W, align: 'center', lineBreak: false });
      doc.fontSize(8).font('Helvetica').fillColor(LGRAY)
        .text(`${companyAddress}  ·  Call / WhatsApp: ${(contact.phones || []).join('  ·  ')}`,
          ML, y + 12, { width: W, align: 'center', lineBreak: false });
      doc.fontSize(7).font('Helvetica').fillColor('#9aa3b0')
        .text('Prices are subject to change. Installment plans are subject to approval.',
          ML, y + 24, { width: W, align: 'center', lineBreak: false });
      reset();

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
};

/**
 * An estimate for a customer, on one A4 sheet.
 *
 * Solar is a quoting business: somebody wants a figure for panels, a battery,
 * an inverter and the cabling, and they take it away to think about it. Until
 * now that figure was written on paper, because a quotation lived in the
 * system and there was no way to put it in the customer's hand — which is
 * half a quotation.
 *
 * It says, on the sheet and not only in the shop's head, that nothing has
 * been set aside. An estimate reserves no goods and takes no money: the
 * prices hold until the date printed on it, and the items are sold to
 * whoever buys them first. A customer who thinks a quote is a reservation
 * comes back in three weeks expecting goods that went out last Tuesday.
 */
const generateEstimate = async (quote = {}, options = {}) => {
  const logoBuf = await fetchBuf(options.logoUrl || null);

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: 'A4',
        margins: { top: 40, bottom: 40, left: 50, right: 50 },
        autoFirstPage: true,
      });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const ML = 50;
      const W = 495;
      const ORANGE = '#e86b00';
      const LGRAY = '#777777';

      const company = options.company || {};
      const companyName = company.name || 'DAN & DOR SOLAR COMPANY LIMITED';
      const companyAddress = company.address || 'Bogoso, Western Region';
      const companyPhone = company.phone || '+233 595413632';

      const gh = (n) => 'GHC' + (Number(n) || 0).toFixed(2);
      const dateStr = (d) => (d ? new Date(d).toLocaleDateString('en-GH') : '—');
      const reset = () => doc.fillColor('#000000').strokeColor('#000000').lineWidth(1);

      attachWatermark(doc, logoBuf);

      let y = 40;

      // ── Who it is from ──────────────────────────────────────────────────
      doc.fontSize(13).font('Helvetica-Bold').fillColor('#111111')
        .text(companyName, ML, y, { width: W, align: 'center', lineBreak: false });
      doc.fontSize(8).font('Helvetica').fillColor(LGRAY)
        .text(`${companyAddress}  |  Tel: ${companyPhone}`, ML, y + 17, { width: W, align: 'center', lineBreak: false });
      /**
       * Whose estimate this is, in the heading.
       *
       * "ESTIMATE" on its own could be anybody's. A customer holding three
       * quotes from three shops wants to see their own name at the top, and
       * so does whoever picks the sheet up off a counter.
       *
       * Shrunk to fit rather than cut: a long name is common here —
       * "ESTIMATE FOR NANA KWAME OSEI-BONSU" is wider than the sheet at full
       * size — and a heading clipped mid-name is worse than a smaller one.
       */
      const who = String(quote.customer_name || '').trim();
      const heading = who ? `ESTIMATE FOR ${who.toUpperCase()}` : 'ESTIMATE';
      doc.font('Helvetica-Bold');
      let headSize = 12;
      while (headSize > 8 && doc.fontSize(headSize).widthOfString(heading) > W) {
        headSize -= 0.5;
      }
      doc.fontSize(headSize).fillColor(ORANGE)
        .text(heading, ML, y + 32 + (12 - headSize) / 2, {
          width: W, align: 'center', lineBreak: false, ellipsis: true,
        });
      reset();
      y += 50;
      doc.moveTo(ML, y).lineTo(ML + W, y).lineWidth(1.2).strokeColor(ORANGE).stroke();
      reset();
      y += 12;

      // ── Who it is for ───────────────────────────────────────────────────
      /**
       * One labelled value on a ruled line.
       *
       * Clamped to a single line's height. lineBreak:false alone does not
       * hold a hyphenated name — "ANNOR-GYAMFI" breaks after the hyphen
       * whatever it says — and the second line then sits across the rule
       * underneath and into the row below. The height is what makes the
       * ellipsis actually apply.
       */
      const field = (label, value, x, yy, width) => {
        doc.fontSize(6.5).font('Helvetica-Bold').fillColor(LGRAY)
          .text(label, x, yy, { width, lineBreak: false });
        doc.fontSize(9).font('Helvetica').fillColor('#111111')
          .text(String(value || '—'), x, yy + 9, { width, height: 11, ellipsis: true });
        doc.moveTo(x, yy + 21).lineTo(x + width, yy + 21).lineWidth(0.3).strokeColor('#cccccc').stroke();
        reset();
      };

      const c3 = (W - 8) / 3;
      field('Estimate No.', quote.reference, ML, y, c3 - 4);
      field('Date', dateStr(quote.createdAt || new Date()), ML + c3, y, c3 - 4);
      field('Valid until', dateStr(quote.valid_until), ML + c3 * 2, y, c3 - 4);
      y += 28;
      field('Customer', quote.customer_name, ML, y, c3 - 4);
      field('Phone', quote.customer_phone, ML + c3, y, c3 - 4);
      field('Prepared by', options.preparedBy, ML + c3 * 2, y, c3 - 4);
      y += 28;
      if (quote.customer_address) {
        field('Address', quote.customer_address, ML, y, W);
        y += 28;
      }

      // ── What is being quoted ────────────────────────────────────────────
      y += 4;
      const cols = { item: ML + 4, qty: ML + 300, price: ML + 350, total: ML + 420 };
      doc.rect(ML, y, W, 18).fillColor('#f3f4f6').fill();
      doc.fontSize(7.5).font('Helvetica-Bold').fillColor(LGRAY);
      doc.text('ITEM', cols.item, y + 5.5, { width: 290, lineBreak: false });
      doc.text('QTY', cols.qty, y + 5.5, { width: 40, align: 'right', lineBreak: false });
      doc.text('PRICE', cols.price, y + 5.5, { width: 60, align: 'right', lineBreak: false });
      doc.text('TOTAL', cols.total, y + 5.5, { width: 71, align: 'right', lineBreak: false });
      reset();
      y += 18;

      const items = quote.items || [];
      for (const it of items) {
        // A page cannot hold an unlimited quote, and text written past the
        // bottom margin silently adds a page with no heading on it.
        if (y > 690) {
          doc.addPage();
          y = 50;
        }
        const qty = Number(it.quantity) || 0;
        const unit = Number(it.unit_price) || 0;
        doc.fontSize(9).font('Helvetica').fillColor('#111111');
        doc.text(String(it.product_name || '—'), cols.item, y + 5, { width: 290, lineBreak: false, ellipsis: true });
        doc.text(String(qty), cols.qty, y + 5, { width: 40, align: 'right', lineBreak: false });
        doc.text(gh(unit), cols.price, y + 5, { width: 60, align: 'right', lineBreak: false });
        doc.font('Helvetica-Bold')
          .text(gh(qty * unit), cols.total, y + 5, { width: 71, align: 'right', lineBreak: false });
        doc.moveTo(ML, y + 19).lineTo(ML + W, y + 19).lineWidth(0.3).strokeColor('#e5e7eb').stroke();
        reset();
        y += 20;
      }
      if (items.length === 0) {
        doc.fontSize(9).font('Helvetica-Oblique').fillColor(LGRAY)
          .text('Nothing listed yet.', cols.item, y + 6, { width: W, lineBreak: false });
        reset();
        y += 22;
      }

      // ── What it comes to ────────────────────────────────────────────────
      y += 6;
      const subtotal = Number(quote.subtotal)
        || items.reduce((n, i) => n + (Number(i.quantity) || 0) * (Number(i.unit_price) || 0), 0);
      const discount = Number(quote.discount) || 0;
      const total = Number(quote.total_amount) || Math.max(0, subtotal - discount);

      const money = (label, value, bold) => {
        doc.fontSize(bold ? 11 : 9).font(bold ? 'Helvetica-Bold' : 'Helvetica')
          .fillColor(bold ? '#111111' : LGRAY)
          .text(label, ML + 250, y, { width: 130, align: 'right', lineBreak: false });
        doc.fillColor(bold ? ORANGE : '#111111')
          .text(value, ML + 384, y, { width: 107, align: 'right', lineBreak: false });
        reset();
        y += bold ? 20 : 15;
      };
      money('Subtotal', gh(subtotal));
      if (discount > 0) money('Less discount', `- ${gh(discount)}`);
      doc.moveTo(ML + 250, y).lineTo(ML + W, y).lineWidth(0.8).strokeColor(ORANGE).stroke();
      reset();
      y += 6;
      money('TOTAL', gh(total), true);

      /**
       * Paying for it over time.
       *
       * Printed as all three rhythms at once rather than as the one the
       * shop guessed at. A customer who balks at GHC900 a month will often
       * take GHC30 a day without blinking, and the sheet should let them
       * find that out themselves rather than need a second visit.
       */
      const plan = quote.installment || {};
      if (plan.enabled && total > 0) {
        const { breakdown } = require('./installments');
        const b = breakdown({ total, downPayment: plan.down_payment, months: plan.months });

        y += 10;
        doc.fontSize(7.5).font('Helvetica-Bold').fillColor(ORANGE)
          .text('OR PAY OVER TIME', ML, y, { width: W });
        y += 12;

        // What they put down, and what is left to spread.
        doc.rect(ML, y, W, 26).fillColor('#f8fafc').fill();
        doc.fontSize(8.5).font('Helvetica').fillColor('#475569')
          .text('Pay today', ML + 10, y + 8, { width: 120, lineBreak: false });
        doc.font('Helvetica-Bold').fillColor('#111111')
          .text(gh(b.down), ML + 130, y + 8, { width: 90, align: 'right', lineBreak: false });
        doc.font('Helvetica').fillColor('#475569')
          .text(`then clear ${gh(b.balance)} over ${b.months} month${b.months === 1 ? '' : 's'}`,
            ML + 240, y + 8, { width: W - 250, align: 'right', lineBreak: false });
        reset();
        y += 34;

        // The three ways, side by side, so the choice is the customer's.
        const third = (W - 16) / 3;
        b.options.forEach((o, idx) => {
          const x = ML + idx * (third + 8);
          doc.rect(x, y, third, 44).lineWidth(0.8).strokeColor('#fdba74').stroke();
          doc.fontSize(7).font('Helvetica-Bold').fillColor(LGRAY)
            .text(o.each.toUpperCase(), x, y + 6, { width: third, align: 'center', lineBreak: false });
          doc.fontSize(12).font('Helvetica-Bold').fillColor(ORANGE)
            .text(gh(o.amount), x, y + 16, { width: third, align: 'center', lineBreak: false });
          doc.fontSize(7).font('Helvetica').fillColor(LGRAY)
            .text(`${o.unit} × ${o.periods}${o.approx ? ' (approx.)' : ''}`,
              x, y + 32, { width: third, align: 'center', lineBreak: false });
          reset();
        });
        y += 52;

        doc.fontSize(7).font('Helvetica').fillColor(LGRAY)
          .text('Take whichever suits you — the three come to the same amount over the same '
            + 'period. Nothing is agreed until a payment plan is signed.',
            ML, y, { width: W });
        y = doc.y + 4;
        reset();
      }

      // ── Notes ───────────────────────────────────────────────────────────
      if (quote.notes) {
        y += 6;
        doc.fontSize(7.5).font('Helvetica-Bold').fillColor(ORANGE)
          .text('NOTES', ML, y, { width: W });
        y += 11;
        doc.fontSize(8.5).font('Helvetica').fillColor('#333333')
          .text(String(quote.notes), ML, y, { width: W });
        y = doc.y + 8;
        reset();
      }

      // ── What an estimate is, and is not ─────────────────────────────────
      y += 6;
      const noteH = 46;
      doc.rect(ML, y, W, noteH).fillColor('#fff7ed').fill();
      doc.rect(ML, y, W, noteH).lineWidth(0.6).strokeColor('#fdba74').stroke();
      doc.fontSize(7.5).font('Helvetica-Bold').fillColor('#9a3412')
        .text('THIS IS AN ESTIMATE, NOT A RESERVATION', ML + 8, y + 7, { width: W - 16, lineBreak: false });
      doc.fontSize(7.5).font('Helvetica').fillColor('#7c2d12')
        .text('No goods are set aside and no money has been taken. Prices hold until the date above, '
          + 'after which they may change. Items are sold to whoever buys them first — to hold stock, '
          + 'a deposit or a layaway is needed.', ML + 8, y + 19, { width: W - 16 });
      reset();
      y += noteH + 14;

      doc.fontSize(7).font('Helvetica').fillColor(LGRAY)
        .text(`Prepared ${new Date().toLocaleString('en-GH')}  |  ${companyName}`,
          ML, y, { width: W, align: 'center', lineBreak: false });
      reset();

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
};

/**
 * The shop's catalogue, for a customer to look at.
 *
 * A price list answers "how much is it" for somebody who already knows
 * what they want. A customer on WhatsApp asking "what do you have?"
 * wants something else: to see the thing. So this is a picture book —
 * a photograph, a name and a price, laid out two to a row, grouped by
 * the side of the business so a solar customer is not scrolling past
 * routers.
 *
 * Strictly customer-facing. Selling prices only: no cost price, no
 * margin, no supplier, no stock count. The one stock fact it carries is
 * "to order", on items at zero, because sending somebody a catalogue
 * and then saying the item is finished wastes a trip.
 *
 * @param {Array} groups - [{ key, label, products: [{ name, price, image_url, in_stock }] }]
 * @param {Object} options - { logoUrl, company, policy, note }
 */
const generateCatalogue = async (groups = [], options = {}) => {
  const logoBuf = await fetchBuf(options.logoUrl || null);

  /**
   * The photographs, fetched before the document is opened.
   *
   * pdfkit draws synchronously, so every image has to be in hand before
   * the first page is written. Fetched a few at a time rather than all
   * at once: a catalogue of four hundred products would otherwise open
   * four hundred sockets, and the host would be the one to suffer.
   *
   * A photograph that will not come is not an error. The tile falls back
   * to the product's initial, and the catalogue still goes out.
   */
  const everyProduct = groups.flatMap((g) => g.products || []);
  const wanted = [...new Set(everyProduct.map((p) => p.image_url).filter(Boolean))];
  const images = new Map();
  const BATCH = 6;
  for (let i = 0; i < wanted.length; i += BATCH) {
    const slice = wanted.slice(i, i + BATCH);
    const bufs = await Promise.all(slice.map((u) => fetchBuf(u)));
    slice.forEach((u, n) => { if (bufs[n]) images.set(u, bufs[n]); });
  }

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margins: { top: 40, bottom: 45, left: 45, right: 45 } });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const ML = 45;
      const W = 505;
      const PAGE_BOTTOM = 842;
      const ORANGE = '#e86b00';
      const LGRAY = '#777777';

      const company = options.company || {};
      const companyName = company.name || 'DAN & DOR SOLAR COMPANY LIMITED';
      const companyAddress = company.address || 'Bogoso, Western Region';
      const companyPhone = company.phone || '+233 595413632';

      const reset = () => doc.fillColor('#000000').strokeColor('#000000').lineWidth(1);
      /**
       * "GHC", not the cedi sign. Helvetica's built-in encoding has no
       * ₵, and pdfkit quietly draws a Greek mu in its place — a
       * catalogue pricing a battery at "GH µ 3,400" is worse than one
       * that spells the currency out. The receipts do the same.
       */
      const cash = (n) => 'GHC ' + Number(n || 0).toLocaleString('en-GH', {
        minimumFractionDigits: 2, maximumFractionDigits: 2,
      });

      /** Cut to fit rather than wrap, so a long name cannot push a tile out of line. */
      const fit = (text, width, size) => {
        let s = String(text ?? '');
        doc.fontSize(size);
        if (doc.widthOfString(s) <= width) return s;
        while (s.length > 1 && doc.widthOfString(s + '…') > width) s = s.slice(0, -1);
        return s + '…';
      };

      // ── the cover ───────────────────────────────────────────────────
      attachWatermark(doc, logoBuf, { width: 330, opacity: 0.08 });

      let y = 150;
      if (logoBuf) {
        try {
          doc.image(logoBuf, (595 - 110) / 2, y, { fit: [110, 110], align: 'center' });
          y += 125;
        } catch { y += 10; }
      }
      doc.fontSize(24).font('Helvetica-Bold').fillColor('#111111')
        .text(companyName, ML, y, { width: W, align: 'center' });
      y += 42;
      doc.moveTo(ML + 150, y).lineTo(ML + W - 150, y).lineWidth(2).strokeColor(ORANGE).stroke();
      reset();
      y += 20;
      doc.fontSize(17).font('Helvetica-Bold').fillColor(ORANGE)
        .text('PRODUCT CATALOGUE', ML, y, { width: W, align: 'center' });
      y += 30;
      doc.fontSize(10).font('Helvetica').fillColor('#555555')
        .text([companyAddress, companyPhone && 'Tel: ' + companyPhone].filter(Boolean).join('   |   '),
          ML, y, { width: W, align: 'center' });
      y += 18;
      doc.fontSize(9).fillColor(LGRAY)
        .text(`${everyProduct.length} products  ·  prices as at ${new Date().toLocaleDateString('en-GB')}`,
          ML, y, { width: W, align: 'center' });
      y += 36;

      // What is in it, so a customer can jump to their own section.
      groups.filter((g) => (g.products || []).length).forEach((g) => {
        doc.fontSize(10.5).font('Helvetica-Bold').fillColor('#111111')
          .text(g.label, ML + 150, y, { width: 150, lineBreak: false });
        doc.fontSize(10.5).font('Helvetica').fillColor(LGRAY)
          .text(`${g.products.length}`, ML + 300, y, { width: 55, align: 'right', lineBreak: false });
        y += 16;
      });
      reset();

      doc.fontSize(8).font('Helvetica-Oblique').fillColor(LGRAY)
        .text('Prices may change without notice. Ask in store to confirm before you buy.',
          ML, PAGE_BOTTOM - 70, { width: W, align: 'center' });
      reset();

      // ── the tiles ───────────────────────────────────────────────────
      const COLS = 2;
      const GAP = 14;
      const TILE_W = (W - GAP * (COLS - 1)) / COLS;
      const IMG_H = 100;
      const TILE_H = IMG_H + 60;
      const TOP = 56;
      const BOTTOM = PAGE_BOTTOM - 55;

      let page = 0;
      const newPage = () => {
        // The watermark draws itself on every page: attachWatermark above
        // registered a pageAdded handler, and calling it again here would
        // stack a second handler on each page and print the mark twice.
        doc.addPage();
        page += 1;
        doc.fontSize(8).font('Helvetica-Bold').fillColor(LGRAY)
          .text(companyName, ML, 32, { width: W - 60, lineBreak: false });
        doc.fontSize(8).font('Helvetica').fillColor(LGRAY)
          .text(String(page), ML + W - 60, 32, { width: 60, align: 'right', lineBreak: false });
        doc.moveTo(ML, 46).lineTo(ML + W, 46).lineWidth(0.5).strokeColor('#dddddd').stroke();
        reset();
        return TOP;
      };

      const drawTile = (p, x, ty) => {
        doc.roundedRect(x, ty, TILE_W, TILE_H, 6).lineWidth(0.8).strokeColor('#e2e2e2').stroke();
        reset();

        const buf = p.image_url ? images.get(p.image_url) : null;
        if (buf) {
          try {
            /**
             * Fill the tile and crop, rather than letterbox.
             *
             * Product photographs arrive at every shape — a phone shot
             * in portrait, a supplier's square render — and a row of
             * tiles with different amounts of white in them reads as a
             * mistake. So the image is scaled to cover the window and
             * the overflow is clipped away, centred.
             */
            const img = doc.openImage(buf);
            const box = TILE_W - 2;
            const scale = Math.max(box / img.width, IMG_H / img.height);
            const dw = img.width * scale;
            const dh = img.height * scale;
            doc.save().roundedRect(x + 1, ty + 1, box, IMG_H, 6).clip();
            doc.image(buf, x + 1 - (dw - box) / 2, ty + 1 - (dh - IMG_H) / 2,
              { width: dw, height: dh });
            doc.restore();
          } catch { /* fall through to the placeholder below */ }
        }
        if (!buf) {
          doc.roundedRect(x + 1, ty + 1, TILE_W - 2, IMG_H, 6).fill('#faf5f0');
          doc.fontSize(34).font('Helvetica-Bold').fillColor('#e9d8c6')
            .text(String(p.name || '?').trim().charAt(0).toUpperCase(),
              x + 1, ty + IMG_H / 2 - 22, { width: TILE_W - 2, align: 'center' });
          reset();
        }

        let ny = ty + IMG_H + 8;
        doc.fontSize(8.5).font('Helvetica-Bold').fillColor('#111111')
          .text(fit(p.name, TILE_W - 16, 8.5), x + 8, ny, { width: TILE_W - 16, lineBreak: false });
        ny += 13;
        doc.fontSize(12).font('Helvetica-Bold').fillColor(ORANGE)
          .text(cash(p.price), x + 8, ny, { width: TILE_W - 16, lineBreak: false });

        // Only ever said when it is "to order" — a catalogue is not a
        // stock report, and a customer does not need our shelf counts.
        if (!p.in_stock) {
          doc.fontSize(7).font('Helvetica-Bold').fillColor('#9a6700')
            .text('TO ORDER', x + 8, ny + 17, { width: TILE_W - 16, lineBreak: false });
        }
        reset();
      };

      let ty = 0;
      let col = 0;
      let started = false;

      groups.filter((g) => (g.products || []).length).forEach((g) => {
        // Each side of the business starts its own page: a customer sent
        // this for panels should find the panels together.
        ty = newPage();
        started = true;
        col = 0;

        doc.fontSize(14).font('Helvetica-Bold').fillColor(ORANGE)
          .text(g.label.toUpperCase(), ML, ty, { width: W });
        doc.moveTo(ML, ty + 20).lineTo(ML + 54, ty + 20).lineWidth(2.5).strokeColor(ORANGE).stroke();
        reset();
        ty += 32;

        g.products.forEach((p) => {
          if (ty + TILE_H > BOTTOM) { ty = newPage(); col = 0; }
          drawTile(p, ML + col * (TILE_W + GAP), ty);
          col += 1;
          if (col === COLS) { col = 0; ty += TILE_H + GAP; }
        });
      });

      if (!started) {
        ty = newPage();
        doc.fontSize(12).font('Helvetica').fillColor(LGRAY)
          .text('No products to show.', ML, ty + 40, { width: W, align: 'center' });
        reset();
      }

      // ── how to buy, on the last page ────────────────────────────────
      const policy = options.policy || '';
      const footY = PAGE_BOTTOM - 48;

      /**
       * Make room before writing it.
       *
       * Letting pdfkit run off the bottom and add the page itself fires
       * the watermark handler in the middle of the sentence, and the
       * footer comes out in the watermark's 52pt — which is how this
       * was first shipped and immediately caught.
       */
      if (ty + TILE_H + 24 > footY) newPage();

      doc.moveTo(ML, footY).lineTo(ML + W, footY).lineWidth(0.5).strokeColor('#dddddd').stroke();
      reset();
      doc.fontSize(7.5).font('Helvetica').fillColor(LGRAY)
        .text(policy
          ? `${companyPhone ? 'To order, call ' + companyPhone + '.  ' : ''}${policy}`
          : `${companyPhone ? 'To order, call ' + companyPhone + '.' : ''}`,
          ML, footY + 7,
          // Boxed, so a long policy is cut rather than spilling onto a
          // page of its own — and onto the watermark's type size with it.
          { width: W, height: 32, align: 'center', ellipsis: true });
      reset();

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
};

module.exports = {
  generateEstimate,
  generateCatalogue,
  generateStarlinkFlyer,
  generateBarcodeSheet,
  generateExchangeNote,
  generateBadgeCards,
  generateReceipt, generateCreditAgreement, generateLayawayAgreement,
  generatePriceList, generateReport, generateBlankReceiptForm,
  generateInstallmentPlanSheet, generateInstallmentTable, generateTableReport,
  generateDayEndReport,
  generateFixedPriceList, generateNameList, generateAcceptanceLetter,
  generateCompletionLetter, generateInternshipCertificate,
  // The original name, kept so nothing that imports it breaks.
  generateFreezerOfferSheet: generateInstallmentPlanSheet,
};
