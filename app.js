import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2';

// Use CDN-hosted models (cached in browser after first download)
env.allowLocalModels = false;

// ─────────────────────────────────────────────
//  TAB SWITCHING
// ─────────────────────────────────────────────
document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach(c => c.classList.add('hidden'));
    tab.classList.add('active');
    document.getElementById(`tab-${tab.dataset.tab}`).classList.remove('hidden');
  });
});

function showStatus(el, msg) {
  el.textContent = msg;
  el.classList.remove('hidden');
}

// ─────────────────────────────────────────────
//  BARCODE SCANNER  (ZXing — global UMD)
// ─────────────────────────────────────────────
const barcodeVideo  = document.getElementById('barcode-video');
const barcodeResult = document.getElementById('barcode-result');
const barcodeValue  = document.getElementById('barcode-value');
const barcodeFormat = document.getElementById('barcode-format');
const barcodeCopy   = document.getElementById('barcode-copy');
const barcodeStart  = document.getElementById('barcode-start');
const barcodeStop   = document.getElementById('barcode-stop');
const barcodeStatus = document.getElementById('barcode-status');

let codeReader    = null;
let barcodeActive = false;

barcodeStart.addEventListener('click', startBarcodeScanner);
barcodeStop.addEventListener('click', stopBarcodeScanner);

barcodeCopy.addEventListener('click', () => {
  navigator.clipboard.writeText(barcodeValue.textContent)
    .then(() => { barcodeCopy.textContent = 'Copied!'; setTimeout(() => { barcodeCopy.textContent = 'Copy'; }, 1500); })
    .catch(() => {});
});

async function startBarcodeScanner() {
  barcodeResult.classList.add('hidden');
  barcodeStatus.classList.add('hidden');
  barcodeStart.classList.add('hidden');
  barcodeStop.classList.remove('hidden');
  barcodeActive = true;

  try {
    // ZXing is loaded as a UMD global before this module
    codeReader = new window.ZXing.BrowserMultiFormatReader();
    // Use rear camera on phones, fall back to any available camera on laptops
    await codeReader.decodeFromConstraints(
      { video: { facingMode: { ideal: 'environment' } } },
      'barcode-video',
      (result, err) => {
        if (!barcodeActive) return;
        if (result) {
          barcodeValue.textContent  = result.getText();
          barcodeFormat.textContent = `Format: ${result.getBarcodeFormat()}`;
          barcodeResult.classList.remove('hidden');
        }
      }
    );
  } catch (err) {
    showStatus(barcodeStatus, `Camera error: ${err.message}`);
    stopBarcodeScanner();
  }
}

function stopBarcodeScanner() {
  barcodeActive = false;
  if (codeReader) { codeReader.reset(); codeReader = null; }
  barcodeVideo.srcObject = null;
  barcodeStart.classList.remove('hidden');
  barcodeStop.classList.add('hidden');
}

// ─────────────────────────────────────────────
//  AI MODEL  (DistilBERT QA — Transformers.js)
//  ~67 MB quantized, cached after first load
// ─────────────────────────────────────────────
let qaModel = null;

async function getQAModel(statusEl) {
  if (qaModel) return qaModel;
  showStatus(statusEl, 'Loading AI model (first time ~70 MB, cached after)…');
  qaModel = await pipeline(
    'question-answering',
    'Xenova/distilbert-base-cased-distilled-squad',
    { progress_callback: p => {
        if (p.status === 'downloading') {
          const pct = p.total ? Math.round((p.loaded / p.total) * 100) : '…';
          statusEl.textContent = `Downloading AI model: ${pct}%`;
        }
      }
    }
  );
  return qaModel;
}

// Matches a price value: e.g. 67,53 or €12.99 or 1.234,56
const PRICE_RE = /[$€£]?\s*\d{1,6}[.,]\d{2}/;

async function extractTotalWithAI(text, statusEl) {
  const qa = await getQAModel(statusEl);
  showStatus(statusEl, 'AI analysing receipt…');

  const questions = [
    'What is the total amount due?',
    'What is the grand total?',
    'What is the total to pay?',
    'What is the total?',
  ];

  let best = null;
  for (const question of questions) {
    try {
      const res = await qa({ question, context: text });
      // Only accept answers that contain a price-like value
      if (PRICE_RE.test(res.answer) && (!best || res.score > best.score)) {
        best = res;
      }
    } catch (_) {}
  }

  if (best) {
    // Extract just the numeric value from the answer (strip surrounding noise)
    const match = best.answer.match(PRICE_RE);
    const price = match ? match[0].replace(/\s/g, '') : best.answer;
    return { answer: price, confidence: Math.round(best.score * 100) };
  }
  return null;
}

// ─────────────────────────────────────────────
//  RECEIPT OCR  (Tesseract.js — global UMD)
// ─────────────────────────────────────────────
const receiptVideo   = document.getElementById('receipt-video');
const receiptCanvas  = document.getElementById('receipt-canvas');
const receiptPreview = document.getElementById('receipt-preview');
const receiptStart   = document.getElementById('receipt-start');
const receiptCapture = document.getElementById('receipt-capture');
const receiptStop    = document.getElementById('receipt-stop');
const ocrStatus      = document.getElementById('ocr-status');
const receiptResult  = document.getElementById('receipt-result');
const receiptTotal   = document.getElementById('receipt-total');
const receiptConf    = document.getElementById('receipt-confidence');
const receiptRaw     = document.getElementById('receipt-raw-text');
const receiptNoTotal = document.getElementById('receipt-no-total');
const receiptRaw2    = document.getElementById('receipt-raw-text-2');

