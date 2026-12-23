const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { initializeFolder } = require('../src/main/storage');
const invoices = require('../src/main/invoices');
const email = require('../src/main/invoice-email');
const credentials = require('../src/main/email-credentials');

const smtpSettings = {
  host: 'localhost',
  port: 2525,
  tlsMode: 'none',
  username: '',
  senderName: 'Beispielverein',
  senderEmail: 'verein@example.test'
};

function draft(overrides = {}) {
  return {
    id: crypto.randomUUID(),
    invoiceDate: '2026-11-24',
    serviceDate: '2026-11-20',
    servicePeriodStart: '',
    servicePeriodEnd: '',
    dueDate: '2026-12-08',
    recipient: {
      name: 'Alex <Script>',
      company: '',
      street: 'Musterstraße 1',
      postalCode: '01234',
      city: 'Musterstadt',
      email: 'alex@example.test',
      countryCode: 'DE'
    },
    items: [{ description: 'Mitgliedsbeitrag', quantity: '1', unit: 'Stück', unitPriceCents: 10000 }],
    ...overrides
  };
}

async function savedDraft(t, recipientEmail = 'alex@example.test') {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'clubmanager-invoice-email-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  await initializeFolder(folder);
  const invoiceSettings = await invoices.loadInvoiceSettings(folder);
  await invoices.saveInvoiceSettings(folder, {
    ...invoiceSettings.settings,
    issuerName: 'Beispielverein',
    issuerStreet: 'Vereinsweg 1',
    issuerPostalCode: '12345',
    issuerCity: 'Musterstadt',
    issuerIdentifier: 'VR 1234',
    bankName: 'Beispielbank',
    iban: 'DE89370400440532013000',
    bic: 'COBADEFFXXX'
  }, invoiceSettings.revision);
  const invoice = draft({ recipient: { ...draft().recipient, email: recipientEmail } });
  const revision = await invoices.saveInvoice(folder, invoice, null);
  return { folder, invoice, revision };
}

async function issuedFolder(t, recipientEmail) {
  const { folder, invoice, revision } = await savedDraft(t, recipientEmail);
  const issued = await invoices.issueInvoice(folder, invoice.id, revision, async () => ({
    pdf: Buffer.from('%PDF-original-revision'),
    xml: '<Invoice />'
  }));
  return { folder, invoice, issued };
}

test('a rejected email release leaves the draft editable; acceptance or uncertainty locks the exact sent PDF', async t => {
  for (const outcome of ['rejected', 'accepted', 'unclear']) {
    const { folder, invoice, revision } = await savedDraft(t);
    await configure(folder);
    const pdf = Buffer.from(`%PDF-${outcome}`);
    const prepared = await email.previewRelease(folder, invoice.id, revision,
      async () => ({ pdf, xml: '<Invoice />' }));
    assert.equal((await invoices.listInvoices(folder))[0].issued, undefined);
    assert.deepEqual(await email.listAttempts(folder, invoice.id), []);
    let attachment;
    let concurrentChecks;
    const result = await email.release(folder, prepared, {
      confirmed: true,
      createTransport: () => ({
        async sendMail(message) {
          attachment = message.attachments[0].content;
          concurrentChecks = await Promise.allSettled([
            assert.rejects(invoices.saveInvoice(folder, invoice, revision), /anderen ClubManager/),
            assert.rejects(invoices.readInvoicePdf(folder, invoice.id), /Versand.*läuft/),
            invoices.listInvoices(folder).then(([record]) => assert.equal(record.emailReleasePending, true))
          ]);
          if (outcome === 'rejected') throw Object.assign(new Error(), { responseCode: 550 });
          if (outcome === 'unclear') throw new Error('connection closed after DATA');
          return { accepted: [message.to], rejected: [] };
        },
        close() {}
      })
    });
    assert.deepEqual(attachment, pdf);
    for (const check of concurrentChecks) if (check.status === 'rejected') throw check.reason;
    assert.equal(result.attempt.status, outcome);
    assert.equal((await email.listAttempts(folder, invoice.id))[0].status, outcome);
    if (outcome === 'rejected') {
      assert.equal((await invoices.listInvoices(folder))[0].issued, undefined);
      await invoices.saveInvoice(folder, { ...invoice, dueDate: '2026-12-09' }, revision);
    } else {
      await assert.rejects(invoices.saveInvoice(folder, invoice, revision), /ausgestellte Rechnung/);
      assert.deepEqual(await invoices.readInvoicePdf(folder, invoice.id), pdf);
    }
  }
});

