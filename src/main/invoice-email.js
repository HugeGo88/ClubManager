const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const nodemailer = require('nodemailer');
const invoices = require('./invoices');
const { atomicWrite } = require('./storage');
const lockfile = require('proper-lockfile');
const { escapeHtml } = require('./protocol');
const credentials = require('./email-credentials');

const DEFAULT_SETTINGS = Object.freeze({
  host: '',
  port: 587,
  tlsMode: 'starttls',
  username: '',
  senderName: '',
  senderEmail: ''
});
const EMAIL = /^[\w!#$%&'*+/=?^`{|}~-]+(?:\.[\w!#$%&'*+/=?^`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const queues = new Map();
const PRE_RESPONSE_COMMANDS = new Set(['CONN', 'EHLO', 'AUTH', 'MAIL FROM']);
const PRE_DATA_COMMANDS = new Set(['EHLO', 'AUTH', 'MAIL FROM']);
const PRE_CONNECTION_CODES = new Set([
  'EDNS', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH'
]);

function validEmailAddress(address) {
  return typeof address === 'string' && address.length <= 320 && EMAIL.test(address);
}

function validateSettings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      typeof value.host !== 'string' || value.host.length > 253 ||
      /[\s\u0000-\u001f\u007f]/.test(value.host) ||
      !Number.isInteger(value.port) || value.port < 1 || value.port > 65535 ||
      !['none', 'starttls', 'implicit'].includes(value.tlsMode) ||
      typeof value.username !== 'string' || value.username.length > 320 ||
      /[\r\n\u0000]/.test(value.username) ||
      typeof value.senderName !== 'string' || value.senderName.length > 200 ||
      /[\r\n\u0000]/.test(value.senderName) ||
      (value.senderEmail !== '' && !validEmailAddress(value.senderEmail))) {
    throw new Error('Die E-Mail-Einstellungen sind ungültig.');
  }
  return {
    host: value.host.trim(),
    port: value.port,
    tlsMode: value.tlsMode,
    username: value.username.trim(),
    senderName: value.senderName.trim(),
    senderEmail: value.senderEmail.trim()
  };
}

function settingsPath(folder) {
  return path.join(folder, 'email-settings.json');
}

function attemptsPath(folder, invoiceId) {
  if (typeof invoiceId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(invoiceId)) {
    throw new Error('Ungültige Rechnungs-ID.');
  }
  return path.join(folder, 'invoices', 'email-attempts', `${invoiceId}.json`);
}

