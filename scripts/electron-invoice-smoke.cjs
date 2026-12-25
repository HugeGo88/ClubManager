process.env.TZ = 'Europe/Berlin';

const { app, dialog, safeStorage } = require('electron');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { invoiceDraftSmoke, invoicePaymentSmoke } = require('./electron-smoke.cjs');

let root;
process.on('exit', () => {
  if (root) fsSync.rmSync(root, { recursive: true, force: true });
});

const timeout = setTimeout(() => {
  console.error('Electron invoice smoke test timed out.');
  app.exit(1);
}, 60000);

async function runInvoiceRestartSmoke(rootPath, invoiceId, paidInvoiceId, emailAttemptCount) {
  const output = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-sandbox', path.join(__dirname, 'electron-folder-recovery-smoke.cjs')], {
      env: {
        ...process.env,
        CLUBMANAGER_SMOKE_ROOT: rootPath,
        CLUBMANAGER_RECOVERY_MODE: 'invoice-restart-check',
        CLUBMANAGER_INVOICE_ID: invoiceId,
        CLUBMANAGER_PAID_INVOICE_ID: paidInvoiceId,
        CLUBMANAGER_INVOICE_EMAIL_ATTEMPTS: String(emailAttemptCount)
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', code => {
      if (code === 0) resolve(stdout + stderr);
      else reject(new Error(`Invoice restart smoke test failed (${code}):\n${stdout}${stderr}`));
    });
  });
  assert.match(output, /Electron invoice restart smoke test passed:/);
  process.stdout.write(output);
}

