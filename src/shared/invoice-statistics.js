(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory(require('./invoice-amounts'), require('./invoice-payments'));
  } else root.invoiceStatistics = factory(root.invoiceAmounts, root.invoicePayments);
})(globalThis, (amounts, payments) => {
  function summarize(records, year, month = '', today) {
    const prefix = `${year}${month ? `-${month}` : ''}-`;
    const result = {
      drafts: 0, issued: 0, sent: 0, partial: 0, paid: 0, overdue: 0,
      issuedCents: 0, paymentCents: 0, remainingCents: 0, overdueCents: 0
    };
    function add(key, value) {
      result[key] += value;
      if (!Number.isSafeInteger(result[key])) throw new Error('Die Statistiksumme ist zu groß.');
    }
    for (const record of records) {
      const { invoice, issued, sent } = record;
      const entries = record.payments || [];
      for (const payment of entries) {
        if (payment.date.startsWith(prefix)) add('paymentCents', payment.amountCents);
      }
      if (!invoice.invoiceDate.startsWith(prefix)) continue;
      if (!issued) {
        result.drafts++;
        continue;
      }
      const total = amounts.calculateInvoiceTotal(invoice.items).cents;
      const status = payments.paymentState(total, entries, invoice.dueDate, today);
      result.issued++;
      if (sent) result.sent++;
      if (status.status === 'partial') result.partial++;
      if (status.status === 'paid') result.paid++;
      if (status.overdue) {
        result.overdue++;
        add('overdueCents', status.remainingCents);
      }
      add('issuedCents', total);
      add('remainingCents', status.remainingCents);
    }
    return result;
  }

  function monthly(records, year) {
    const months = Array.from({ length: 12 }, (_, index) => ({
      month: String(index + 1).padStart(2, '0'), issuedCents: 0, paymentCents: 0
    }));
    function add(date, key, value) {
      if (!date.startsWith(`${year}-`)) return;
      const entry = months[Number(date.slice(5, 7)) - 1];
      if (!entry) return;
      entry[key] += value;
      if (!Number.isSafeInteger(entry[key])) throw new Error('Die Statistiksumme ist zu groß.');
    }
    for (const { invoice, issued, payments: entries = [] } of records) {
      for (const payment of entries) add(payment.date, 'paymentCents', payment.amountCents);
      if (issued) add(invoice.invoiceDate, 'issuedCents', amounts.calculateInvoiceTotal(invoice.items).cents);
    }
    return months;
  }
  return Object.freeze({ summarize, monthly });
});
