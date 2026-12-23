const { contextBridge, ipcRenderer } = require('electron');

async function invoke(channel, ...args) {
  try {
    return await ipcRenderer.invoke(channel, ...args);
  } catch (error) {
    const message = error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
    const systemErrors = {
      ENOENT: 'Datei oder Ordner nicht gefunden',
      EACCES: 'Zugriff verweigert',
      EPERM: 'Vorgang nicht erlaubt',
      ENOSPC: 'Nicht genügend Speicherplatz',
      EROFS: 'Der Speicherort ist schreibgeschützt'
    };
    const code = /^([A-Z]+):/.exec(message)?.[1];
    throw new Error(code && systemErrors[code] ? `${systemErrors[code]} (${message})` : message);
  }
}

contextBridge.exposeInMainWorld('club', {
  awaitStartup: () => invoke('app:startup'),
  startupComplete: () => ipcRenderer.send('app:startup-complete'),
  onPrepareClose: callback => ipcRenderer.on('app:prepare-close', callback),
  respondToClose: shouldClose => ipcRenderer.send('app:close-response', shouldClose),
  getVersion: () => invoke('app:version'),
  getManual: () => invoke('manual:get'),
  getChangelog: () => invoke('changelog:get'),
  shouldShowChangelog: () => invoke('changelog:should-show'),
  markChangelogSeen: () => invoke('changelog:mark-seen'),
  getFolder: () => invoke('folder:get'),
  getFolders: () => invoke('folders:get'),
  activateFolder: folder => invoke('folder:activate', folder),
  renameFolder: (folder, name) => invoke('folder:rename', folder, name),
  relinkFolder: folder => invoke('folder:relink', folder),
  unregisterFolder: folder => invoke('folder:unregister', folder),
  getModules: () => invoke('modules:get'),
  reloadModules: () => invoke('modules:reload'),
  setModules: (modules, base) => invoke('modules:set', modules, base),
  getCalendarConfig: () => invoke('calendar:config:get'),
  setCalendarConfig: (url, base) => invoke('calendar:config:set', url, base),
  fetchCalendar: base => invoke('calendar:fetch', base),
  getInvoiceSettings: () => invoke('invoices:settings:get'),
  getEmailSettings: () => invoke('email:settings:get'),
  saveEmailSettings: (settings, password, clearPassword, base) => invoke('email:settings:set', settings, password, clearPassword, base),
  listInvoiceEmailAttempts: (id, base) => invoke('invoice-email:attempts', id, base),
  saveInvoiceEmailRecipient: (id, address, base) => invoke('invoice-email:recipient:set', id, address, base),
  previewInvoiceEmail: (id, revisionId, retryAttemptId, base) => invoke('invoice-email:preview', id, revisionId, retryAttemptId, base),
  sendInvoiceEmail: (token, confirmed) => invoke('invoice-email:send', token, confirmed),
  getInvoiceTemplate: () => invoke('invoice-template:get'),
  chooseInvoiceTemplate: () => invoke('invoice-template:choose'),
  resetInvoiceTemplate: () => invoke('invoice-template:reset'),
  saveInvoiceSettings: (settings, base) => invoke('invoices:settings:set', settings, base),
  listInvoices: () => invoke('invoices:list'),
  saveInvoice: (invoice, revision, base) => invoke('invoices:save', invoice, revision, base),
  issueInvoice: (id, revision, base) => invoke('invoices:issue', id, revision, base),
  redesignInvoice: (id, revision, base) => invoke('invoices:redesign', id, revision, base),
  recordInvoicePayment: (id, payment, revision, base) => invoke('invoices:payment:record', id, payment, revision, base),
  updateInvoicePayment: (id, paymentId, payment, revision, base) => invoke('invoices:payment:update', id, paymentId, payment, revision, base),
  deleteInvoicePayment: (id, paymentId, revision, base) => invoke('invoices:payment:delete', id, paymentId, revision, base),
  readInvoicePdf: (id, base, revisionId) => invoke('invoices:read-pdf', id, base, revisionId),
  downloadInvoicePdf: (id, base, revisionId) => invoke('invoices:download-pdf', id, base, revisionId),
  previewInvoiceHtml: (invoice, base) => invoke('invoices:preview-html', invoice, base),
  getSidebarCollapsed: () => invoke('sidebar:get'),
  setSidebarCollapsed: collapsed => invoke('sidebar:set', collapsed),
  chooseFolder: () => invoke('folder:choose'),
  getProtocolCss: () => invoke('protocol-css:get'),
  chooseProtocolCss: () => invoke('protocol-css:choose'),
  resetProtocolCss: () => invoke('protocol-css:reset'),
  getMeetingTemplate: () => invoke('meeting-template:get'),
  chooseMeetingTemplate: () => invoke('meeting-template:choose'),
  resetMeetingTemplate: () => invoke('meeting-template:reset'),
  getLetterSettings: () => invoke('letter-settings:get'),
  chooseLetterTemplate: () => invoke('letter-template:choose'),
  resetLetterTemplate: () => invoke('letter-template:reset'),
  saveLetterPlaceholders: (placeholders, base) => invoke('letter-placeholders:set', placeholders, base),
  openCustomizationDirectory: () => invoke('customizations:open'),
  chooseSignature: () => invoke('signatures:choose'),
  removeSignature: id => invoke('signatures:remove', id),
  listLetters: () => invoke('letters:list'),
  saveLetter: (letter, revision) => invoke('letters:save', letter, revision),
  exportLetter: (letter, revision) => invoke('letters:export', letter, revision),
  hasLetterPdf: id => invoke('letters:has-pdf', id),
  openLetterPdf: id => invoke('letters:open-pdf', id),
  previewLetterPdf: id => invoke('letters:preview-pdf', id),
  listMeetings: () => invoke('meetings:list'),
  saveMeeting: (meeting, revision) => invoke('meetings:save', meeting, revision),
  deleteMeeting: (id, revision) => invoke('meetings:delete', id, revision),
  exportMeeting: (meeting, revision, includeEarlierTasks) => invoke('meetings:export', meeting, revision, includeEarlierTasks),
  onPrepareUpdate: callback => ipcRenderer.on('update:prepare-install', () => callback()),
  installUpdate: () => invoke('update:install'),
  hasProtocol: id => invoke('meetings:has-protocol', id),
  previewProtocol: id => invoke('meetings:preview-protocol', id),
  openProtocol: id => invoke('meetings:open-protocol', id)
});
