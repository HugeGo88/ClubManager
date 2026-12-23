const fs = require('node:fs/promises');
const path = require('node:path');
const { listInvoices } = require('./invoices');
const { listAttempts } = require('./invoice-email');

async function loadInvoiceStatistics(folder) {
  await fs.readdir(path.join(folder, 'invoices'));
  const records = await listInvoices(folder);
  return Promise.all(records.map(async record => ({
    invoice: record.invoice,
    issued: Boolean(record.issued),
    payments: record.payments || [],
    sent: (await listAttempts(folder, record.invoice.id)).some(attempt => attempt.status === 'accepted')
  })));
}

module.exports = { loadInvoiceStatistics };