test('a history write error after SMTP acceptance keeps the released invoice and its PDF', async t => {
  const { folder, invoice, revision } = await savedDraft(t);
  await configure(folder);
  const pdf = Buffer.from('%PDF-accepted');
  const prepared = await email.previewRelease(folder, invoice.id, revision, async () => ({ pdf, xml: '<Invoice />' }));
  const history = path.join(folder, 'invoices', 'email-attempts', `${invoice.id}.json`);
  const backup = `${history}.bak`;
  await assert.rejects(email.release(folder, prepared, {
    confirmed: true, createTransport: () => ({
      async sendMail(message) {
        await fs.rename(history, backup);
        await fs.mkdir(history);
        return { accepted: [message.to], rejected: [] };
      },
      close() {}
    })
  }), /hat die Nachricht angenommen, aber die Versandhistorie konnte nicht gespeichert werden.*Rechnungsfassung bleibt gesperrt/);
  await fs.rmdir(history);
  await fs.rename(backup, history);
  assert.equal((await email.listAttempts(folder, invoice.id))[0].status, 'unclear');
  await assert.rejects(invoices.saveInvoice(folder, invoice, revision), /ausgestellte Rechnung/);
  assert.deepEqual(await invoices.readInvoicePdf(folder, invoice.id), pdf);
});

async function configure(folder, overrides = {}) {
  const current = await email.loadSettings(folder);
  return email.saveSettings(folder, { ...smtpSettings, ...overrides }, current.revision);
}

test('stores SMTP configuration separately in each data folder and rejects stale saves', async t => {
  const first = await fs.mkdtemp(path.join(os.tmpdir(), 'clubmanager-email-config-'));
  const second = await fs.mkdtemp(path.join(os.tmpdir(), 'clubmanager-email-config-'));
  t.after(() => Promise.all([
    fs.rm(first, { recursive: true, force: true }),
    fs.rm(second, { recursive: true, force: true })
  ]));
  const initial = await email.loadSettings(first);
  assert.equal(initial.settings.tlsMode, 'starttls');
  const saved = await email.saveSettings(first, { ...smtpSettings, host: 'first.example.test' }, initial.revision);
  assert.equal((await email.loadSettings(second)).settings.host, '');
  assert.equal((await email.loadSettings(first)).settings.host, 'first.example.test');
  await assert.rejects(email.saveSettings(first, smtpSettings, initial.revision), /geändert/);
  assert.equal(saved.settings.host, 'first.example.test');
});

test('refuses plaintext fallback and stores only encrypted local credentials', async t => {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'clubmanager-email-credentials-'));
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'clubmanager-email-folder-'));
  const otherFolder = await fs.mkdtemp(path.join(os.tmpdir(), 'clubmanager-email-folder-'));
  t.after(() => Promise.all([
    fs.rm(userData, { recursive: true, force: true }),
    fs.rm(folder, { recursive: true, force: true }),
    fs.rm(otherFolder, { recursive: true, force: true })
  ]));
  const unavailable = {
    isAsyncEncryptionAvailable: async () => false,
    getSelectedStorageBackend: () => 'basic_text',
    encryptStringAsync: async value => Buffer.from(value),
    decryptStringAsync: async value => ({ result: value.toString(), shouldReEncrypt: false })
  };
  await assert.rejects(credentials.setCredential(userData, folder, 'secret-password', unavailable), /betriebssystemgeschützte/);
  await assert.rejects(fs.access(credentials.credentialFile(userData)));
  const secureMock = {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: async value => Buffer.from(`encrypted:${value}`),
    decryptStringAsync: async value => ({
      result: value.toString().replace(/^encrypted:/, ''), shouldReEncrypt: false
    })
  };
  await credentials.setCredential(userData, folder, 'secret-password', secureMock);
  const stored = await fs.readFile(credentials.credentialFile(userData), 'utf8');
  assert.equal(stored.includes('secret-password'), false);
  assert.equal(await credentials.getCredential(userData, folder, secureMock), 'secret-password');
  assert.equal(await credentials.getCredential(userData, otherFolder, secureMock), null);
});

test('rolls back local credentials when shared SMTP settings cannot be saved', async t => {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'clubmanager-email-rollback-'));
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'clubmanager-email-folder-'));
  t.after(() => Promise.all([
    fs.rm(userData, { recursive: true, force: true }),
    fs.rm(folder, { recursive: true, force: true })
  ]));
  const secureMock = {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: async value => Buffer.from(`encrypted:${value}`),
    decryptStringAsync: async value => ({
      result: value.toString().replace(/^encrypted:/, ''), shouldReEncrypt: false
    })
  };
  await credentials.setCredential(userData, folder, 'previous-password', secureMock);
  const current = await email.loadSettings(folder);
  await assert.rejects(email.saveSettings(folder, smtpSettings, current.revision, 'replacement-password', {
    userData,
    safeStorage: secureMock,
    writeSettings: async () => { throw new Error('settings write failed'); }
  }), /settings write failed/);
  assert.equal(await credentials.getCredential(userData, folder, secureMock), 'previous-password');
  assert.equal((await email.loadSettings(folder)).revision, null);
});

