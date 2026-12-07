// QuoteCrafter private customer link: shared, dependency-free logic for view.html (browser) and the app's tests (Node).
// The estimate or invoice travels in the URL fragment (after #), which browsers never send to a web server.
// Nothing here makes a network request.

const enc = new TextEncoder(), dec = new TextDecoder('utf-8', {fatal: true});

export function toBase64Url(text) {
  let bin = '';
  for (const b of enc.encode(text)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function fromBase64Url(value) {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) throw Error('This link is damaged. Ask the business to send it again.');
  const bin = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((value.length + 3) % 4));
  return dec.decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
}

/** "#e1.…" estimate, "#i1.…" invoice, "#a1.…" a customer's approval on its way back to the business,
 * "#r1.…" a business's request-a-quote form, "#l1.…" a customer's request on its way back to the business. */
export function readFragment(hash) {
  const m = /^#?([eiarl])1\.([A-Za-z0-9_-]{8,200000})$/.exec(hash || '');
  if (!m) throw Error('This link is incomplete. Ask the business to send it again.');
  let data;
  try { data = JSON.parse(fromBase64Url(m[2])); } catch { throw Error('This link is damaged. Ask the business to send it again.'); }
  if (!data || data.v !== 1) throw Error('This link was made by a newer QuoteCrafter. Ask the business for a PDF instead.');
  return {kind: {e: 'estimate', i: 'invoice', a: 'approval', r: 'request', l: 'lead'}[m[1]], data};
}

/** The exact customer-facing scope the app signs (approvalScope): same keys, same order. */
export function rebuildScope(common, offer) {
  return JSON.stringify({
    ...(common.photos && common.photos.length ? {photos: common.photos} : {}),
    details: common.details, country: common.country, currency: common.currency,
    package: offer.package, lines: offer.lines, tax: offer.tax, totals: offer.totals, deposit: offer.deposit,
    consent: common.consent,
  });
}

/** Bound to the original offer, including add-ons the customer leaves out. */
export const offerContract = (common, offer, financing = null) => JSON.stringify({common, offer, financing: financing || null});

export const optionalSelections = offer => (offer.items || []).flatMap((item, index) => item.optional && item.selected ? [index] : []);
const round = (value, divisor) => Number((value + divisor / 2n) / divisor);
export function lineAmounts(line, tax) {
  const gross = round(BigInt(line.quantityMilli) * BigInt(line.unitCents), 1000n);
  const net = gross - round(BigInt(gross) * BigInt(line.discountBp), 10000n);
  const rate = Math.round(Number(tax) * 1000);
  return {net, tax: line.taxable ? round(BigInt(net) * BigInt(rate), 100000n) : 0};
}

/** Same integer line, tax and deposit arithmetic as the app. Selection contains only optional row indexes. */
export function selectedOffer(offer, selections = optionalSelections(offer)) {
  if (!offer.items) return offer;
  if (!Array.isArray(offer.items) || offer.items.length > 25 || !Array.isArray(selections)
    || selections.some((index, i) => !Number.isInteger(index) || !offer.items[index]?.optional || i > 0 && selections[i - 1] >= index)) throw Error('Review the optional item choices.');
  const items = offer.items.filter((item, index) => !item.optional || selections.includes(index));
  const lines = items.map(({description, quantityMilli, unitCents, discountBp, taxable}) => ({description, quantityMilli, unitCents, discountBp, taxable}));
  const totals = lines.reduce((total, line) => {
    const amount = lineAmounts(line, offer.tax);
    return {subtotal: total.subtotal + amount.net, tax: total.tax + amount.tax, total: total.total + amount.net + amount.tax};
  }, {subtotal: 0, tax: 0, total: 0});
  if (totals.total <= 0 || totals.total > 99999999) throw Error('Choose work with a total from 0.01 to 999,999.99.');
  let deposit = null;
  if (offer.deposit) {
    const cents = offer.deposit.percentage === null ? offer.deposit.cents : round(BigInt(totals.total) * BigInt(Math.round(offer.deposit.percentage * 100)), 10000n);
    if (cents < 1 || cents > totals.total) throw Error('The deposit exceeds this selection. Add an option or ask the business to adjust the deposit.');
    deposit = {cents, remainingCents: totals.total - cents, percentage: offer.deposit.percentage};
  }
  return {...offer, lines, totals, deposit};
}

