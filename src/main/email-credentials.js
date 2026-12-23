const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { atomicWrite } = require('./storage');

function credentialKey(folder) {
  return crypto.createHash('sha256').update(path.resolve(folder)).digest('hex');
}

function credentialFile(userData) {
  return path.join(userData, 'email-credentials.json');
}

async function snapshotCredentials(userData) {
  try {
    return await fs.readFile(credentialFile(userData));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function restoreCredentials(userData, snapshot) {
  const file = credentialFile(userData);
  if (snapshot === null) {
    await fs.rm(file, { force: true });
    return;
  }
  await fs.mkdir(userData, { recursive: true });
  await atomicWrite(file, snapshot);
}

async function requireSecureStorage(safeStorage) {
  const backend = process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : null;
  if (!await safeStorage.isAsyncEncryptionAvailable() ||
      (process.platform === 'linux' && !['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(backend))) {
    throw new Error('Die betriebssystemgeschützte Passwortablage ist nicht verfügbar. Das Passwort wurde nicht gespeichert.');
  }
}

async function readCredentials(userData) {
  try {
    const content = await fs.readFile(credentialFile(userData), 'utf8');
    const records = JSON.parse(content);
    if (!records || typeof records !== 'object' || Array.isArray(records)) {
      throw new Error('Die geschützten E-Mail-Zugangsdaten sind ungültig.');
    }
    return records;
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    if (error instanceof SyntaxError) throw new Error('Die geschützten E-Mail-Zugangsdaten sind ungültig.');
    throw error;
  }
}

async function hasCredential(userData, folder) {
  const records = await readCredentials(userData);
  return typeof records[credentialKey(folder)] === 'string';
}

async function getCredential(userData, folder, safeStorage) {
  const record = (await readCredentials(userData))[credentialKey(folder)];
  if (record === undefined) return null;
  await requireSecureStorage(safeStorage);
  let decrypted;
  try {
    decrypted = await safeStorage.decryptStringAsync(Buffer.from(record, 'base64'));
  } catch {
    throw new Error('Das gespeicherte E-Mail-Passwort kann mit diesem Betriebssystemkonto nicht entschlüsselt werden. Richten Sie es lokal neu ein.');
  }
  if (decrypted.shouldReEncrypt) {
    const records = await readCredentials(userData);
    records[credentialKey(folder)] =
      (await safeStorage.encryptStringAsync(decrypted.result)).toString('base64');
    await atomicWrite(credentialFile(userData), `${JSON.stringify(records, null, 2)}\n`);
  }
  return decrypted.result;
}

async function setCredential(userData, folder, password, safeStorage) {
  await requireSecureStorage(safeStorage);
  let encrypted;
  try {
    encrypted = (await safeStorage.encryptStringAsync(password)).toString('base64');
  } catch {
    throw new Error('Die betriebssystemgeschützte Passwortablage ist nicht verfügbar. Das Passwort wurde nicht gespeichert.');
  }
  const records = await readCredentials(userData);
  records[credentialKey(folder)] = encrypted;
  await fs.mkdir(userData, { recursive: true });
  await atomicWrite(credentialFile(userData), `${JSON.stringify(records, null, 2)}\n`);
}

async function removeCredential(userData, folder) {
  const records = await readCredentials(userData);
  delete records[credentialKey(folder)];
  await fs.mkdir(userData, { recursive: true });
  await atomicWrite(credentialFile(userData), `${JSON.stringify(records, null, 2)}\n`);
}

module.exports = {
  credentialFile, getCredential, hasCredential, removeCredential, restoreCredentials,
  setCredential, snapshotCredentials
};