function revision(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

async function loadSettings(folder) {
  const file = settingsPath(folder);
  try {
    const content = await fs.readFile(file, 'utf8');
    let data;
    try {
      data = JSON.parse(content);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new Error('Die E-Mail-Einstellungen konnten nicht gelesen werden.');
    }
    return { settings: validateSettings(data), revision: revision(content) };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { settings: { ...DEFAULT_SETTINGS }, revision: null };
  }
}

async function saveSettings(folder, value, expectedRevision, password, options = {}) {
  const current = await loadSettings(folder);
  if ((current.revision ?? null) !== (expectedRevision ?? null)) {
    throw new Error('Die E-Mail-Einstellungen wurden geändert. Laden Sie sie vor dem Speichern neu.');
  }
  if (password !== undefined && (typeof password !== 'string' || password.length > 4096)) {
    throw new Error('Das SMTP-Passwort ist ungültig oder zu lang.');
  }
  if (password && options.clearPassword) {
    throw new Error('Geben Sie ein neues SMTP-Passwort ein oder wählen Sie das Löschen des gespeicherten Passworts.');
  }
  if (options.clearPassword !== undefined && typeof options.clearPassword !== 'boolean') {
    throw new Error('Die Einstellung zum Löschen des SMTP-Passworts ist ungültig.');
  }
  const settings = validateSettings(value);
  if (password && !options.safeStorage) {
    throw new Error('Die betriebssystemgeschützte Passwortablage ist nicht verfügbar. Das Passwort wurde nicht gespeichert.');
  }
  const content = `${JSON.stringify(settings, null, 2)}\n`;
  const credentialChange = Boolean(password) || options.clearPassword;
  const previousCredentials = credentialChange
    ? await credentials.snapshotCredentials(options.userData)
    : null;
  try {
    if (password) await credentials.setCredential(options.userData, folder, password, options.safeStorage);
    if (options.clearPassword) await credentials.removeCredential(options.userData, folder);
    await (options.writeSettings ?? atomicWrite)(settingsPath(folder), content);
  } catch (error) {
    if (credentialChange) {
      try {
        await credentials.restoreCredentials(options.userData, previousCredentials);
      } catch {
        throw new Error(`${error.message} Die vorherigen lokalen Zugangsdaten konnten nicht wiederhergestellt werden.`);
      }
    }
    throw error;
  }
  return { settings, revision: revision(content) };
}

async function listAttempts(folder, invoiceId) {
  const file = attemptsPath(folder, invoiceId);
  try {
    const content = await fs.readFile(file, 'utf8');
    const attempts = JSON.parse(content);
    if (!Array.isArray(attempts) || attempts.some(attempt =>
      !attempt || typeof attempt.id !== 'string' || typeof attempt.createdAt !== 'string' ||
      !Number.isFinite(Date.parse(attempt.createdAt)) || typeof attempt.to !== 'string' ||
      typeof attempt.pdfRevisionId !== 'string' || typeof attempt.result !== 'string' ||
      !['pending', 'accepted', 'rejected', 'failed', 'unclear'].includes(attempt.status))) {
      throw new Error('Die E-Mail-Versandhistorie ist ungültig.');
    }
    return attempts.map(attempt => attempt.status === 'pending'
      ? { ...attempt, status: 'unclear', result: 'Die Anwendung wurde während des Versandversuchs beendet; das Ergebnis ist unklar.' }
      : attempt);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    if (error instanceof SyntaxError) throw new Error('Die E-Mail-Versandhistorie konnte nicht gelesen werden.');
    throw error;
  }
}

async function updateAttempts(folder, invoiceId, update) {
  const file = attemptsPath(folder, invoiceId);
  const key = file;
  const previous = queues.get(key) ?? Promise.resolve();
  const result = previous.catch(() => {}).then(async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    try {
      await fs.writeFile(file, '[]\n', { flag: 'wx' });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    let release;
    try {
      release = await lockfile.lock(file, { realpath: false, retries: 0 });
    } catch (error) {
      if (error.code === 'ELOCKED') throw new Error('Die E-Mail-Versandhistorie wird gerade auf einem anderen Computer geändert. Versuchen Sie es später erneut.');
      throw error;
    }
    try {
      const attempts = await listAttempts(folder, invoiceId);
      const next = update(attempts);
      await atomicWrite(file, `${JSON.stringify(next, null, 2)}\n`);
      return next;
    } finally {
      await release();
    }
  });
  const queued = result.catch(() => {});
  queues.set(key, queued);
  try {
    return await result;
  } finally {
    if (queues.get(key) === queued) queues.delete(key);
  }
}

function invoiceRecord(folder, invoiceId) {
  return invoices.listInvoices(folder).then(records => {
    const record = records.find(item => item.invoice.id === invoiceId);
    if (!record) throw new Error('Die Rechnung wurde nicht gefunden.');
    if (!record.issued) throw new Error('Rechnungsentwürfe können nicht versandt werden.');
    if (record.emailReleasePending) throw new Error('Der Versand zur Freigabe der Rechnung läuft noch.');
    return record;
  });
}

function requireRecipient(recipient) {
  if (!validEmailAddress(recipient)) {
    throw new Error('Geben Sie für diese Rechnung eine gültige Empfänger-E-Mail-Adresse an.');
  }
}

function saveRecipient(folder, invoiceId, expectedRevision, address) {
  const emailRecipient = typeof address === 'string' ? address.trim() : address;
  requireRecipient(emailRecipient);
  return invoices.saveInvoiceEmailRecipient(folder, invoiceId, expectedRevision, emailRecipient);
}

function buildMessage(record, settings, revisionId, recipient = record.emailRecipient ?? record.invoice.recipient.email) {
  requireRecipient(recipient);
  if (!settings.host || !settings.senderEmail || !settings.senderName) {
    throw new Error('Richten Sie zuerst die SMTP- und Absenderdaten für diesen Datenordner ein.');
  }
  const pdfRevision = record.issued.pdfRevisions.find(item => item.id === revisionId);
  if (!pdfRevision) throw new Error('Die ausgewählte PDF-Revision ist nicht verfügbar.');
  const number = record.issued.number;
  const issuer = record.issued.snapshot.issuer.name;
  if ([number, issuer, record.invoice.recipient.name].some(value => /[\u0000-\u001f\u007f]/.test(value))) {
    throw new Error('Rechnungsnummer oder Empfänger-/Absendername enthält ungültige Steuerzeichen.');
  }
  const subject = `Rechnung ${number} von ${issuer}`;
  const recipientName = record.invoice.recipient.name;
  const text = `Guten Tag ${recipientName},\n\nanbei erhalten Sie die Rechnung ${number} vom Verein ${issuer}.\n\nMit freundlichen Grüßen\n${settings.senderName}`;
  const html = `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head><body><p>Guten Tag ${escapeHtml(recipientName)},</p><p>anbei erhalten Sie die Rechnung <strong>${escapeHtml(number)}</strong> vom Verein ${escapeHtml(issuer)}.</p><p>Mit freundlichen Grüßen<br>${escapeHtml(settings.senderName)}</p></body></html>`;
  return {
    to: recipient,
    from: { name: settings.senderName, address: settings.senderEmail },
    subject,
    text,
    html,
    pdfRevisionId: pdfRevision.id,
    pdfRevisionLabel: pdfRevision.createdAt ?? pdfRevision.id
  };
}

async function preview(folder, invoiceId, revisionId, retryAttemptId, options = {}) {
  const record = await invoiceRecord(folder, invoiceId);
  const settingsResult = await loadSettings(folder);
  const attempts = await listAttempts(folder, invoiceId);
  let retry;
  if (retryAttemptId) {
    retry = attempts.find(attempt => attempt.id === retryAttemptId);
    if (!retry) throw new Error('Der frühere Versandversuch wurde nicht gefunden.');
    if (retry.pdfRevisionId !== revisionId) {
      throw new Error('Eine Wiederholung muss die ursprüngliche PDF-Revision verwenden.');
    }
  }
  const selectedRevision = revisionId ?? record.issued.pdfRevisions.at(-1)?.id;
  const message = buildMessage(record, settingsResult.settings, selectedRevision, retry?.to);
  await invoices.readInvoicePdf(folder, invoiceId, selectedRevision);
  return reviewMessage(folder, message, settingsResult, retry?.id ?? null, attempts, options);
}

async function reviewMessage(folder, message, settingsResult, retryAttemptId, attempts, options) {
  const credentialAvailable = options.userData
    ? await credentials.hasCredential(options.userData, folder)
    : false;
  return {
    ...message,
    settingsRevision: settingsResult.revision,
    credentialRequired: Boolean(settingsResult.settings.username),
    credentialAvailable,
    retryAttemptId,
    attempts
  };
}

async function previewRelease(folder, invoiceId, revision, generateArtifact, options = {}) {
  const settingsResult = await loadSettings(folder);
  const prepared = await invoices.prepareEmailRelease(folder, invoiceId, revision, generateArtifact);
  const message = buildMessage(prepared, settingsResult.settings, prepared.issued.pdfRevisions[0].id);
  const preview = await reviewMessage(folder, message, settingsResult, null, await listAttempts(folder, invoiceId), options);
  return { prepared, preview };
}

function makeTransport(settings, password) {
  return nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.tlsMode === 'implicit',
    requireTLS: settings.tlsMode === 'starttls',
    ...(settings.username && password ? { auth: { user: settings.username, pass: password } } : {}),
    tls: { rejectUnauthorized: true }
  });
}

