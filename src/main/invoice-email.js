const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const nodemailer = require('nodemailer');
const invoices = require('./invoices');
const { atomicWrite } = require('./storage');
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
const EMAIL = /^[^\s@<>]+@[^\s@<>]+$/;
const queues = new Map();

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
      typeof value.senderEmail !== 'string' || value.senderEmail.length > 320 ||
      (value.senderEmail && !EMAIL.test(value.senderEmail))) {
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
  const settings = validateSettings(value);
  if (password && !options.safeStorage) {
    throw new Error('Die betriebssystemgeschützte Passwortablage ist nicht verfügbar. Das Passwort wurde nicht gespeichert.');
  }
  if (password) await credentials.setCredential(options.userData, folder, password, options.safeStorage);
  if (options.clearPassword) await credentials.removeCredential(options.userData, folder);
  const content = `${JSON.stringify(settings, null, 2)}\n`;
  await atomicWrite(settingsPath(folder), content);
  return { settings, revision: revision(content) };
}

async function listAttempts(folder, invoiceId) {
  const file = attemptsPath(folder, invoiceId);
  try {
    const content = await fs.readFile(file, 'utf8');
    const attempts = JSON.parse(content);
    if (!Array.isArray(attempts) || attempts.some(attempt =>
      !attempt || typeof attempt.id !== 'string' ||
      !['pending', 'accepted', 'rejected', 'unclear'].includes(attempt.status))) {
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
    const attempts = await listAttempts(folder, invoiceId);
    const next = update(attempts);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await atomicWrite(file, `${JSON.stringify(next, null, 2)}\n`);
    return next;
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
    return record;
  });
}

function buildMessage(record, settings, revisionId, recipient = record.invoice.recipient.email) {
  if (!recipient || !EMAIL.test(recipient)) {
    throw new Error('Geben Sie für diese Rechnung eine gültige Empfänger-E-Mail-Adresse an.');
  }
  if (!settings.host || !settings.senderEmail || !settings.senderName) {
    throw new Error('Richten Sie zuerst die SMTP- und Absenderdaten für diesen Datenordner ein.');
  }
  const pdfRevision = record.issued.pdfRevisions.find(item => item.id === revisionId);
  if (!pdfRevision) throw new Error('Die ausgewählte PDF-Revision ist nicht verfügbar.');
  const number = record.issued.number;
  const issuer = record.issued.snapshot.issuer.name;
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
  const credentialAvailable = options.userData
    ? await credentials.hasCredential(options.userData, folder)
    : false;
  return {
    ...message,
    settingsRevision: settingsResult.revision,
    credentialRequired: Boolean(settingsResult.settings.username),
    credentialAvailable,
    retryAttemptId: retry?.id ?? null,
    attempts
  };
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

async function send(folder, invoiceId, revisionId, retryAttemptId, options = {}) {
  if (options.confirmed !== true) throw new Error('Bestätigen Sie den geprüften E-Mail-Versand ausdrücklich.');
  const settingsResult = await loadSettings(folder);
  if ((settingsResult.revision ?? null) !== (options.settingsRevision ?? null)) {
    throw new Error('Die E-Mail-Einstellungen haben sich seit der Vorschau geändert. Prüfen Sie die Nachricht erneut.');
  }
  const record = await invoiceRecord(folder, invoiceId);
  const attempts = await listAttempts(folder, invoiceId);
  const retry = retryAttemptId && attempts.find(attempt => attempt.id === retryAttemptId);
  if (retryAttemptId && !retry) throw new Error('Der frühere Versandversuch wurde nicht gefunden.');
  if (retry && retry.pdfRevisionId !== revisionId) {
    throw new Error('Eine Wiederholung muss die ursprüngliche PDF-Revision verwenden.');
  }
  const message = buildMessage(record, settingsResult.settings, revisionId, retry?.to);
  const pdf = await invoices.readInvoicePdf(folder, invoiceId, revisionId);
  const password = settingsResult.settings.username
    ? await credentials.getCredential(options.userData, folder, options.safeStorage)
    : null;
  if (settingsResult.settings.username && password === null) {
    throw new Error('Richten Sie das SMTP-Passwort lokal für diesen Datenordner ein.');
  }
  const attempt = {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    to: message.to,
    from: `${message.from.name} <${message.from.address}>`,
    subject: message.subject,
    text: message.text,
    pdfRevisionId: message.pdfRevisionId,
    retryOf: retry?.id ?? null,
    status: 'pending',
    result: 'Der Versand läuft.'
  };
  await updateAttempts(folder, invoiceId, existing => [...existing, attempt]);
  const transport = (options.createTransport ?? makeTransport)(settingsResult.settings, password);
  try {
    const result = await transport.sendMail({
      from: message.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      attachments: [{
        filename: `${record.issued.number}.pdf`,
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
    attempt.status = Number.isInteger(error.responseCode) && error.responseCode >= 400
      ? 'rejected'
      : 'unclear';
    attempt.result = attempt.status === 'rejected'
      ? `Der SMTP-Server hat die Nachricht abgelehnt (SMTP ${error.responseCode}).`
      : 'Die Verbindung wurde unterbrochen; eine Annahme der Nachricht ist nicht auszuschließen.';
  } finally {
    transport.close();
  }
  try {
    attempt.updatedAt = new Date().toISOString();
    const saved = await updateAttempts(folder, invoiceId, existing =>
      existing.map(item => item.id === attempt.id ? attempt : item));
    return { attempt: saved.find(item => item.id === attempt.id), historySaved: true };
  } catch {
    throw new Error(attempt.status === 'accepted'
      ? 'Der SMTP-Server hat die Nachricht angenommen, aber die Versandhistorie konnte nicht gespeichert werden. Prüfen Sie die Historie, bevor Sie erneut senden.'
      : `Versuchsergebnis „${attempt.status}“: Die Versandhistorie konnte nach dem Netzwerkversuch nicht gespeichert werden. Eine Annahme ist nicht auszuschließen.`);
  }
}

module.exports = { DEFAULT_SETTINGS, loadSettings, saveSettings, listAttempts, preview, send, validateSettings };