async function startSmtpTestServer() {
  const sessions = [];
  const held = [];
  let mode = 'accept';
  const server = net.createServer(socket => {
    const session = { envelopeFrom: '', envelopeTo: '', message: '' };
    sessions.push(session);
    socket.setEncoding('utf8');
    socket.write('220 local-test ESMTP\r\n');
    let input = '';
    let readingMessage = false;
    const lines = [];
    socket.on('data', chunk => {
      input += chunk;
      while (input.includes('\n')) {
        const newline = input.indexOf('\n');
        const line = input.slice(0, newline).replace(/\r$/, '');
        input = input.slice(newline + 1);
        if (readingMessage) {
          if (line === '.') {
            readingMessage = false;
            session.message = `${lines.join('\r\n')}\r\n`;
            if (mode === 'unclear') {
              socket.destroy();
              return;
            }
            if (mode === 'hold') {
              held.push(() => socket.write('250 2.0.0 message accepted\r\n'));
              return;
            }
            socket.write('250 2.0.0 message accepted\r\n');
          } else {
            lines.push(line.startsWith('..') ? line.slice(1) : line);
          }
        } else if (/^EHLO /i.test(line) || /^HELO /i.test(line)) {
          socket.write('250-local-test\r\n250 AUTH PLAIN LOGIN\r\n');
        } else if (/^AUTH PLAIN /i.test(line)) {
          const auth = Buffer.from(line.split(' ')[2], 'base64').toString();
          session.authentication = auth;
          socket.write('235 2.7.0 authenticated\r\n');
        } else if (/^AUTH LOGIN/i.test(line)) {
          socket.write('504 5.5.4 PLAIN authentication expected\r\n');
        } else if (/^MAIL FROM:/i.test(line)) {
          session.envelopeFrom = line.slice(line.indexOf(':') + 1).trim().replace(/^<|>$/g, '');
          socket.write('250 2.1.0 sender accepted\r\n');
        } else if (/^RCPT TO:/i.test(line)) {
          session.envelopeTo = line.slice(line.indexOf(':') + 1).trim().replace(/^<|>$/g, '');
          socket.write(mode === 'reject'
            ? '550 5.1.1 recipient rejected\r\n'
            : '250 2.1.5 recipient accepted\r\n');
        } else if (/^DATA$/i.test(line)) {
          readingMessage = true;
          socket.write('354 send message\r\n');
        } else if (/^QUIT$/i.test(line)) {
          socket.write('221 2.0.0 bye\r\n');
          socket.end();
        } else if (/^RSET$/i.test(line) || /^NOOP$/i.test(line)) {
          socket.write('250 2.0.0 ok\r\n');
        } else {
          socket.write('500 5.5.1 command not recognized\r\n');
        }
      }
    });
    socket.on('error', () => {});
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    port: server.address().port,
    sessions,
    setMode(value) { mode = value; },
    async waitForHeld() {
      for (let i = 0; i < 200; i++) {
        if (held.length) return;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error('The controlled SMTP server did not reach the delayed acceptance point.');
    },
    releaseHeld() {
      for (const release of held.splice(0)) release();
    },
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  };
}

function extractAttachedPdf(message) {
  const attachmentStart = message.toLowerCase().indexOf('content-disposition: attachment');
  const bodyStart = message.indexOf('\r\n\r\n', attachmentStart);
  const boundaryStart = message.indexOf('\r\n--', bodyStart + 4);
  if (attachmentStart === -1 || bodyStart === -1 || boundaryStart === -1) {
    throw new Error('The SMTP message did not contain a PDF attachment.');
  }
  return Buffer.from(message.slice(bodyStart + 4, boundaryStart).replace(/\s/g, ''), 'base64');
}

async function invoiceEmailReleaseSmoke(window, server, folder, source) {
  const invoice = { ...source, id: randomUUID(),
    recipient: { ...source.recipient, name: 'Freigabetest', email: 'release@example.test' } };
  const base = { folder };
  await window.webContents.executeJavaScript(
    `window.club.saveInvoice(${JSON.stringify(invoice)}, null, ${JSON.stringify(base)})`);
  const screen = `async test => {
    for (let i = 0; i < 400; i++) {
      if (!document.body.inert && test()) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('Timed out waiting for the invoice release UI');
  }`;
  server.setMode('reject');
  const before = server.sessions.length;
  await window.webContents.executeJavaScript(`(async () => {
    const waitFor = ${screen};
    document.querySelector('[data-view="invoices"]').click();
    const draft = () => document.querySelector('[data-action="select-invoice"][data-id="${invoice.id}"]');
    await waitFor(draft);
    draft().click();
    await waitFor(() => document.querySelector('[data-action="prepare-invoice-email"]:enabled'));
    if (document.querySelector('[data-action="download-invoice-pdf"]')) {
      throw new Error('A draft must not offer a final PDF download');
    }
    document.querySelector('[data-action="prepare-invoice-email"]').click();
    await waitFor(() => document.querySelector('[data-email-confirm]'));
    if (!document.querySelector('[data-action="confirm-invoice-email"]').disabled) {
      throw new Error('Invoice release must require explicit confirmation');
    }
  })()`);
  assert.equal(server.sessions.length, before, 'Draft preview alone must not send');

  const confirm = `() => {
    const checkbox = document.querySelector('[data-email-confirm]');
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('[data-action="confirm-invoice-email"]').click();
  }`;
  await window.webContents.executeJavaScript(`(async () => {
    const waitFor = ${screen};
    (${confirm})();
    await waitFor(() => document.querySelector('.notice.error')?.textContent.includes('Die Rechnung bleibt ein Entwurf'));
    const due = document.querySelector('[data-invoice-field="dueDate"]:enabled');
    if (!due) throw new Error('A rejection must leave the draft editable');
    due.value = '2027-01-15';
    due.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('[data-action="save-invoice"]').click();
    await waitFor(() => document.querySelector('[data-action="prepare-invoice-email"]:enabled'));
  })()`);

  server.setMode('accept');
  await window.webContents.executeJavaScript(`(async () => {
    const waitFor = ${screen};
    document.querySelector('[data-action="prepare-invoice-email"]').click();
    await waitFor(() => document.querySelector('[data-email-confirm]'));
    (${confirm})();
    await waitFor(() => document.querySelector('.notice')?.textContent.includes('Die Rechnung wurde freigegeben'));
    if (!document.querySelector('[data-invoice-field="dueDate"]:disabled') ||
        !document.querySelector('[data-action="download-invoice-pdf"]')) {
      throw new Error('SMTP acceptance must lock the reviewed invoice and enable PDF download');
    }
  })()`);
  assert.equal(server.sessions.length, before + 2);
  assert.equal(server.sessions.at(-1).envelopeTo, 'release@example.test');
  const pdf = Buffer.from(await window.webContents.executeJavaScript(
    `window.club.readInvoicePdf(${JSON.stringify(invoice.id)}, ${JSON.stringify(base)})`));
  assert.deepEqual(extractAttachedPdf(server.sessions.at(-1).message), pdf);
}

async function invoiceStatisticsSmoke(window, folder, secondFolder) {
  const firstId = randomUUID();
  const paidId = randomUUID();
  const draftId = randomUUID();
  const januaryId = randomUUID();
  const paymentId = randomUUID();
  function record(id, invoiceDate, dueDate, issued, payments = []) {
    return {
      version: 1,
      invoice: {
        id, invoiceDate, dueDate, serviceDate: invoiceDate, servicePeriodStart: '', servicePeriodEnd: '',
        recipient: { name: 'Statistik', company: '', street: 'Weg 1', postalCode: '12345', city: 'Ort' },
        items: [{ description: 'Leistung', quantity: '1', unit: 'Stück', unitPriceCents: 10000 }]
      },
      ...(issued ? { issued: { number: 'RE-2001-1', pdfRevision: 'a'.repeat(64), issuedAt: '2001-12-01T12:00:00Z', snapshot: {} } } : {}),
      ...(payments.length ? { payments } : {})
    };
  }
  const partial = record(firstId, '2001-12-01', '2002-01-09', true,
    [{ id: paymentId, date: '2002-01-02', amountCents: 4000 }]);
  const paid = record(paidId, '2001-12-02', '2001-12-15', true,
    [{ id: randomUUID(), date: '2001-12-03', amountCents: 10000 }]);
  const draft = record(draftId, '2001-12-03', '2002-01-10', false);
  const january = record(januaryId, '2002-01-01', '2002-01-10', true, [
    { id: randomUUID(), date: '2002-01-03', amountCents: 500 },
    { id: randomUUID(), date: '2002-01-04', amountCents: 500 }
  ]);
  for (const item of [partial, paid, draft, january]) {
    await fs.writeFile(path.join(folder, 'invoices', `${item.invoice.id}.json`), JSON.stringify(item));
  }
  await fs.writeFile(path.join(secondFolder, 'invoices', `${januaryId}.json`), JSON.stringify(january));
  const attempts = path.join(folder, 'invoices', 'email-attempts');
  await fs.mkdir(attempts, { recursive: true });
  const attempt = status => ({ id: randomUUID(), createdAt: '2002-01-05T12:00:00Z', to: 'test@example.invalid', pdfRevisionId: 'initial', result: '', status });
  const attemptFile = path.join(attempts, `${firstId}.json`);
  await fs.writeFile(attemptFile, JSON.stringify([attempt('failed'), attempt('unclear'), attempt('accepted'), attempt('accepted')]));
  await fs.writeFile(path.join(attempts, `${paidId}.json`), JSON.stringify([attempt('accepted')]));
  await fs.writeFile(path.join(attempts, `${januaryId}.json`), JSON.stringify([attempt('failed'), attempt('unclear')]));
  await window.webContents.executeJavaScript(`(async () => {
        const RealDate = Date;
        window.Date = class extends RealDate {
          constructor(...args) { super(...(args.length ? args : ['2002-01-10T12:00:00'])); }
          static now() { return new RealDate('2002-01-10T12:00:00').getTime(); }
        };
        const wait = async fn => {
          for (let i = 0; i < 200; i++) {
            if (await fn()) return;
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          throw new Error('Timed out waiting for invoice statistics: ' + JSON.stringify({
            content: document.querySelector('#app').textContent,
            nav: document.querySelector('[data-view="invoice-statistics"]').outerHTML,
            inert: document.body.inert
          }));
        };
        const select = (selector, value) => {
          const input = document.querySelector(selector);
          input.value = value;
          input.dispatchEvent(new Event('change', { bubbles: true }));
        };
        const expect = (key, value) => {
          const actual = document.querySelector('[data-invoice-stat="' + key + '"]')?.textContent;
          if (actual !== value) throw new Error(key + ': expected ' + value + ', got ' + actual);
        };
        if (document.querySelectorAll('#invoice-subnav [data-view="invoice-statistics"]').length !== 1) throw new Error('Expected exactly one invoice statistics navigation item');
        document.querySelector('[data-view="invoice-statistics"]').click();
        await wait(() => document.querySelector('[data-invoice-stat="issued"]'));
        select('[data-invoice-stat-year]', '2001');
        select('[data-invoice-stat-month]', '12');
        for (const [key, value] of Object.entries({
          drafts: '1', issued: '2', sent: '2', partial: '1', paid: '1', overdue: '1',
          issuedCents: '200,00 €', paymentCents: '100,00 €', remainingCents: '60,00 €', overdueCents: '60,00 €'
        })) expect(key, value);
        if (document.querySelectorAll('[data-invoice-chart] [data-invoice-chart-bar$="-issuedCents"]').length !== 12) throw new Error('Expected twelve monthly issued bars');
        if (!document.querySelector('[data-invoice-chart-highlight="12"]') || document.querySelectorAll('[data-invoice-chart-highlight]').length !== 1) throw new Error('Expected only December highlighted');
        if (!document.querySelector('[data-invoice-chart-bar="12-paymentCents"] title')?.textContent.includes('100,00 €')) throw new Error('December payment bar tooltip is wrong');
        for (const card of document.querySelectorAll('.statistics-summary .card')) {
          for (const text of card.querySelectorAll('h2, strong')) {
            if (text.scrollWidth > card.clientWidth) throw new Error('Statistics card text overflows: ' + text.textContent);
          }
        }
        select('[data-invoice-stat-year]', '2002');
        select('[data-invoice-stat-month]', '01');
        expect('issued', '1'); expect('sent', '0'); expect('paymentCents', '50,00 €');
        expect('remainingCents', '90,00 €'); expect('overdue', '0');
        select('[data-invoice-stat-year]', '2001');
        select('[data-invoice-stat-month]', '12');
        const folder = await window.club.getFolder();
        let current = (await window.club.listInvoices()).find(item => item.invoice.id === ${JSON.stringify(firstId)});
        let updated = await window.club.updateInvoicePayment(current.invoice.id, ${JSON.stringify(paymentId)}, { date: '2002-01-02', amountCents: 3000 }, current.revision, { folder });
        document.querySelector('[data-action="refresh-invoice-statistics"]').click();
        await wait(() => document.querySelector('[data-invoice-stat="remainingCents"]')?.textContent === '70,00 €');
        updated = await window.club.deleteInvoicePayment(current.invoice.id, ${JSON.stringify(paymentId)}, updated.revision, { folder });
        document.querySelector('[data-action="refresh-invoice-statistics"]').click();
        await wait(() => document.querySelector('[data-invoice-stat="remainingCents"]')?.textContent === '100,00 €');
        await window.club.recordInvoicePayment(current.invoice.id, { date: '2002-01-02', amountCents: 4000 }, updated.revision, { folder });
        current = (await window.club.listInvoices()).find(item => item.invoice.id === ${JSON.stringify(paidId)});
        try {
          await window.club.deleteInvoicePayment(current.invoice.id, current.payments[0].id, current.revision, { folder });
          throw new Error('Paid invoice accepted an illegal correction');
        } catch (error) {
          if (!error.message.includes('endgültig gesperrt')) throw error;
        }
        document.querySelector('[data-action="refresh-invoice-statistics"]').click();
        await wait(() => document.querySelector('[data-invoice-stat="remainingCents"]')?.textContent === '60,00 €');
        select('[data-folder-switcher]', ${JSON.stringify(secondFolder)});
        await wait(async () => await window.club.getFolder() === ${JSON.stringify(secondFolder)} && !document.body.inert);
        expect('issued', '0'); expect('remainingCents', '0,00 €');
      })()`);
  await fs.rm(path.join(secondFolder, 'invoices'), { recursive: true });
  await window.webContents.executeJavaScript(`(async () => {
        document.querySelector('[data-action="refresh-invoice-statistics"]').click();
        for (let i = 0; i < 200; i++) {
          if (document.querySelector('[role="alert"]')?.textContent.includes('Statistik konnte nicht geladen werden')) return;
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        throw new Error('Missing invoice folder must be reported');
      })()`);
}

async function invoiceEmailSmoke(window, folder, invoiceId, userData) {
  const server = await startSmtpTestServer();
  try {
    const current = await window.webContents.executeJavaScript('window.club.getEmailSettings()');
    const secureBackend = await safeStorage.isAsyncEncryptionAvailable() &&
      (process.platform !== 'linux' || ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(safeStorage.getSelectedStorageBackend()));
    const settings = {
      ...current.settings,
      host: '127.0.0.1',
      port: server.port,
      tlsMode: 'none',
      username: secureBackend ? 'clubmanager-smoke' : '',
      senderName: 'Testverein',
      senderEmail: 'verein@example.test'
    };
    let saved;
    if (secureBackend) {
      saved = await window.webContents.executeJavaScript(`window.club.saveEmailSettings(
        ${JSON.stringify(settings)}, 'smtp-local-test-password', false,
        { folder: ${JSON.stringify(folder)}, revision: ${JSON.stringify(current.revision) } })`);
      const contents = await fs.readFile(path.join(userData, 'email-credentials.json'), 'utf8');
      assert.equal(contents.includes('smtp-local-test-password'), false, 'SMTP passwords must not be written in plaintext');
      const encrypted = Object.values(JSON.parse(contents))[0];
      assert.equal((await safeStorage.decryptStringAsync(Buffer.from(encrypted, 'base64'))).result, 'smtp-local-test-password');
    } else {
      await assert.rejects(window.webContents.executeJavaScript(`window.club.saveEmailSettings(
        ${JSON.stringify({ ...settings, username: 'clubmanager-smoke' })}, 'smtp-local-test-password', false,
        { folder: ${JSON.stringify(folder)}, revision: ${JSON.stringify(current.revision) } })`),
      /betriebssystemgeschützte Passwortablage/);
      await assert.rejects(fs.access(path.join(userData, 'email-credentials.json')));
      saved = await window.webContents.executeJavaScript(`window.club.saveEmailSettings(
        ${JSON.stringify(settings)}, '', false,
        { folder: ${JSON.stringify(folder)}, revision: ${JSON.stringify(current.revision) } })`);
    }

    assert.equal(saved.settings.host, '127.0.0.1');

    const invoice = (await window.webContents.executeJavaScript('window.club.listInvoices()'))
      .find(item => item.invoice.id === invoiceId);
    assert.ok(invoice?.issued, 'The test invoice must be issued');
    assert.equal(invoice.invoice.recipient.email, '');
    const revisions = invoice.issued.pdfRevisions;
    const folderArg = JSON.stringify({ folder });
    const invoiceArg = JSON.stringify(invoiceId);
    const firstRevision = JSON.stringify(revisions[0].id);
    const originalPdf = Buffer.from(await window.webContents.executeJavaScript(
      `window.club.readInvoicePdf(${invoiceArg}, ${folderArg}, ${firstRevision})`));

    await window.webContents.executeJavaScript(`(async () => {
      const input = document.querySelector('[data-invoice-email-recipient]');
      if (!input || input.disabled || input.value !== '') {
        throw new Error('An issued invoice without an email address must allow setting a dispatch address');
      }
      const fill = value => {
        const field = document.querySelector('[data-invoice-email-recipient]');
        field.value = value;
        field.dispatchEvent(new Event('input', { bubbles: true }));
      };
      fill('alex@example.test,');
      document.querySelector('[data-action="save-invoice-email-recipient"]').click();
      const waitForNotice = async text => {
        for (let i = 0; i < 200; i++) {
          if (!document.body.inert && document.querySelector('.notice')?.textContent.includes(text)) return;
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        throw new Error('Missing email address notice: ' + text);
      };
      await waitForNotice('gültige Empfänger-E-Mail-Adresse');
      fill('alex@example.test');
      document.querySelector('[data-action="save-invoice-email-recipient"]').click();
      await waitForNotice('Versandadresse gespeichert');
    })()`);
    assert.equal(server.sessions.length, 0, 'Saving the address must not send an email');
    const updated = (await window.webContents.executeJavaScript('window.club.listInvoices()'))
      .find(item => item.invoice.id === invoiceId);
    assert.deepEqual(updated.invoice, invoice.invoice, 'The original invoice data must remain unchanged');
    assert.deepEqual(updated.issued, invoice.issued, 'The issued snapshot and PDF revisions must remain unchanged');
    assert.deepEqual(Buffer.from(await window.webContents.executeJavaScript(
      `window.club.readInvoicePdf(${invoiceArg}, ${folderArg}, ${firstRevision})`)), originalPdf);

    let preview = await window.webContents.executeJavaScript(
      `window.club.previewInvoiceEmail(${invoiceArg}, ${firstRevision}, null, ${folderArg})`);
    assert.equal(preview.to, 'alex@example.test');
    await assert.rejects(window.webContents.executeJavaScript(
      `window.club.sendInvoiceEmail(${JSON.stringify(preview.token)}, false)`), /ausdrücklich/);
    assert.equal(server.sessions.length, 0, 'A preview without confirmation must not connect to SMTP');

    const uiResult = await window.webContents.executeJavaScript(`(async () => {
      const waitFor = async test => {
        for (let i = 0; i < 200; i++) {
          const result = await test();
          if (result) return result;
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        throw new Error('Timed out waiting for the invoice email review UI');
      };
      document.querySelector('[data-view="invoices"]').click();
      const invoiceButton = await waitFor(() =>
        document.querySelector('[data-action="select-invoice"][data-id="${invoiceId}"]'));
      if (!invoiceButton.classList.contains('selected')) invoiceButton.click();
      await waitFor(() => document.querySelector('[data-action="prepare-invoice-email"]'));
      const revision = document.querySelector('[data-invoice-pdf-revision]');
      revision.value = ${firstRevision};
      revision.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('[data-action="prepare-invoice-email"]').click();
      const confirmation = await waitFor(() => document.querySelector('[data-email-confirm]'));
      const send = document.querySelector('[data-action="confirm-invoice-email"]');
      if (!send.disabled ||
          !document.querySelector('textarea[readonly][rows="8"]')?.value.includes('<html lang="de">') ||
          !document.querySelector('textarea[readonly][rows="6"]')?.value.includes('Guten Tag') ||
          !document.querySelector('.content')?.textContent.includes('alex@example.test') ||
          !document.querySelector('.content')?.textContent.includes(${firstRevision})) {
        throw new Error('The recipient, both message formats, PDF revision and explicit confirmation must be reviewable before sending');
      }
      confirmation.checked = true;
      confirmation.dispatchEvent(new Event('change', { bubbles: true }));
      if (send.disabled) throw new Error('The explicit confirmation must enable the send action');
      send.click();
      await waitFor(() => !document.body.inert &&
        document.querySelector('.notice')?.textContent.includes('SMTP-Server hat die Nachricht angenommen'));
      return { message: document.querySelector('.notice').textContent };
    })()`);
    assert.match(uiResult.message, /SMTP-Server hat die Nachricht angenommen/);
    let sent = {
      attempt: (await window.webContents.executeJavaScript(
        `window.club.listInvoiceEmailAttempts(${invoiceArg}, ${folderArg})`)).at(-1)
    };
    assert.equal(sent.attempt.status, 'accepted');
    assert.equal(server.sessions[0].envelopeTo, 'alex@example.test');
    assert.equal(server.sessions[0].envelopeFrom, 'verein@example.test');
    assert.match(server.sessions[0].message, /^Subject:.*Rechnung/m);
    assert.match(server.sessions[0].message, /Content-Type: text\/plain/i);
    assert.match(server.sessions[0].message, /Content-Type: text\/html/i);
    assert.match(server.sessions[0].message, /Guten Tag/);
    assert.deepEqual(extractAttachedPdf(server.sessions[0].message), originalPdf);
    if (secureBackend) {
      assert.match(server.sessions[0].authentication, /\0clubmanager-smoke\0smtp-local-test-password$/);
    }

    server.setMode('reject');
    preview = await window.webContents.executeJavaScript(
      `window.club.previewInvoiceEmail(${invoiceArg}, ${firstRevision}, null, ${folderArg})`);
    sent = await window.webContents.executeJavaScript(
      `window.club.sendInvoiceEmail(${JSON.stringify(preview.token)}, true)`);
    assert.equal(sent.attempt.status, 'rejected');

    server.setMode('unclear');
    preview = await window.webContents.executeJavaScript(
      `window.club.previewInvoiceEmail(${invoiceArg}, ${firstRevision}, null, ${folderArg})`);
    sent = await window.webContents.executeJavaScript(
      `window.club.sendInvoiceEmail(${JSON.stringify(preview.token)}, true)`);
    assert.equal(sent.attempt.status, 'unclear');

    server.setMode('accept');
    preview = await window.webContents.executeJavaScript(
      `window.club.previewInvoiceEmail(${invoiceArg}, ${firstRevision}, ${JSON.stringify(sent.attempt.id)}, ${folderArg})`);
    assert.equal(preview.pdfRevisionId, revisions[0].id);
    sent = await window.webContents.executeJavaScript(
      `window.club.sendInvoiceEmail(${JSON.stringify(preview.token)}, true)`);
    assert.equal(sent.attempt.retryOf, preview.retryAttemptId);
    assert.equal(sent.attempt.pdfRevisionId, revisions[0].id);
    assert.deepEqual(extractAttachedPdf(server.sessions.at(-1).message), originalPdf);

    const history = await window.webContents.executeJavaScript(
      `window.club.listInvoiceEmailAttempts(${invoiceArg}, ${folderArg})`);
    assert.deepEqual(history.map(attempt => attempt.status), ['accepted', 'rejected', 'unclear', 'accepted']);

    server.setMode('hold');
    preview = await window.webContents.executeJavaScript(
      `window.club.previewInvoiceEmail(${invoiceArg}, ${firstRevision}, null, ${folderArg})`);
    const pendingSend = window.webContents.executeJavaScript(
      `window.club.sendInvoiceEmail(${JSON.stringify(preview.token)}, true)`);
    await server.waitForHeld();
    const secondFolder = path.join(path.dirname(folder), 'second-data-folder');
    await fs.mkdir(secondFolder, { recursive: true });
    const originalFolderDialog = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [secondFolder] });
    try {
      await window.webContents.executeJavaScript('window.club.chooseFolder()');
    } finally {
      dialog.showOpenDialog = originalFolderDialog;
    }
    assert.equal(await window.webContents.executeJavaScript('window.club.getFolder()'), secondFolder);
    assert.equal((await window.webContents.executeJavaScript('window.club.getEmailSettings()')).settings.host, '',
      'A second data folder must not inherit the first folder SMTP account');
    server.releaseHeld();
    sent = await pendingSend;
    assert.equal(sent.attempt.status, 'accepted',
      'A delayed SMTP result must remain attached to the original folder and invoice');
    await window.webContents.executeJavaScript(`window.club.activateFolder(${JSON.stringify(folder)})`);
    assert.equal((await window.webContents.executeJavaScript('window.club.getEmailSettings()')).settings.host, '127.0.0.1');
    const restoredHistory = await window.webContents.executeJavaScript(
      `window.club.listInvoiceEmailAttempts(${invoiceArg}, ${folderArg})`);
    assert.deepEqual(restoredHistory.map(attempt => attempt.status),
      ['accepted', 'rejected', 'unclear', 'accepted', 'accepted']);

    await fs.writeFile(path.join(secondFolder, 'email-settings.json'), '{');
    await window.webContents.executeJavaScript(`(async () => {
      const waitFor = async test => {
        for (let i = 0; i < 200; i++) {
          if (!document.body.inert && test()) return;
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        throw new Error('Timed out waiting for the SMTP settings folder switch');
      };
      const host = () => document.querySelector('[data-email-setting="host"]');
      const folderSwitcher = () => document.querySelector('[data-folder-switcher]');
      const switchTo = async folder => {
        folderSwitcher().value = folder;
        folderSwitcher().dispatchEvent(new Event('change', { bubbles: true }));
        await waitFor(() => folderSwitcher().value === folder);
      };
      document.querySelector('[data-view="settings"]').click();
      await waitFor(() => host()?.value === '127.0.0.1');
      await switchTo(${JSON.stringify(secondFolder)});
      if (host()?.value !== '' || !host()?.disabled ||
          ![...document.querySelectorAll('.notice.error')].some(notice =>
            notice.textContent.includes('Die E-Mail-Einstellungen konnten nicht gelesen werden'))) {
        throw new Error('Unreadable SMTP settings must show an error without displaying the previous folder account');
      }
      document.querySelector('[data-view="meetings"]').click();
      await waitFor(() => document.querySelector('[data-view="meetings"].active'));
      await switchTo(${JSON.stringify(folder)});
      document.querySelector('[data-view="settings"]').click();
      await waitFor(() => host()?.value === '127.0.0.1');
    })()`);
    await invoiceEmailReleaseSmoke(window, server, folder, invoice.invoice);
    return restoredHistory.length;
  } finally {
    await server.close();
  }
}