async function confirmSettings(folder, options) {
  if (options.confirmed !== true) throw new Error('Bestätigen Sie den geprüften E-Mail-Versand ausdrücklich.');
  const settingsResult = await loadSettings(folder);
  if ((settingsResult.revision ?? null) !== (options.settingsRevision ?? null)) {
    throw new Error('Die E-Mail-Einstellungen haben sich seit der Vorschau geändert. Prüfen Sie die Nachricht erneut.');
  }
  return settingsResult.settings;
}

async function send(folder, invoiceId, revisionId, retryAttemptId, options = {}) {
  const settings = await confirmSettings(folder, options);
  const record = await invoiceRecord(folder, invoiceId);
  const attempts = await listAttempts(folder, invoiceId);
  const retry = retryAttemptId && attempts.find(attempt => attempt.id === retryAttemptId);
  if (retryAttemptId && !retry) throw new Error('Der frühere Versandversuch wurde nicht gefunden.');
  if (retry && retry.pdfRevisionId !== revisionId) {
    throw new Error('Eine Wiederholung muss die ursprüngliche PDF-Revision verwenden.');
  }
  const message = buildMessage(record, settings, revisionId, retry?.to);
  if (options.expectedRecipient !== undefined && message.to !== options.expectedRecipient) {
    throw new Error('Die Versandadresse hat sich seit der Vorschau geändert. Prüfen Sie die Nachricht erneut.');
  }
  const pdf = await invoices.readInvoicePdf(folder, invoiceId, revisionId);
  const password = await readPassword(folder, settings, options);
  return sendMessage(folder, invoiceId, record.issued.number, message, pdf, settings, password, retry?.id ?? null, options);
}