let receiptStream = null;

receiptStart.addEventListener('click', startReceiptCamera);
receiptCapture.addEventListener('click', captureAndOCR);
receiptStop.addEventListener('click', stopReceiptCamera);

async function startReceiptCamera() {
  receiptResult.classList.add('hidden');
  receiptNoTotal.classList.add('hidden');
  receiptPreview.classList.add('hidden');
  ocrStatus.classList.add('hidden');
  receiptStart.classList.add('hidden');
  receiptCapture.classList.remove('hidden');
  receiptStop.classList.remove('hidden');

  try {
    // Prefer rear camera on phones, fall back to any camera on laptops
    receiptStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false,
    });
    receiptVideo.srcObject = receiptStream;
    await receiptVideo.play();
  } catch (err) {
    showStatus(ocrStatus, `Camera error: ${err.message}`);
    stopReceiptCamera();
  }
}

function stopReceiptCamera() {
  if (receiptStream) { receiptStream.getTracks().forEach(t => t.stop()); receiptStream = null; }
  receiptVideo.srcObject = null;
  receiptStart.classList.remove('hidden');
  receiptCapture.classList.add('hidden');
  receiptStop.classList.add('hidden');
}

async function captureAndOCR() {
  // 1. Capture frame with preprocessing for better OCR on receipts
  const w = receiptVideo.videoWidth  || 640;
  const h = receiptVideo.videoHeight || 480;
  receiptCanvas.width  = w;
  receiptCanvas.height = h;
  const ctx = receiptCanvas.getContext('2d');

  // Grayscale + contrast boost — makes thermal receipt text much cleaner
  ctx.filter = 'grayscale(100%) contrast(180%) brightness(110%)';
  ctx.drawImage(receiptVideo, 0, 0, w, h);
  ctx.filter = 'none';

  const dataUrl = receiptCanvas.toDataURL('image/png');

  receiptPreview.src = dataUrl;
  receiptPreview.classList.remove('hidden');
  receiptResult.classList.add('hidden');
  receiptNoTotal.classList.add('hidden');

  // 2. OCR
  showStatus(ocrStatus, 'Running OCR…');
  let ocrText = '';
  try {
    const { data } = await window.Tesseract.recognize(dataUrl, 'eng', {
      logger: m => {
        if (m.status === 'recognizing text') {
          ocrStatus.textContent = `OCR: ${Math.round(m.progress * 100)}%`;
        } else if (m.status) {
          ocrStatus.textContent = m.status;
        }
      },
    });
    ocrText = data.text;
  } catch (err) {
    showStatus(ocrStatus, `OCR failed: ${err.message}`);
    return;
  }

  // 3. AI extraction, always fall back to regex if AI returns nothing
  let result = null;
  try {
    result = await extractTotalWithAI(ocrText, ocrStatus);
  } catch (_) {}

  if (!result) {
    const fallback = regexExtractTotal(ocrText);
    result = fallback ? { answer: fallback, confidence: null } : null;
  }

  ocrStatus.classList.add('hidden');

  if (result) {
    receiptTotal.textContent = result.answer;
    receiptConf.textContent  = result.confidence != null
      ? `AI confidence: ${result.confidence}%`
      : 'Detected via pattern matching';
    receiptRaw.textContent   = ocrText;
    receiptResult.classList.remove('hidden');
  } else {
    receiptRaw2.textContent = ocrText;
    receiptNoTotal.classList.remove('hidden');
  }
}

// ─────────────────────────────────────────────
//  REGEX FALLBACK
// ─────────────────────────────────────────────
function regexExtractTotal(text) {
  const lines     = text.split('\n').map(l => l.trim()).filter(Boolean);
  const keywords  = [
    /\btotal\s+due\b/i, /\bamount\s+due\b/i, /\bgrand\s+total\b/i,
    /\bbalance\s+due\b/i, /\btotal\s+amount\b/i, /\bto\s+pay\b/i,
    /\bte\s+betalen\b/i, /\btotaal\b/i, /\bgesamtbetrag\b/i,  // Dutch / German
    /\btotal\b/i,
  ];
  const amountRe  = /[$€£]?\s*\d{1,6}[.,]\d{2}/g;

  for (const kw of keywords) {
    for (let i = 0; i < lines.length; i++) {
      if (!kw.test(lines[i])) continue;
      for (let j = i; j <= Math.min(i + 3, lines.length - 1); j++) {
        const m = lines[j].match(amountRe);
        if (m) return m[m.length - 1].replace(/\s/g, '');
      }
    }
  }
  const all = [...text.matchAll(amountRe)].map(m => m[0].replace(/\s/g, ''));
  return all.length
    ? all.reduce((b, c) => parseFloat(c.replace(',', '.')) > parseFloat(b.replace(',', '.')) ? c : b)
    : null;
}