async function main() {
  app.setVersion(require('../package.json').version);
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'clubmanager-invoice-electron-test-'));
  const data = path.join(root, 'data');
  const userData = path.join(root, 'settings');
  const secondData = path.join(root, 'second-data');
  const invoiceDownloadPath = path.join(root, 'invoice-download.pdf');
  await Promise.all([
    fs.mkdir(userData, { recursive: true }),
    ...['meetings', 'members', 'invoices', 'letters', 'customizations']
      .flatMap(directory => [data, secondData].map(folder => fs.mkdir(path.join(folder, directory), { recursive: true })))
  ]);
  const modules = { meetings: true, members: false, invoices: true, letters: false };
  await fs.writeFile(path.join(data, 'clubmanager-modules.json'),
    `${JSON.stringify({ version: 1, modules }, null, 2)}\n`);
  await fs.writeFile(path.join(secondData, 'clubmanager-modules.json'),
    `${JSON.stringify({ version: 1, modules }, null, 2)}\n`);
  await fs.writeFile(path.join(userData, 'settings.json'), `${JSON.stringify({
    dataFolders: [{ path: data, name: 'invoice-smoke', available: true, moduleSettingsKnown: true },
      { path: secondData, name: 'invoice-statistics', available: true, moduleSettingsKnown: true }],
    activeFolder: data,
    protocolCss: null,
    meetingTemplate: null,
    letterTemplate: null,
    modules,
    sidebarCollapsed: false,
    lastSeenVersion: app.getVersion()
  }, null, 2)}\n`);
  app.setPath('userData', userData);

  let invoiceSaveDialogOptions;
  dialog.showMessageBox = async () => ({ response: 0 });
  dialog.showSaveDialog = async (window, options) => {
    invoiceSaveDialogOptions = options;
    return { canceled: false, filePath: invoiceDownloadPath };
  };

  const windowReady = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The invoice smoke app window did not load.')), 20000);
    app.on('browser-window-created', (event, window) => {
      window.webContents.once('did-finish-load', () => {
        if (!window.webContents.getURL().endsWith('/renderer/index.html')) return;
        clearTimeout(timer);
        resolve(window);
      });
    });
  });
  require('../src/main/main');
  const window = await windowReady;
  await window.webContents.executeJavaScript(`(async () => {
    for (let i = 0; i < 200 && document.querySelector('#app')?.dataset.modulesLoaded !== 'true'; i++) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    if (document.querySelector('#app')?.dataset.modulesLoaded !== 'true' ||
        await window.club.getFolder() !== ${JSON.stringify(data)}) {
      throw new Error('The invoice smoke data folder did not load');
    }
  })()`);

  if (process.env.CLUBMANAGER_STATISTICS_ONLY === '1') {
    await invoiceStatisticsSmoke(window, data, secondData);
    console.log('Electron invoice statistics acceptance passed.');
    clearTimeout(timeout);
    return;
  }
  const invoice = await invoiceDraftSmoke(window);
  assert.deepEqual(await fs.readFile(invoiceDownloadPath), invoice.pdf);
  assert.equal(invoiceSaveDialogOptions.defaultPath, `${invoice.number}.pdf`);
  const emailAttemptCount = await invoiceEmailSmoke(window, data, invoice.id, userData);
  const paidInvoice = await invoicePaymentSmoke(window);
  await runInvoiceRestartSmoke(root, invoice.id, paidInvoice.id, emailAttemptCount);
  await invoiceStatisticsSmoke(window, data, secondData);
  console.log('Electron invoice smoke test passed: issue, artifact, payments, SMTP email history, reload, preview, download and restart.');
  clearTimeout(timeout);
}

main().then(() => {
  app.exit(0);
}).catch(error => {
  clearTimeout(timeout);
  console.error(error);
  app.exit(1);
});