async function release(folder, { prepared, preview }, options = {}) {
  const settings = await confirmSettings(folder, { ...options, settingsRevision: preview.settingsRevision });
  const password = await readPassword(folder, settings, options);
  const message = buildMessage(prepared, settings, preview.pdfRevisionId);
  return invoices.releaseByEmail(folder, prepared, onNetworkAttempt => sendMessage(
    folder, prepared.invoice.id, prepared.issued.number, message, prepared.pdf, settings, password, null,
    options, onNetworkAttempt));
}

async function readPassword(folder, settings, options) {
  const password = settings.username
    ? await credentials.getCredential(options.userData, folder, options.safeStorage)
    : null;
  if (settings.username && password === null) {
    throw new Error('Richten Sie das SMTP-Passwort lokal für diesen Datenordner ein.');
  }
  return password;
}

async function sendMessage(folder, invoiceId, number, message, pdf, settings, password, retryAttemptId, options, onNetworkAttempt) {
  const attempt = {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    to: message.to,
    from: `${message.from.name} <${message.from.address}>`,
    subject: message.subject,
    text: message.text,
    pdfRevisionId: message.pdfRevisionId,
    retryOf: retryAttemptId,
    status: 'pending',
    result: 'Der Versand läuft.'
  };
  const transport = (options.createTransport ?? makeTransport)(settings, password);
  try {
    await updateAttempts(folder, invoiceId, existing => [...existing, attempt]);
  } catch (error) {
    transport.close();
    throw error;
  }
  try {
    onNetworkAttempt?.();
    const result = await transport.sendMail({
      from: message.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      attachments: [{
        filename: `${number}.pdf`,
        content: pdf,
        contentType: 'application/pdf'
      }]
    });
    const accepted = result.accepted?.some(item =>
      (typeof item === 'string' ? item : item.address)?.toLowerCase() === message.to.toLowerCase());
    const rejected = result.rejected?.some(item =>
      (typeof item === 'string' ? item : item.address)?.toLowerCase() === message.to.toLowerCase());
    attempt.status = accepted ? 'accepted' : rejected ? 'rejected' : 'unclear';
    attempt.result = accepted
      ? 'Der SMTP-Server hat die Nachricht angenommen; Zustellung oder Lesen sind damit nicht bestätigt.'
      : rejected ? 'Der SMTP-Server hat die Empfängeradresse abgelehnt.'
        : 'Der SMTP-Server hat die Annahme der Nachricht nicht eindeutig bestätigt.';
  } catch (error) {
    if (Number.isInteger(error.responseCode) && error.responseCode >= 400) {
      attempt.status = PRE_RESPONSE_COMMANDS.has(error.command) || PRE_CONNECTION_CODES.has(error.code) ||
        (error.code === 'ETIMEDOUT' && error.command === 'CONN')
        ? 'failed'
        : 'rejected';
      attempt.result = attempt.status === 'rejected'
        ? `Der SMTP-Server hat die Nachricht abgelehnt (SMTP ${error.responseCode}).`
        : `Der SMTP-Versand ist vor der Nachrichtenannahme fehlgeschlagen (SMTP ${error.responseCode}).`;
    } else if (PRE_DATA_COMMANDS.has(error.command) || error.command === 'RCPT TO' ||
        PRE_CONNECTION_CODES.has(error.code) ||
        (error.code === 'ETIMEDOUT' && error.command === 'CONN')) {
      attempt.status = 'failed';
      attempt.result = 'Der SMTP-Versand ist vor der Nachrichtenannahme fehlgeschlagen.';
    } else {
      attempt.status = 'unclear';
      attempt.result = 'Die Verbindung wurde unterbrochen; eine Annahme der Nachricht ist nicht auszuschließen.';
    }
  } finally {
    try {
      transport.close();
    } catch {}
  }
  try {
    attempt.updatedAt = new Date().toISOString();
    const saved = await updateAttempts(folder, invoiceId, existing =>
      existing.map(item => item.id === attempt.id ? attempt : item));
    return { attempt: saved.find(item => item.id === attempt.id), historySaved: true };
  } catch {
    if (attempt.status === 'accepted') {
      throw new Error('Der SMTP-Server hat die Nachricht angenommen, aber die Versandhistorie konnte nicht gespeichert werden. Prüfen Sie die Historie, bevor Sie erneut senden.');
    }
    const result = attempt.status === 'unclear'
      ? 'Eine Annahme der Nachricht ist nicht auszuschließen.'
      : 'Eine Annahme der Nachricht wurde nicht bestätigt.';
    throw new Error(`Versuchsergebnis „${attempt.status}“: Die Versandhistorie konnte nach dem Netzwerkversuch nicht gespeichert werden. ${result}`);
  }
}

module.exports = {
  DEFAULT_SETTINGS, loadSettings, saveSettings, saveRecipient, listAttempts, preview, send,
  previewRelease, release, validateSettings
};