/** Monthly illustrations mirror shared/financing.ts and always use the tax-included selected total. */
export function monthlyPaymentCents(totalCents, apr, months) {
  if (!Number.isSafeInteger(totalCents) || totalCents <= 0 || !Number.isInteger(months) || months < 1 || !(apr >= 0)) return 0;
  if (apr === 0) return Math.ceil(totalCents / months);
  const rate = apr / 100 / 12;
  return Math.ceil(totalCents * rate / (1 - Math.pow(1 + rate, -months)));
}
export function financingNote(plan, lang = 'en') {
  const rate = plan.apr === 0 ? (lang === 'fr' ? 'sans intérêt' : 'interest-free') : (lang === 'fr' ? 'à un TAP de ' + String(plan.apr).replace('.', ',') + ' %' : 'at ' + plan.apr + '% APR');
  return lang === 'fr' ? `Paiement mensuel donné à titre indicatif : ${plan.months} mois ${rate}, taxes comprises. Le financement est offert par un prêteur tiers et sous réserve d’approbation.`
    : `Monthly payment shown for illustration: ${plan.months} months ${rate}, on the total including tax. Financing is provided by a third-party lender and subject to approval.`;
}

/** Signature strokes on a 0–1000 grid as "x,y x,y|x,y …" (short enough for an email or text). */
export function packStrokes(strokes) { return strokes.map(s => s.map(p => p[0] + ',' + p[1]).join(' ')).join('|'); }
export function unpackStrokes(text) {
  if (typeof text !== 'string' || text.length > 12000 || !/^[0-9, |]+$/.test(text)) throw Error('The signature is damaged.');
  return text.split('|').map(s => s.split(' ').map(p => p.split(',').map(Number)));
}

export function approvalFragment(approval) { return '#a1.' + toBase64Url(JSON.stringify({v: 1, ...approval})); }
export function leadFragment(lead) { return '#l1.' + toBase64Url(JSON.stringify({v: 1, ...lead})); }

/** A short random reference so the same request opened twice is recorded once. */
export function requestId() { return [...crypto.getRandomValues(new Uint8Array(8))].map(b => b.toString(16).padStart(2, '0')).join(''); }

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export function money(cents, currency, fr = false) {
  return new Intl.NumberFormat(fr ? 'fr-CA' : currency === 'USD' ? 'en-US' : 'en-CA', {style: 'currency', currency}).format(cents / 100) + ' ' + currency;
}

// GST and the provincial tax as separate lines, as on the app's PDFs (shared/salesTax.ts taxParts; a test keeps the two
// the same). The province comes from the estimate's tax location; 14.975% alone can only be Quebec.
const provinces = [
  ['Quebec', '14.975', [['GST', 'TPS', '5'], ['QST', 'TVQ', '9.975']]],
  ['British Columbia', '12', [['GST', 'TPS', '5'], ['PST', 'TVP', '7']]],
  ['Manitoba', '12', [['GST', 'TPS', '5'], ['RST', 'TVD', '7']]],
  ['Saskatchewan', '11', [['GST', 'TPS', '5'], ['PST', 'TVP', '6']]],
];
export function taxParts(rate, taxCents, location = '', currency = 'CAD') {
  if (currency !== 'CAD' || !Number.isSafeInteger(taxCents) || taxCents < 0) return null;
  const thousandths = Math.round(Number(rate) * 1000);
  if (!Number.isFinite(thousandths) || thousandths <= 0) return null;
  const place = String(location || '').trim().toLowerCase();
  const match = provinces.find(([name, r]) => Math.round(Number(r) * 1000) === thousandths && place && place.includes(name.toLowerCase()))
    || (thousandths === 14975 ? provinces[0] : null);
  if (!match) return null;
  const [[l1, f1, r1], [l2, f2, r2]] = match[2], first = Math.round(taxCents * Math.round(Number(r1) * 1000) / thousandths);
  return [{label: l1, labelFr: f1, rate: r1, cents: first}, {label: l2, labelFr: f2, rate: r2, cents: taxCents - first}];
}