test('previews a specific issued PDF revision with escaped HTML and a plain-text alternative', async t => {
  const { folder, invoice, issued } = await issuedFolder(t);
  await configure(folder);
  const preview = await email.preview(folder, invoice.id, issued.issued.pdfRevisions[0].id, null);
  assert.equal(preview.to, 'alex@example.test');
  assert.match(preview.subject, /Rechnung/);
  assert.match(preview.html, /Alex &lt;Script&gt;/);
  assert.doesNotMatch(preview.html, /<Script>/);
  assert.match(preview.text, /Alex <Script>/);
  assert.equal(preview.pdfRevisionId, 'initial');
  assert.equal(preview.credentialRequired, false);
  await assert.rejects(email.preview(folder, 'not-a-uuid', null, null), /ungültige|nicht gefunden/i);
});

test('prevents sending when the recipient, configuration or saved PDF is invalid', async t => {
  const empty = await issuedFolder(t, '');
  await configure(empty.folder);
  await assert.rejects(email.preview(empty.folder, empty.invoice.id, 'initial', null), /gültige Empfänger/);
  const malformed = await issuedFolder(t, 'alex@example.test,');
  const settings = await configure(malformed.folder);
  await assert.rejects(email.preview(malformed.folder, malformed.invoice.id, 'initial', null), /gültige Empfänger/);
  await assert.rejects(email.send(malformed.folder, malformed.invoice.id, 'initial', null, {
    confirmed: true,
    settingsRevision: settings.revision,
    createTransport: () => assert.fail('An invalid recipient must not reach the SMTP transport')
  }), /gültige Empfänger/);
  assert.deepEqual(await email.listAttempts(malformed.folder, malformed.invoice.id), []);
  const missingConfig = await issuedFolder(t);
  await assert.rejects(email.preview(missingConfig.folder, missingConfig.invoice.id, 'initial', null), /SMTP- und Absenderdaten/);
  const unreadable = await issuedFolder(t);
  await configure(unreadable.folder);
  await fs.rm(path.join(unreadable.folder, 'invoices', 'pdf', `${unreadable.invoice.id}.pdf`));
  await assert.rejects(email.preview(unreadable.folder, unreadable.invoice.id, 'initial', null), /PDF|Datei|nicht gefunden/i);
});

test('requires explicit confirmation and persists SMTP acceptance with the exact stored PDF bytes', async t => {
  const { folder, invoice, issued } = await issuedFolder(t);
  const saved = await configure(folder);
  let sent;
  const createTransport = () => ({
    async sendMail(message) {
      sent = message;
      return { accepted: [message.to], rejected: [], response: '250 accepted' };
    },
    close() {}
  });
  await assert.rejects(email.send(folder, invoice.id, 'initial', null, {
    settingsRevision: saved.revision, createTransport
  }), /ausdrücklich/);
  assert.deepEqual(await email.listAttempts(folder, invoice.id), []);

  const result = await email.send(folder, invoice.id, 'initial', null, {
    confirmed: true,
    settingsRevision: saved.revision,
    createTransport
  });
  assert.equal(result.attempt.status, 'accepted');
  assert.match(result.attempt.result, /SMTP-Server hat die Nachricht angenommen/);
  assert.match(sent.html, /<html lang="de">/);
  assert.match(sent.text, /Mit freundlichen Grüßen/);
  assert.deepEqual(sent.attachments[0].content, await invoices.readInvoicePdf(folder, invoice.id, 'initial'));
  assert.equal(result.attempt.pdfRevisionId, issued.issued.pdfRevisions[0].id);
  assert.equal((await email.listAttempts(folder, invoice.id)).length, 1);
});

