const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { summarize, monthly } = require('../src/shared/invoice-statistics');
const { loadInvoiceStatistics } = require('../src/main/invoice-statistics');
const { initializeFolder } = require('../src/main/storage');
const { saveInvoice } = require('../src/main/invoices');

function invoice(date, dueDate = '2027-01-01') {
  return {
    id: crypto.randomUUID(), invoiceDate: date, serviceDate: date,
    servicePeriodStart: '', servicePeriodEnd: '', dueDate,
    recipient: { name: 'Test', company: '', street: 'Weg 1', postalCode: '12345', city: 'Ort' },
    items: [{ description: 'Leistung', quantity: '1', unit: 'Stück', unitPriceCents: 10000 }]
  };
}

test('invoice statistics aggregation: periods, overlapping states, payments and due boundaries', () => {
  const records = [
    { invoice: invoice('2026-12-01', '2027-01-01'), issued: true, sent: true, payments: [{ date: '2027-01-02', amountCents: 4000 }] },
    { invoice: invoice('2026-12-02', '2026-12-01'), issued: true, sent: true, payments: [{ date: '2026-12-02', amountCents: 10000 }] },
    { invoice: invoice('2026-12-03', '2027-01-02'), issued: true, sent: false, payments: [] },
    { invoice: invoice('2026-12-04'), issued: false, sent: false, payments: [] },
    { invoice: invoice('2027-01-01'), issued: true, sent: false, payments: [{ date: '2027-01-02', amountCents: 1 }] }
  ];
  assert.deepEqual(summarize(records, '2026', '12', '2027-01-02'), {
    drafts: 1, issued: 3, sent: 2, partial: 1, paid: 1, overdue: 1,
    issuedCents: 30000, paymentCents: 10000, remainingCents: 16000, overdueCents: 6000
  });
  const january = summarize(records, '2027', '01', '2027-01-02');
  assert.equal(january.issuedCents, 10000);
  assert.equal(january.paymentCents, 4001);
  assert.equal(january.remainingCents, 9999);
  assert.equal(summarize(records, '2026', '', '2027-01-01').overdue, 0);
});

test('invoice statistics monthly series groups issued totals by invoice date and payments by payment date', () => {
  const records = [
    { invoice: invoice('2026-12-01'), issued: true, payments: [{ date: '2027-01-02', amountCents: 4000 }, { date: '2026-12-05', amountCents: 1000 }] },
    { invoice: invoice('2026-03-15'), issued: false, payments: [] },
    { invoice: invoice('2025-12-31'), issued: true, payments: [{ date: '2026-03-01', amountCents: 2500 }] }
  ];
  const series = monthly(records, '2026');
  assert.equal(series.length, 12);
  assert.deepEqual(series[11], { month: '12', issuedCents: 10000, paymentCents: 1000 });
  assert.deepEqual(series[2], { month: '03', issuedCents: 0, paymentCents: 2500 });
  assert.equal(series.reduce((sum, entry) => sum + entry.issuedCents, 0), summarize(records, '2026', '', '2026-12-31').issuedCents);
  assert.equal(series.reduce((sum, entry) => sum + entry.paymentCents, 0), summarize(records, '2026', '', '2026-12-31').paymentCents);
});

test('invoice statistics reads only the requested folder and reports missing or corrupt data', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'invoice-statistics-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const first = path.join(root, 'first');
  const second = path.join(root, 'second');
  await initializeFolder(first);
  await initializeFolder(second);
  const value = invoice('2026-12-01');
  await saveInvoice(first, value, null);
  assert.equal((await loadInvoiceStatistics(first)).length, 1);
  assert.deepEqual(await loadInvoiceStatistics(second), []);
  const history = path.join(first, 'invoices', 'email-attempts');
  await fs.mkdir(history, { recursive: true });
  const attempt = status => ({ id: crypto.randomUUID(), createdAt: '2027-01-01T12:00:00Z', to: 'x', pdfRevisionId: 'initial', result: '', status });
  await fs.writeFile(path.join(history, `${value.id}.json`), JSON.stringify([attempt('failed'), attempt('unclear'), attempt('accepted'), attempt('accepted')]));
  assert.equal((await loadInvoiceStatistics(first))[0].sent, true);
  await fs.writeFile(path.join(history, `${value.id}.json`), '{');
  await assert.rejects(loadInvoiceStatistics(first), /Versandhistorie/);
  await fs.rm(path.join(second, 'invoices'), { recursive: true });
  await assert.rejects(loadInvoiceStatistics(second), /ENOENT/);
});

test('invoice statistics rejects totals that cannot be represented cent-exactly', () => {
  const large = invoice('2026-12-01');
  large.items[0].unitPriceCents = Number.MAX_SAFE_INTEGER;
  assert.throws(() => summarize([
    { invoice: large, issued: true }, { invoice: large, issued: true }
  ], '2026', '', '2026-12-01'), /Statistiksumme ist zu groß/);
});
