const BSMV_RATE = 0.05;
const EFFECTIVE_FROM = '2026-01-06';

const TCMB_2026_TRANSFER_FEE_CAPS = {
  effectiveFrom: EFFECTIVE_FROM,
  effectiveTo: null,
  thresholdsTry: [8300, 399000],
  byChannel: {
    mobileInternet: [7.97, 15.96, 199.41],
    atmKiosk: [27.84, 55.69, 398.83],
    other: [39.87, 79.76, 797.68],
  },
  source: 'TCMB 2020/4 and 2020/7 transfer-fee limits, amounts effective 2026-01-06',
};

function normalizeText(value) {
  return String(value || '')
    .toLocaleLowerCase('tr-TR')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i')
    // Preserve monetary punctuation so 106,80 / 1.234,56 remain one amount
    // when label association scans a normalized OCR line.
    .replace(/[^a-z0-9.,+%\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseMoney(value) {
  let raw = String(value || '').replace(/\s|₺|TL|TRY/gi, '').replace(/[^0-9.,+-]/g, '');
  if (!raw || !/\d/.test(raw)) return null;
  const sign = raw.startsWith('-') ? -1 : 1;
  raw = raw.replace(/[+-]/g, '');
  const comma = raw.lastIndexOf(',');
  const dot = raw.lastIndexOf('.');
  let decimal = -1;
  if (comma >= 0 && dot >= 0) decimal = Math.max(comma, dot);
  else {
    const separator = Math.max(comma, dot);
    if (separator >= 0) {
      const fractionLength = raw.length - separator - 1;
      if (fractionLength === 1 || fractionLength === 2) decimal = separator;
    }
  }
  let normalized;
  if (decimal >= 0) {
    normalized = raw.slice(0, decimal).replace(/[.,]/g, '') + '.' + raw.slice(decimal + 1).replace(/[.,]/g, '');
  } else {
    normalized = raw.replace(/[.,]/g, '');
  }
  const amount = Number(normalized) * sign;
  return Number.isFinite(amount) ? Math.round((amount + Number.EPSILON) * 100) / 100 : null;
}

function amountTokens(text) {
  const cleaned = String(text || '').replace(/\b\d+(?:[.,]\d+)?\s*%/g, ' ');
  const re = /(?<!\d)[+-]?\s*(?:\d{1,3}(?:[.\s]\d{3})+|\d+)(?:[,.]\d{1,2})?(?!\d)/g;
  const found = [];
  for (const match of cleaned.matchAll(re)) {
    const value = parseMoney(match[0]);
    if (value !== null) found.push({ value: Math.abs(value), raw: match[0].trim(), index: match.index || 0 });
  }
  return found;
}

function groupOcrRows(ocr) {
  const regions = Array.isArray(ocr?.regions) ? ocr.regions : [];
  const usable = regions.filter(item => item?.region && String(item.text || '').trim());
  if (usable.length) {
    const heights = usable.map(item => Number(item.region.y2) - Number(item.region.y1)).filter(value => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
    const medianHeight = heights.length ? heights[Math.floor(heights.length / 2)] : 12;
    const tolerance = Math.max(4, Math.min(14, medianHeight * 0.7));
    const rows = [];
    for (const item of [...usable].sort((a, b) => Number(a.pageIndex || 0) - Number(b.pageIndex || 0) || Number(a.region.y1) - Number(b.region.y1) || Number(a.region.x1) - Number(b.region.x1))) {
      const centerY = (Number(item.region.y1) + Number(item.region.y2)) / 2;
      const pageIndex = Number(item.pageIndex || 0);
      let row = rows.find(candidate => candidate.pageIndex === pageIndex && Math.abs(candidate.centerY - centerY) <= tolerance);
      if (!row) rows.push(row = { pageIndex, centerY, items: [] });
      row.items.push(item);
      row.centerY = row.items.reduce((sum, current) => sum + (Number(current.region.y1) + Number(current.region.y2)) / 2, 0) / row.items.length;
    }
    return rows.map(row => row.items.sort((a, b) => Number(a.region.x1) - Number(b.region.x1)).map(item => String(item.text || '').trim()).join(' '));
  }
  return String(ocr?.text || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

function getLabelValue(rows, pattern) {
  const values = [];
  const matchedLabels = [];
  const nextLabel = /\b(?:bsmv|fast|eft|havale|transfer|islem|masraf|komisyon|ucret|toplam)\b/g;
  for (const line of rows) {
    const normalized = normalizeText(line);
    const match = pattern.exec(normalized);
    pattern.lastIndex = 0;
    if (!match) continue;
    matchedLabels.push(line);
    const tail = normalized.slice(match.index + match[0].length);
    const next = nextLabel.exec(tail);
    nextLabel.lastIndex = 0;
    const valueText = next ? tail.slice(0, next.index) : tail;
    values.push(...amountTokens(valueText));
  }
  const unique = [...new Map(values.map(item => [Math.round(item.value * 100), item])).values()];
  return { values: unique, labels: matchedLabels, ambiguous: unique.length > 1 };
}

function uniqueValue(result) {
  return !result.ambiguous && result.values.length === 1 ? result.values[0].value : null;
}

function parseDate(value) {
  const raw = String(value || '').trim();
  let m = raw.match(/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = raw.match(/\b(\d{1,2})[/.](\d{1,2})[/.](\d{4})\b/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}

function getChannel(text) {
  const value = normalizeText(text);
  if (/\b(mobil|internet|dijital|cep sube|cep subesi|online|uygulama)\b/.test(value)) return 'mobileInternet';
  if (/\b(atm|kiosk)\b/.test(value)) return 'atmKiosk';
  if (/\b(subeden|sube|gişe|gise|telefon|cagri merkezi|diger kanal)\b/.test(value)) return 'other';
  return null;
}

function getTransferKind(text) {
  const value = normalizeText(text);
  if (/\bhavale\b/.test(value)) return 'havale';
  if (/\bfast\b/.test(value)) return 'fast';
  if (/\beft\b/.test(value)) return 'eft';
  return null;
}

function getCap(amount, channel, transferKind) {
  if (!Number.isFinite(amount) || !channel) return null;
  const tier = amount <= 8300 ? 0 : amount <= 399000 ? 1 : 2;
  const cap = TCMB_2026_TRANSFER_FEE_CAPS.byChannel[channel]?.[tier] ?? null;
  // TCMB transfer-fee rules cap havale charges at half the corresponding EFT cap.
  return cap !== null && transferKind === 'havale' ? Math.round((cap / 2 + Number.EPSILON) * 100) / 100 : cap;
}

export function analyzeBsmvForensics({ ocrResult, documentData = {}, fileText = '', type = 'pdf', statementMode = false } = {}) {
  if (type !== 'pdf' || statementMode) return { available: false, status: 'not-applicable', engine: 'verifydoc-bsmv-fee-check-v1' };
  const rows = groupOcrRows(ocrResult);
  const allText = [String(fileText || ''), String(ocrResult?.text || ''), ...rows].filter(Boolean).join('\n');
  const normalizedAll = normalizeText(allText);
  if (!/\b(fast|eft|havale|para transfer|para aktar|virman)\b/.test(normalizedAll)) {
    return { available: true, status: 'not-applicable', engine: 'verifydoc-bsmv-fee-check-v1', reason: 'transfer-label-not-found' };
  }

  const explicitTransferFee = getLabelValue(rows, /\b(?:fast|eft|havale|transfer|islem)\s+(?:ucret(?:i)?|komisyon(?:u)?|masraf(?:i)?)\b/);
  const bsmv = getLabelValue(rows, /\bbsmv\b/);
  // Some bank slips label the transfer charge only as “Masraf”. Accept that
  // shorter label only when this is a transfer receipt and a BSMV label is
  // also present, so unrelated amounts are not guessed as the taxable base.
  const bareMasraf = getLabelValue(rows, /\bmasraf\b/);
  const fee = explicitTransferFee.values.length || explicitTransferFee.ambiguous || bsmv.values.length || bsmv.ambiguous
    ? (explicitTransferFee.values.length || explicitTransferFee.ambiguous ? explicitTransferFee : bareMasraf)
    : explicitTransferFee;
  const total = getLabelValue(rows, /\b(?:toplam\s+(?:ucret|masraf|komisyon|bsmv)|(?:ucret|masraf|komisyon)\s+toplami)\b/);
  const feeAmount = uniqueValue(fee);
  const bsmvAmount = uniqueValue(bsmv);
  const totalAmount = uniqueValue(total);
  const result = {
    available: true,
    status: 'unverifiable',
    engine: 'verifydoc-bsmv-fee-check-v1',
    ratePercent: 5,
    source: 'GİB: EFT/FAST transfer fee base is taxed at 5% BSMV',
    feeAmount,
    bsmvAmount,
    totalFeeAmount: totalAmount,
    feeLabels: fee.labels.slice(0, 3),
    bsmvLabels: bsmv.labels.slice(0, 3),
    totalLabels: total.labels.slice(0, 3),
    tcmbFeeCap: { status: 'not-evaluated', source: TCMB_2026_TRANSFER_FEE_CAPS.source },
    reviewRequired: false,
    findings: [],
  };

  if (feeAmount !== null && bsmvAmount !== null) {
    const expectedBsmv = Math.round((feeAmount * BSMV_RATE + Number.EPSILON) * 100) / 100;
    result.expectedBsmv = expectedBsmv;
    result.bsmvDifference = Math.round((bsmvAmount - expectedBsmv + Number.EPSILON) * 100) / 100;
    if (Math.abs(result.bsmvDifference) > 0.01) {
      result.status = 'mismatch';
      result.reviewRequired = true;
      result.findings.push(`BSMV tutarı %5 hesabıyla uyuşmuyor: etiketli ücret ${feeAmount.toFixed(2)} TL, beklenen BSMV ${expectedBsmv.toFixed(2)} TL, belgede ${bsmvAmount.toFixed(2)} TL.`);
    } else {
      result.status = 'pass';
    }

    if (totalAmount !== null) {
      const expectedTotal = Math.round((feeAmount + bsmvAmount + Number.EPSILON) * 100) / 100;
      result.expectedFeeAndTaxTotal = expectedTotal;
      result.totalDifference = Math.round((totalAmount - expectedTotal + Number.EPSILON) * 100) / 100;
      if (Math.abs(result.totalDifference) > 0.01) {
        result.status = 'mismatch';
        result.reviewRequired = true;
        result.findings.push(`Etiketli toplam ücret, ücret ve BSMV toplamıyla uyuşmuyor: beklenen ${expectedTotal.toFixed(2)} TL, belgede ${totalAmount.toFixed(2)} TL.`);
      }
    }

  } else if (fee.ambiguous || bsmv.ambiguous || total.ambiguous) {
    result.status = 'ambiguous';
    result.reason = 'Labeled fee/tax candidates are not unique';
  } else {
    result.reason = 'Explicit fee base, BSMV, or total labels were not all available';
  }

  // Apply the fee cap independently from the tax arithmetic. This rule is
  // evaluated only when operation amount, date, channel, and transfer type
  // are all explicit enough to identify a single applicable tier.
  if (feeAmount !== null) {
    const channel = getChannel(allText);
    const transferKind = getTransferKind(allText);
    const operationDate = parseDate(documentData?.transactionDate || documentData?.date || allText);
    const operationAmount = parseMoney(documentData?.amount);
    if (channel && transferKind && operationDate && operationDate >= EFFECTIVE_FROM && Number.isFinite(operationAmount)) {
      const cap = getCap(Math.abs(operationAmount), channel, transferKind);
      if (cap !== null) {
        result.tcmbFeeCap = { status: feeAmount > cap + 0.01 ? 'exceeded' : 'within-limit', amount: cap, channel, transferKind, operationAmount: Math.abs(operationAmount), operationDate, effectiveFrom: EFFECTIVE_FROM, source: TCMB_2026_TRANSFER_FEE_CAPS.source };
        if (feeAmount > cap + 0.01) {
          result.status = 'mismatch';
          result.reviewRequired = true;
          result.findings.push(`Etiketli transfer ücreti, işlem tarihi ve kanalı için TCMB üst sınırını aşıyor: sınır ${cap.toFixed(2)} TL, belgede ${feeAmount.toFixed(2)} TL.`);
        }
      }
    }
  }

  result.userMessage = result.findings.length ? result.findings.join(' ') : null;
  return result;
}