test('distinguishes explicit SMTP rejection from an ambiguous transport result', async t => {
  const { folder, invoice } = await issuedFolder(t);
  const saved = await configure(folder);
  const createTransport = error => () => ({
    async sendMail() { throw error; },
    close() {}
  });
  const rejected = await email.send(folder, invoice.id, 'initial', null, {
    confirmed: true,
    settingsRevision: saved.revision,
    createTransport: createTransport(Object.assign(new Error('rejected'), { responseCode: 550 }))
  });
  assert.equal(rejected.attempt.status, 'rejected');
  const failed = await email.send(folder, invoice.id, 'initial', null, {
    confirmed: true,
    settingsRevision: saved.revision,
    createTransport: createTransport(Object.assign(new Error('connection refused'), {
      command: 'CONN', code: 'ECONNREFUSED'
    }))
  });
  assert.equal(failed.attempt.status, 'failed');
  const timeout = await email.send(folder, invoice.id, 'initial', null, {
    confirmed: true,
    settingsRevision: saved.revision,
    createTransport: createTransport(Object.assign(new Error('connection timed out'), {
      command: 'CONN', code: 'ETIMEDOUT'
    }))
  });
  assert.equal(timeout.attempt.status, 'failed');
  const unclear = await email.send(folder, invoice.id, 'initial', null, {
    confirmed: true,
    settingsRevision: saved.revision,
    createTransport: createTransport(new Error('connection ended'))
  });
  assert.equal(unclear.attempt.status, 'unclear');
  assert.deepEqual((await email.listAttempts(folder, invoice.id)).map(attempt => attempt.status),
    ['rejected', 'failed', 'failed', 'unclear']);
});

test('new sends keep the updated address after payments and redesign, while retries keep the original recipient and PDF', async t => {
  const { folder, invoice, issued } = await issuedFolder(t);
  const saved = await configure(folder);
  const first = await email.send(folder, invoice.id, 'initial', null, {
    confirmed: true, settingsRevision: saved.revision,
    createTransport: () => ({
      async sendMail() { throw new Error('connection ended'); },
      close() {}
    })
  });
  const address = 'billing@example.test';
  const updated = await email.saveRecipient(folder, invoice.id, issued.revision, address);
  const payment = await invoices.recordInvoicePayment(folder, invoice.id, updated.revision, {
    date: '2026-11-25', amountCents: 5000
  });
  const redesigned = await invoices.redesignInvoice(folder, invoice.id, payment.revision, async () => ({
    pdf: Buffer.from('%PDF-redesigned'),
    xml: '<Invoice />'
  }));
  assert.equal((await email.preview(folder, invoice.id, redesigned.issued.pdfRevisions[1].id, null)).to, address);
  await assert.rejects(email.preview(folder, invoice.id, redesigned.issued.pdfRevisions[1].id, first.attempt.id), /ursprüngliche PDF-Revision/);
  const preview = await email.preview(folder, invoice.id, first.attempt.pdfRevisionId, first.attempt.id);
  assert.equal(preview.pdfRevisionId, first.attempt.pdfRevisionId);
  assert.equal(preview.retryAttemptId, first.attempt.id);
  assert.equal(preview.to, first.attempt.to);
  let attachment;
  const retry = await email.send(folder, invoice.id, preview.pdfRevisionId, first.attempt.id, {
    confirmed: true, settingsRevision: preview.settingsRevision,
    createTransport: () => ({
      async sendMail(message) {
        attachment = message.attachments[0].content;
        return { accepted: [message.to], rejected: [] };
      },
      close() {}
    })
  });
  assert.equal(retry.attempt.retryOf, first.attempt.id);
  assert.equal(retry.attempt.pdfRevisionId, 'initial');
  assert.equal(retry.attempt.to, first.attempt.to);
  assert.deepEqual(attachment, await invoices.readInvoicePdf(folder, invoice.id, 'initial'));
});

test('changing the saved dispatch address invalidates an earlier confirmation and rejects stale edits', async t => {
  const { folder, invoice, issued } = await issuedFolder(t);
  await configure(folder);
  const preview = await email.preview(folder, invoice.id, 'initial', null);
  await email.saveRecipient(folder, invoice.id, issued.revision, 'billing@example.test');
  await assert.rejects(email.saveRecipient(folder, invoice.id, issued.revision, 'other@example.test'), /geändert/);
  await assert.rejects(email.send(folder, invoice.id, 'initial', null, {
    confirmed: true, settingsRevision: preview.settingsRevision, expectedRecipient: preview.to,
    createTransport: () => assert.fail('A stale confirmation must not reach SMTP')
  }), /Versandadresse hat sich seit der Vorschau geändert/);
  assert.deepEqual(await email.listAttempts(folder, invoice.id), []);
});

test('refuses to send a stale preview after SMTP settings change', async t => {
  const { folder, invoice, issued } = await issuedFolder(t);
  const before = await configure(folder);
  await email.saveSettings(folder, { ...before.settings, senderName: 'Geänderter Verein' }, before.revision);
  let transportCreated = false;
  await assert.rejects(email.send(folder, invoice.id, issued.issued.pdfRevisions[0].id, null, {
    confirmed: true,
    settingsRevision: before.revision,
    createTransport: () => { transportCreated = true; }
  }), /E-Mail-Einstellungen haben sich/);
  assert.equal(transportCreated, false);
});
