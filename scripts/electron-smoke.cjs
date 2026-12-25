process.env.TZ = 'Europe/Berlin';

const { app, BrowserWindow, dialog, ipcMain, Menu, shell } = require('electron');
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const http = require('node:http');

async function calendarSmoke(window, port) {
  const devtools = window.webContents.debugger;
  devtools.attach('1.3');
  try {
    await devtools.sendCommand('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' });
    await window.webContents.executeJavaScript(`(async () => {
    const RealDate = Date;
    class FixedDate extends RealDate {
      constructor(...args) {
        super(...(args.length ? args : ['2026-11-21T12:00:00Z']));
      }
      static now() {
        return new RealDate('2026-11-21T12:00:00Z').getTime();
      }
    }
    window.Date = FixedDate;
    const waitFor = async test => {
      for (let i = 0; i < 200; i++) {
        const value = await test();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error('Timed out waiting for calendar scenario');
    };
    const click = async selector => {
      const element = document.querySelector(selector);
      if (!element) throw new Error('Missing calendar control: ' + selector);
      element.click();
    };
    await click('[data-view="settings"]');
    await waitFor(() => document.querySelector('[data-settings-tab="invoices"]'));
    await click('[data-settings-tab="invoices"]');
    await waitFor(() => document.querySelector('[data-module-toggle="invoices"]'));
    const url = 'http://127.0.0.1:${port}/a.ics';
    const input = document.querySelector('[data-calendar-url]');
    input.value = url;
    const initial = await window.club.getCalendarConfig();
    await window.club.setCalendarConfig(url, { folder: await window.club.getFolder(), revision: initial.revision });
    await waitFor(async () => (await window.club.getCalendarConfig()).url === url);
    const initialConfig = await window.club.getCalendarConfig();
    const initialFetch = await window.club.fetchCalendar({ folder: await window.club.getFolder(), revision: initialConfig.revision });
    if (!initialFetch.events?.some(event => event.title.toLocaleLowerCase('de').includes('ordnung'))) {
      throw new Error('The ICS source was not fetched: ' + JSON.stringify(initialFetch));
    }
    await click('[data-view="calendar"]');
    await waitFor(() => document.querySelector('.calendar-grid'));
    await waitFor(() => document.querySelector('[data-calendar-fetched-at]'));
    if (!document.querySelector('.calendar-grid')) throw new Error('Calendar month grid did not render');
    const monthNames = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
    for (let step = 0; step < 240; step++) {
      const heading = document.querySelector('.calendar-view h2')?.textContent || '';
      if (heading.toLowerCase().includes('november') && heading.includes('2026')) break;
      const match = heading.match(/^(\\w+)\\s+(\\d{4})$/);
      if (!match) throw new Error('Could not determine the calendar month');
      const month = monthNames.indexOf(match[1]);
      const year = Number(match[2]);
      if (month < 0) throw new Error('Unknown calendar month: ' + match[1]);
      const current = year * 12 + month;
      const target = 2026 * 12 + 10;
      const selector = current < target ? '[data-action="calendar-next"]' : '[data-action="calendar-prev"]';
      document.querySelector(selector).click();
      await new Promise(resolve => setTimeout(resolve, 10));
      if (step === 239) throw new Error('Could not navigate to November 2026');
    }
    await waitFor(() => document.querySelector('[data-calendar-event]'));
    const weekdays = [...document.querySelectorAll('.calendar-weekday')].map(day => day.textContent);
    if (weekdays.join(',') !== 'Mo,Di,Mi,Do,Fr,Sa,So') throw new Error('The calendar week must start on Monday');
    const gridDays = [...document.querySelectorAll('.calendar-day')];
    if (gridDays.length !== 42 || gridDays[0].dataset.date !== '2026-10-26' ||
        gridDays.at(-1).dataset.date !== '2026-12-06') {
      throw new Error('The month grid must include complete adjacent-month weeks');
    }
    const eventOnDate = (title, date) => [...document.querySelectorAll('.calendar-grid-event')]
      .find(event => event.dataset.eventTitle === title &&
        event.dataset.startDate <= date && date <= event.dataset.endDate);
    const conference = eventOnDate('Konferenz', '2026-11-30');
    if (!conference || conference !== eventOnDate('Konferenz', '2026-12-01')) {
      throw new Error('The all-day multi-day event must span both dates in one bar');
    }
    const coversDay = (event, date) => {
      const bar = event.getBoundingClientRect();
      const day = document.querySelector('.calendar-day[data-date="' + date + '"]').getBoundingClientRect();
      return bar.left < day.right - 5 && bar.right > day.left + 5 && bar.top >= day.top && bar.bottom <= day.bottom;
    };
    if (!coversDay(conference, '2026-11-30') || !coversDay(conference, '2026-12-01')) {
      throw new Error('The conference bar must visually cover both days: ' + JSON.stringify({
        bar: conference.getBoundingClientRect(),
        first: document.querySelector('.calendar-day[data-date="2026-11-30"]').getBoundingClientRect(),
        second: document.querySelector('.calendar-day[data-date="2026-12-01"]').getBoundingClientRect()
      }));
    }
    if (eventOnDate('Konferenz', '2026-12-02')) {
      throw new Error('The exclusive end date of an all-day event must not be included');
    }
    if (!eventOnDate('All-day only November 21', '2026-11-21') ||
        eventOnDate('All-day only November 21', '2026-11-20')) {
      throw new Error('An all-day event must render on its ICS date only');
    }
    const firstWeek = eventOnDate('Mehrtagestermin', '2026-11-12');
    const nextWeek = eventOnDate('Mehrtagestermin', '2026-11-16');
    if (!firstWeek || !nextWeek || firstWeek === nextWeek ||
        firstWeek !== eventOnDate('Mehrtagestermin', '2026-11-15') ||
        nextWeek !== eventOnDate('Mehrtagestermin', '2026-11-17') ||
        !coversDay(firstWeek, '2026-11-15') || !coversDay(nextWeek, '2026-11-17') ||
        eventOnDate('Mehrtagestermin', '2026-11-18')) {
      throw new Error('A timed multi-day event must wrap into continuous weekly bars');
    }
    await nextWeek.click();
    await waitFor(() => document.querySelector('[data-calendar-event-dialog]'));
    if (!document.querySelector('[data-calendar-event-dialog]').textContent.includes('17. November 2026')) {
      throw new Error('The multi-day event details must include the end date');
    }
    await click('[data-calendar-event-dialog] [data-action="close-calendar-event"]');
    await waitFor(() => !document.querySelector('[data-calendar-event-dialog]'));

    const overlapping = [...document.querySelectorAll('.calendar-grid-event')]
      .filter(event => event.dataset.eventTitle.startsWith('Gleichzeitig '));
    if (overlapping.length !== 3 || new Set(overlapping.map(event => event.getBoundingClientRect().top)).size !== 3 ||
        overlapping.some(event => !coversDay(event, '2026-11-25') || !coversDay(event, '2026-11-29'))) {
      throw new Error('Overlapping multi-day events must occupy separate continuous rows');
    }
    for (const date of ['2026-11-25', '2026-11-29']) {
      await click('[data-action="calendar-more"][data-date="' + date + '"]');
      await waitFor(() => document.querySelector('[data-calendar-overflow-dialog]'));
      const hidden = [...document.querySelectorAll('[data-calendar-overflow-dialog] [data-calendar-event]')];
      const hiddenMultiDay = hidden.find(event => event.dataset.eventTitle === 'Gleichzeitig 4');
      if (!hiddenMultiDay || hidden.some(event => overlapping.some(shown => shown.dataset.eventTitle === event.dataset.eventTitle))) {
        throw new Error('A hidden multi-day event must remain available on every covered day');
      }
      await hiddenMultiDay.click();
      await waitFor(() => document.querySelector('[data-calendar-event-dialog]'));
      await click('[data-calendar-event-dialog] [data-action="close-calendar-event"]');
      await waitFor(() => !document.querySelector('[data-calendar-event-dialog]'));
      await click('[data-calendar-overflow-dialog] [data-action="close-calendar-overflow"]');
      await waitFor(() => !document.querySelector('[data-calendar-overflow-dialog]'));
    }
    const moved = eventOnDate('Verschoben', '2026-11-23');
    if (!moved) throw new Error('The moved recurrence occurrence did not move to its replacement date');
    if (eventOnDate('Serie', '2026-11-22') ||
        eventOnDate('Serie', '2026-11-24') ||
        eventOnDate('Serie', '2026-11-23')) {
      throw new Error('An moved, excluded or cancelled recurrence occurrence appeared at its original date');
    }
    await eventOnDate('Konferenz', '2026-11-30').click();
    await waitFor(() => document.querySelector('[data-calendar-event-dialog]'));
    if (!document.querySelector('[data-calendar-event-dialog]').textContent.includes('ganztägig')) throw new Error('All-day event was rendered as timed');
    await click('[data-calendar-event-dialog] [data-action="close-calendar-event"]');
    await waitFor(() => !document.querySelector('[data-calendar-event-dialog]'));
    const berlinEvent = eventOnDate('Berliner Termin', '2026-11-21');
    if (!berlinEvent) throw new Error('The TZID-qualified timed event did not render');
    await berlinEvent.click();
    await waitFor(() => document.querySelector('[data-calendar-event-dialog]'));
    const berlinDialog = document.querySelector('[data-calendar-event-dialog]').textContent;
    if (!berlinDialog.includes('01:30') || !berlinDialog.includes('02:30')) {
      throw new Error('The TZID-qualified event was not displayed in the computer local time zone');
    }
    await click('[data-calendar-event-dialog] [data-action="close-calendar-event"]');
    await waitFor(() => !document.querySelector('[data-calendar-event-dialog]'));
    const agendaEvent = document.querySelector('[data-calendar-event][data-event-title="Tagesordnung"]');
    if (!agendaEvent) throw new Error('The first calendar event did not render');
    await agendaEvent.click();
    await waitFor(() => document.querySelector('[data-calendar-event-dialog]'));
    if (!document.querySelector('[data-calendar-event-dialog]').open) throw new Error('The event detail dialog did not open');
    if (!document.querySelector('[data-calendar-event-dialog]').textContent.includes('21. November 2026')) throw new Error('Event time is missing');
    if (!document.querySelector('[data-calendar-event-dialog]').textContent.includes('Clubhaus')) throw new Error('Event location is missing');
    const description = document.querySelector('[data-calendar-description]');
    if (!description || description.textContent !== 'Ordentliche Jahreshauptversammlung\\nWeitere Informationen') throw new Error('Calendar description line break was not preserved');
    if (getComputedStyle(description).whiteSpace !== 'pre-wrap') throw new Error('Calendar description line break was not displayed');
    if (!document.querySelector('[data-action="create-invoice-from-calendar"]')) {
      throw new Error('A calendar event must offer an explicit invoice draft action');
    }
    await click('[data-calendar-event-dialog] [data-action="close-calendar-event"]');
    await waitFor(() => !document.querySelector('[data-calendar-event-dialog]'));

    const adjacentDayOverflow = document.querySelector('[data-action="calendar-more"][data-date="2026-11-20"]');
    if (!adjacentDayOverflow) throw new Error('The adjacent-day overflow control is missing');
    await adjacentDayOverflow.click();
    await waitFor(() => document.querySelector('[data-calendar-overflow-dialog]'));
    const adjacentOverflowEvents = [...document.querySelectorAll('[data-calendar-overflow-dialog] [data-calendar-event]')]
      .map(event => event.dataset.eventTitle);
    if (adjacentOverflowEvents.length !== 1 || adjacentOverflowEvents[0] !== 'November 20 event 4') {
      throw new Error('All-day events must not shift into an adjacent day overflow list: ' + JSON.stringify(adjacentOverflowEvents));
    }
    await click('[data-calendar-overflow-dialog] [data-action="close-calendar-overflow"]');
    await waitFor(() => !document.querySelector('[data-calendar-overflow-dialog]'));

    const overflow = document.querySelector('[data-action="calendar-more"][data-date="2026-11-21"]');
    if (!overflow) throw new Error('Crowded-day overflow control is missing');
    await overflow.click();
    await waitFor(() => document.querySelector('[data-calendar-overflow-dialog]'));
    const overflowEvent = document.querySelector('[data-calendar-overflow-dialog] [data-calendar-event][data-event-title="Dritter Termin"]');
    if (!overflowEvent) throw new Error('The remaining event is missing from overflow');
    await overflowEvent.click();
    await waitFor(() => document.querySelector('[data-calendar-event-dialog]'));
    await click('[data-calendar-event-dialog] [data-action="close-calendar-event"]');
    await waitFor(() => !document.querySelector('[data-calendar-event-dialog]'));

    const missingEvent = document.querySelector('[data-calendar-overflow-dialog] [data-calendar-event][data-event-title="Ohne Angaben"]');
    if (!missingEvent) throw new Error('An event without optional details is missing');
    await missingEvent.click();
    await waitFor(() => document.querySelector('[data-calendar-event-dialog]'));
    if (document.querySelector('[data-calendar-event-dialog]').querySelector('[data-calendar-location]')?.textContent.trim()) throw new Error('Missing location should stay absent');
    await click('[data-calendar-event-dialog] [data-action="close-calendar-event"]');
    await waitFor(() => !document.querySelector('[data-calendar-event-dialog]'));

    const maliciousEvent = document.querySelector('[data-calendar-overflow-dialog] [data-calendar-event][data-event-title="<img src=x onerror=window.calendarXss=1>"]');
    if (!maliciousEvent) throw new Error('Malicious event title is missing');
    await maliciousEvent.click();
    await waitFor(() => document.querySelector('[data-calendar-event-dialog]'));
    const dialog = document.querySelector('[data-calendar-event-dialog]');
    if (dialog.querySelector('img, script, iframe, [onerror]')) throw new Error('Subscription text created executable markup');
    if (!dialog.textContent.includes('<img src=x onerror=window.calendarXss=1>')) throw new Error('Malicious title was not rendered as text');
    if (window.calendarXss) throw new Error('Malicious subscription text executed');
    await click('[data-calendar-event-dialog] [data-action="close-calendar-event"]');
    await waitFor(() => !document.querySelector('[data-calendar-event-dialog]'));

    await click('[data-calendar-overflow-dialog] [data-action="close-calendar-overflow"]');
    await waitFor(() => !document.querySelector('[data-calendar-overflow-dialog]'));
    if (!document.querySelector('[data-view="invoices"]').classList.contains('parent-active')) {
      throw new Error('Invoice navigation must indicate its active calendar');
    }
    await click('[data-action="calendar-next"]');
    await click('[data-action="calendar-today"]');
    await waitFor(() => document.querySelector('[data-date="2026-11-21"].today'));
    if (!document.querySelector('.calendar-view h2')?.textContent.includes('November 2026')) {
      throw new Error('The deterministic today clock did not restore November 2026');
    }
    await click('[data-action="calendar-refresh"]');

    await click('[data-view="settings"]');
    await waitFor(() => document.querySelector('[data-settings-tab="invoices"]'));
    await click('[data-settings-tab="invoices"]');
    await waitFor(() => document.querySelector('[data-calendar-url]'));
    document.querySelector('[data-calendar-url]').value = 'http://127.0.0.1:${port}/slow.ics';
    const slowConfig = await window.club.getCalendarConfig();
    await window.club.setCalendarConfig('http://127.0.0.1:${port}/slow.ics', { folder: await window.club.getFolder(), revision: slowConfig.revision });
    await waitFor(async () => (await window.club.getCalendarConfig()).url === 'http://127.0.0.1:${port}/slow.ics');
    const oldFetch = window.club.fetchCalendar({ folder: await window.club.getFolder(), revision: (await window.club.getCalendarConfig()).revision });
    document.querySelector('[data-calendar-url]');
    await click('[data-view="settings"]');
    await waitFor(() => document.querySelector('[data-settings-tab="invoices"]'));
    await click('[data-settings-tab="invoices"]');
    await waitFor(() => document.querySelector('[data-calendar-url]'));
    document.querySelector('[data-calendar-url]').value = 'http://127.0.0.1:${port}/b.ics';
    const bConfig = await window.club.getCalendarConfig();
    await window.club.setCalendarConfig('http://127.0.0.1:${port}/b.ics', { folder: await window.club.getFolder(), revision: bConfig.revision });
    await waitFor(async () => (await window.club.getCalendarConfig()).url === 'http://127.0.0.1:${port}/b.ics');
    await click('[data-view="calendar"]');
    await waitFor(() => document.querySelector('.calendar-grid'));
    const slowResult = await oldFetch;
    if (!slowResult.stale) throw new Error('The slow source was not rejected as stale');
    await new Promise(resolve => setTimeout(resolve, 500));
    if (document.body.textContent.includes('Langsam')) throw new Error('An old in-flight request published stale events');

    await click('[data-view="settings"]');
    await waitFor(() => document.querySelector('[data-settings-tab="invoices"]'));
    await click('[data-settings-tab="invoices"]');
    await waitFor(() => document.querySelector('[data-action="clear-calendar-url"]'));
    const clearConfig = await window.club.getCalendarConfig();
    await window.club.setCalendarConfig(null, { folder: await window.club.getFolder(), revision: clearConfig.revision });
    await waitFor(async () => (await window.club.getCalendarConfig()).url === null);
    await click('[data-view="calendar"]');
    await waitFor(() => document.querySelector('.empty')?.textContent.includes('noch keine Kalender-URL'));
    if ((await window.club.getCalendarConfig()).url !== null) throw new Error('Clearing the URL must persist');
    })()`);
  } finally {
    try {
      await devtools.sendCommand('Emulation.setTimezoneOverride', { timezoneId: 'Europe/Berlin' });
    } finally {
      devtools.detach();
    }
  }
}

async function invoiceDraftSmoke(window, calendarPort, setInvoiceFeed) {
  const folder = await window.webContents.executeJavaScript('window.club.getFolder()');
  const root = path.dirname(folder);
  const invalidInvoiceTemplateFile = path.join(root, 'invoice-template-invalid-smoke.html');
  const invoiceTemplateFile = path.join(root, 'invoice-template-smoke.html');
  const redesignedInvoiceTemplateFile = path.join(root, 'invoice-template-redesigned-smoke.html');
  const invoiceCssFile = path.join(root, 'invoice-css-smoke.css');
  const redesignedInvoiceCssFile = path.join(root, 'invoice-css-redesigned-smoke.css');
  const invoiceTemplate = (revision, fields) =>
    `<main class="invoice-smoke-${revision}"><h1>Layout ${revision} {{invoice_number}}</h1>${fields
      .map(field => `<section>{{${field}}}</section>`).join('')}</main>`;
  const invoiceFields = [
    'issuer_name', 'issuer_address', 'issuer_identifier', 'recipient_name',
    'recipient_company', 'recipient_address', 'invoice_date', 'service_details',
    'due_date', 'items', 'total', 'bank_name', 'iban', 'bic', 'girocode'
  ];
  await Promise.all([
    fs.writeFile(invalidInvoiceTemplateFile, invoiceTemplate('invalid', invoiceFields.filter(field => field !== 'total'))),
    fs.writeFile(invoiceTemplateFile, invoiceTemplate('a', invoiceFields)),
    fs.writeFile(redesignedInvoiceTemplateFile, invoiceTemplate('b', [...invoiceFields].reverse())),
    fs.writeFile(invoiceCssFile, '.invoice-smoke-a { color: rgb(1, 2, 3); }'),
    fs.writeFile(redesignedInvoiceCssFile, '.invoice-smoke-b { color: rgb(4, 5, 6); }')
  ]);
  const originalShowOpenDialog = dialog.showOpenDialog;
  const invoiceTemplateSelections = [
    invalidInvoiceTemplateFile, invoiceTemplateFile, invoiceTemplateFile, redesignedInvoiceTemplateFile
  ];
  const invoiceCssSelections = [invoiceCssFile, redesignedInvoiceCssFile];
  let templateSelection = 0;
  let cssSelection = 0;
  dialog.showOpenDialog = (browserWindow, options) => {
    if (options.title === 'HTML-Rechnungsvorlage auswählen') {
      const selected = invoiceTemplateSelections[Math.min(templateSelection++, invoiceTemplateSelections.length - 1)];
      return Promise.resolve({ canceled: false, filePaths: [selected] });
    }
    if (options.title === 'Gemeinsame CSS-Datei für PDF-Dokumente auswählen') {
      const selected = invoiceCssSelections[Math.min(cssSelection++, invoiceCssSelections.length - 1)];
      return Promise.resolve({ canceled: false, filePaths: [selected] });
    }
    return originalShowOpenDialog.call(dialog, browserWindow, options);
  };
  const issuance = await window.webContents.executeJavaScript(`(async () => {
    const waitFor = async test => {
      for (let i = 0; i < 200; i++) {
        const value = await test();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error('Timed out waiting for invoice scenario');
    };
    await waitFor(() => document.querySelector('[data-view="invoices"]'));
    const modules = await window.club.getModules();
    const folder = await window.club.getFolder();
    await window.club.setModules({ ...modules, invoices: false }, {
      folder,
      revision: (await window.club.reloadModules()).revision
    });
    const initialSettings = await window.club.getInvoiceSettings();
    const foreignSettings = await window.club.saveInvoiceSettings({
      ...initialSettings.settings, issuerName: 'Vorhandener Verein', bankName: 'Vorhandene Bank', issuerCountryCode: 'AT'
    }, { folder, revision: initialSettings.revision });
    if (foreignSettings.conflict) throw new Error(foreignSettings.conflict);
    document.querySelector('[data-view="settings"]').click();
    await waitFor(() => document.querySelector('[data-settings-tab="invoices"]'));
    if (!document.querySelector('[data-module-nav="invoices"]').hidden) {
      throw new Error('Invoices must be disabled while testing the club settings');
    }
    const generalTab = document.querySelector('[data-settings-tab="general"]');
    if (generalTab.getAttribute('aria-selected') !== 'true') generalTab.click();
    const clubField = key => document.querySelector('[data-club-setting="' + key + '"]');
    const saveClub = await waitFor(() => !document.body.inert && document.querySelector('[data-action="save-club-settings"]:enabled'));
    if (clubField('issuerName').value !== 'Vorhandener Verein' || clubField('bankName').value !== 'Vorhandene Bank' ||
        clubField('chair').value !== '' || clubField('deputyChair').value !== '' || clubField('issuerCountryCode')) {
      throw new Error('General settings must show existing club data and blank optional chairs with invoices disabled');
    }
    clubField('deputyChair').value = 'Alex Beispiel';
    saveClub.click();
    await waitFor(() => {
      if (document.body.inert) return false;
      const error = document.querySelector('.notice.error');
      if (error) throw new Error('Saving club data failed: ' + error.textContent);
      return document.querySelector('.notice')?.textContent.includes('Vereinsdaten wurden gespeichert');
    });
    if ((await window.club.getInvoiceSettings()).settings.deputyChair !== 'Alex Beispiel') {
      throw new Error('The second chair must persist without a first chair');
    }
    await window.club.setModules({ ...modules, invoices: true }, {
      folder,
      revision: (await window.club.reloadModules()).revision
    });
    document.querySelector('[data-action="reload-modules"]').click();
    await waitFor(() => !document.querySelector('[data-module-nav="invoices"]').hidden);
    document.querySelector('[data-settings-tab="invoices"]').click();
    await waitFor(() => document.querySelector('[data-action="choose-invoice-template"]'));
    if (document.querySelector('[data-club-setting], [data-invoice-setting="issuerName"], [data-invoice-setting="bankName"]')) {
      throw new Error('Club fields must appear only in the general settings');
    }
    document.querySelector('[data-action="save-invoice-settings"]').click();
    await waitFor(() => !document.body.inert && document.querySelector('.notice')?.textContent.includes('Rechnungseinstellungen wurden gespeichert'));
    const clubSettings = (await window.club.getInvoiceSettings()).settings;
    if (clubSettings.issuerCountryCode !== 'AT' || clubSettings.deputyChair !== 'Alex Beispiel' ||
        clubSettings.issuerName !== 'Vorhandener Verein' || clubSettings.bankName !== 'Vorhandene Bank') {
      throw new Error('Saving invoice settings must preserve the club data');
    }
    document.querySelector('[data-action="choose-invoice-template"]').click();
    await waitFor(() => document.querySelector('.notice.error')?.textContent.includes('Pflichtplatzhalter'));
    if (await window.club.getInvoiceTemplate() !== null) {
      throw new Error('An incomplete invoice template must be rejected without replacing the active template');
    }
    const originalConfirm = window.confirmAction;
    window.confirmAction = () => true;
    document.querySelector('[data-action="choose-invoice-template"]').click();
    await waitFor(async () => (await window.club.getInvoiceTemplate())?.endsWith('/invoice.html'));
    document.querySelector('[data-settings-tab="general"]').click();
    await waitFor(() => document.querySelector('[data-action="choose-protocol-css"]'));
    document.querySelector('[data-action="choose-protocol-css"]').click();
    await waitFor(async () => (await window.club.getProtocolCss())?.endsWith('/pdf.css'));
    document.querySelector('[data-settings-tab="invoices"]').click();
    await waitFor(() => document.querySelector('[data-action="reset-invoice-template"]'));
    window.confirmAction = originalConfirm;
    const importedTemplate = await window.club.getInvoiceTemplate();
    document.querySelector('[data-action="reset-invoice-template"]').click();
    const confirmation = await waitFor(() => document.querySelector('[data-confirmation-dialog]'));
    const confirmButton = confirmation.querySelector('[data-confirmation-confirm]');
    if (!confirmation.open || confirmButton?.textContent !== 'Zurücksetzen' ||
        !confirmButton.classList.contains('danger') ||
        confirmation.querySelector('[data-confirmation-cancel]')?.textContent !== 'Abbrechen') {
      throw new Error('Template reset must use a German, action-specific confirmation dialog');
    }
    confirmation.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    if (!confirmation.open) throw new Error('Clicking outside the confirmation must not dismiss it');
    confirmation.dispatchEvent(new Event('cancel', { cancelable: true }));
    await waitFor(() => !document.querySelector('[data-confirmation-dialog]'));
    await waitFor(() => !document.body.inert);
    if (!(await window.club.getInvoiceTemplate())) {
      throw new Error('Cancelling template reset must preserve the imported invoice template');
    }
    document.querySelector('[data-action="reset-invoice-template"]').click();
    const resetConfirmation = await waitFor(() => document.querySelector('[data-confirmation-dialog]'));
    resetConfirmation.querySelector('[data-confirmation-confirm]').click();
    await waitFor(async () => !document.body.inert && (await window.club.getInvoiceTemplate()) === null);
    const defaultPreview = await window.club.previewInvoiceHtml({
      id: 'b6f9c26e-9f4d-4c3a-a864-8e235fb91dc1',
      invoiceDate: '2026-11-20',
      serviceDate: '2026-11-20',
      servicePeriodStart: '',
      servicePeriodEnd: '',
      dueDate: '2026-12-01',
      recipient: {
        name: 'Beispiel',
        company: '',
        street: 'Vereinsweg 1',
        postalCode: '12345',
        city: 'Musterstadt',
        countryCode: 'DE'
      },
      items: [{ description: 'Beitrag', quantity: '1', unit: 'Stück', unitPriceCents: 100 }]
    }, { folder });
    if (!defaultPreview.includes('<main class="invoice">') || !defaultPreview.includes('Beitrag')) {
      throw new Error('Resetting the invoice template must restore the packaged default for draft preview');
    }
    document.querySelector('[data-action="choose-invoice-template"]').click();
    await waitFor(async () => (await window.club.getInvoiceTemplate())?.endsWith('/invoice.html'));
    window.confirmAction = originalConfirm;
    document.querySelector('[data-view="invoices"]').click();
    await waitFor(() => document.querySelector('[data-action="new-invoice"]'));
    document.querySelector('[data-action="new-invoice"]').click();
    await waitFor(() => document.querySelector('[data-invoice-field="recipient.name"]'));
    const setValue = (selector, value) => {
      const input = document.querySelector(selector);
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    setValue('[data-invoice-field="recipient.name"]', 'Alex <Script>');
    setValue('[data-invoice-field="recipient.company"]', 'Firma & Partner');
    setValue('[data-invoice-field="recipient.street"]', 'Hauptstraße 1');
    setValue('[data-invoice-field="recipient.postalCode"]', '12345');
    setValue('[data-invoice-field="recipient.city"]', 'Musterstadt');
    setValue('[data-invoice-item-field="description"]', 'Mitgliedsbeitrag');
    setValue('[data-invoice-item="0"][data-invoice-item-field="quantity"]', '2');
    setValue('[data-invoice-item="0"][data-invoice-item-field="unitPriceEuro"]', '3,50');
    if (document.querySelector('[data-invoice-item-total="0"]').textContent !== '7,00 €') {
      throw new Error('The first invoice position must show 7,00 €');
    }
    document.querySelector('[data-action="add-invoice-item"]').click();
    await waitFor(() => document.querySelector('[data-invoice-item="1"][data-invoice-item-field="unitPriceEuro"]'));
    setValue('[data-invoice-item="1"][data-invoice-item-field="description"]', 'Weitere Leistung');
    setValue('[data-invoice-item="1"][data-invoice-item-field="quantity"]', '0.125');
    setValue('[data-invoice-item="1"][data-invoice-item-field="unitPriceEuro"]', '0,04');
    if (document.querySelector('[data-invoice-item-total="1"]').textContent !== '0,01 €' ||
        document.querySelector('[data-invoice-total]').textContent !== '7,01 €') {
      throw new Error('The rounded second position and invoice total must be visible');
    }
    setValue('[data-invoice-item="1"][data-invoice-item-field="unitPriceEuro"]', '0,004');
    if (document.querySelector('[data-invoice-total]').textContent.includes('7,01')) {
      throw new Error('Invalid price precision must not leave a stale total visible');
    }
    document.querySelector('[data-action="save-invoice"]').click();
    await waitFor(() => !document.body.inert && document.querySelector('.notice.error')?.textContent.includes('Einzelpreis'));
    if ((await window.club.listInvoices()).length !== 0 ||
        document.querySelector('[data-invoice-item="1"][data-invoice-item-field="unitPriceEuro"]').value !== '0,004') {
      throw new Error('An invalid euro amount must be retained for correction and not saved');
    }
    setValue('[data-invoice-item="1"][data-invoice-item-field="unitPriceEuro"]', '0,04');
    setValue('[data-invoice-item="0"][data-invoice-item-field="quantity"]', '3');
    if (document.querySelector('[data-invoice-total]').textContent !== '10,51 €') {
      throw new Error('Changing a quantity must update the total');
    }
    setValue('[data-invoice-item="0"][data-invoice-item-field="quantity"]', '2');
    await waitFor(() => document.querySelector('[data-action="save-invoice"]'));
    document.querySelector('[data-action="save-invoice"]').click();
    await waitFor(async () => (await window.club.listInvoices()).length === 1);
    const savedInvoice = (await window.club.listInvoices())[0];
    if (savedInvoice.invoice.recipient.countryCode !== 'DE' ||
        document.querySelector('[data-invoice-field="recipient.countryCode"]')) {
      throw new Error('New recipients must default to DE without a country-code input');
    }
    const listItem = document.querySelector('[data-action="select-invoice"][data-id="' + savedInvoice.invoice.id + '"]');
    const listName = listItem.querySelector('strong');
    const listCompany = listItem.querySelector('.invoice-list-company');
    if (listName?.textContent !== 'Alex <Script>' || listCompany?.textContent !== 'Firma & Partner' ||
        listName.nextElementSibling !== listCompany ||
        Number(getComputedStyle(listName).fontWeight) <= Number(getComputedStyle(listCompany).fontWeight)) {
      throw new Error('The invoice list must show a bold customer name followed by the regular company name');
    }
    try {
      await window.club.saveInvoice(savedInvoice.invoice, savedInvoice.revision, { folder: folder + '-stale' });
      throw new Error('An invoice save with a stale folder must be rejected');
    } catch (error) {
      if (!error.message.includes('Der aktive Datenordner hat sich geändert')) throw error;
    }
    await window.club.saveInvoice({
      ...savedInvoice.invoice, recipient: { ...savedInvoice.invoice.recipient, countryCode: 'AT' }
    }, savedInvoice.revision, { folder });
    await waitFor(() => !document.body.inert && document.querySelector('[data-action="select-invoice"]')?.textContent.includes('7,01 €'));
    document.querySelector('[data-action="select-invoice"]').click();
    await waitFor(() => !document.body.inert && document.querySelector('[data-invoice-item="0"][data-invoice-item-field="unitPriceEuro"]')?.value === '3,50');
    document.querySelector('[data-action="save-invoice"]').click();
    await waitFor(() => !document.body.inert && document.querySelector('.notice')?.textContent.includes('Rechnungsentwurf wurde gespeichert'));
    if ((await window.club.listInvoices())[0].invoice.recipient.countryCode !== 'AT') {
      throw new Error('Editing a draft must preserve its existing recipient country code');
    }
    const previewHtml = await window.club.previewInvoiceHtml((await window.club.listInvoices())[0].invoice, { folder });
    const preview = new DOMParser().parseFromString(previewHtml, 'text/html');
    const text = preview.body.textContent;
    if (!text.includes('Alex <Script>') || !text.includes('7,01 €') || !text.includes('7,00 €') || !text.includes('0,01 €') ||
        preview.querySelector('script') || preview.querySelector('main')?.className !== 'invoice-smoke-a' ||
        ![...preview.querySelectorAll('style')].some(style =>
          style.textContent.includes('.invoice-smoke-a { color: rgb(1, 2, 3); }'))) {
      throw new Error('The invoice HTML must contain the escaped recipient and rounded amounts');
    }
    const currentSettings = await window.club.getInvoiceSettings();
    const savedSettings = await window.club.saveInvoiceSettings({
      ...currentSettings.settings,
      issuerName: 'Sportverein Muster',
      issuerStreet: 'Vereinsweg 2',
      issuerPostalCode: '12345',
      issuerCity: 'Musterstadt',
      issuerCountryCode: 'DE',
      issuerIdentifier: 'VR 1234',
      issuerIdentifierType: 'registration',
      bankName: 'Musterbank',
      iban: 'DE89370400440532013000',
      bic: 'COBADEFFXXX',
      invoicePrefix: 'ZUG',
      invoiceStartNumber: 7
    }, { folder, revision: currentSettings.revision });
    if (savedSettings.conflict) throw new Error(savedSettings.conflict);
    const release = document.querySelector('.invoice-release');
    const dropdown = release.querySelector('details');
    const pdfAction = dropdown.querySelector('[data-action="issue-invoice"]');
    if (release.querySelector('[data-action="prepare-invoice-email"]')?.textContent !== 'E-Mail senden' ||
        document.querySelector('[data-action="preview-invoice"]') ||
        dropdown.open || pdfAction.checkVisibility()) {
      throw new Error('Email must be the primary action, with PDF creation in the closed dropdown and no HTML preview button');
    }
    dropdown.querySelector('summary').click();
    if (!dropdown.open || !pdfAction.checkVisibility() || pdfAction.textContent !== 'PDF erstellen') {
      throw new Error('The dropdown must reveal the PDF creation action');
    }
    pdfAction.click();
    try {
      await waitFor(() => document.querySelector('[data-action="preview-issued-invoice"]'));
    } catch (error) {
      const invoices = await window.club.listInvoices().catch(listError => listError);
      const issuedInvoice = Array.isArray(invoices)
        ? invoices.find(item => item.invoice.id === savedInvoice.invoice.id)
        : null;
      throw new Error(error.message + '; invoice issuance diagnostics: ' + JSON.stringify({
        notice: document.querySelector('.notice')?.textContent.trim() || null,
        invoiceStatus: document.querySelector('.status')?.textContent.trim() || null,
        bodyInert: document.body.inert,
        issueActionPresent: Boolean(document.querySelector('[data-action="issue-invoice"]')),
        previewActionPresent: Boolean(document.querySelector('[data-action="preview-issued-invoice"]')),
        invoiceFound: Boolean(issuedInvoice),
        invoiceIssued: Boolean(issuedInvoice?.issued),
        invoiceNumber: issuedInvoice?.issued?.number || null,
        pdfRevisionCount: issuedInvoice?.issued?.pdfRevisions?.length ?? null,
        invoiceListError: invoices instanceof Error ? invoices.message : null
      }));
    }
    const issued = (await window.club.listInvoices()).find(item => item.issued);
    if (!issued || issued.issued.snapshot.totalCents !== 701 ||
        issued.issued.number !== 'ZUG-' + issued.invoice.invoiceDate.slice(0, 4) + '-0007' ||
        issued.issued.snapshot.invoice.recipient.countryCode !== 'AT' ||
        issued.issued.snapshot.issuer.address.countryCode !== 'DE') {
      throw new Error('Issuance must persist the expected annual number and frozen amount');
    }
    const previousRevision = issued.issued.pdfRevisions[0];
    const previousPdf = new Uint8Array(await window.club.readInvoicePdf(
      issued.invoice.id, { folder }, previousRevision.id));
    document.querySelector('[data-view="settings"]').click();
    await waitFor(() => document.querySelector('[data-settings-tab="invoices"]'));
    document.querySelector('[data-settings-tab="invoices"]').click();
    document.querySelector('[data-action="choose-invoice-template"]').click();
    await waitFor(async () => (await window.club.getInvoiceTemplate())?.endsWith('/invoice.html'));
    document.querySelector('[data-settings-tab="general"]').click();
    await waitFor(() => document.querySelector('[data-action="choose-protocol-css"]'));
    document.querySelector('[data-action="choose-protocol-css"]').click();
    await waitFor(async () => (await window.club.getProtocolCss())?.endsWith('/pdf.css'));
    document.querySelector('[data-view="invoices"]').click();
    await waitFor(() => document.querySelector('[data-action="redesign-invoice"]'));
    document.querySelector('[data-action="redesign-invoice"]').click();
    await waitFor(async () => {
      const current = (await window.club.listInvoices()).find(item => item.invoice.id === issued.invoice.id);
      return current?.issued?.pdfRevisions?.length === 2;
    });
    const redesigned = (await window.club.listInvoices()).find(item => item.invoice.id === issued.invoice.id);
    const currentPdf = new Uint8Array(await window.club.readInvoicePdf(issued.invoice.id, { folder }));
    document.querySelector('[data-invoice-pdf-revision]').value = previousRevision.id;
    document.querySelector('[data-invoice-pdf-revision]').dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => document.querySelector('[data-invoice-pdf-revision]')?.value === previousRevision.id);
    document.querySelector('[data-action="preview-issued-invoice"]').click();
    await waitFor(() => document.querySelector('.preview-pane iframe')?.src.startsWith('blob:'));
    document.querySelector('[data-invoice-pdf-revision]').value = redesigned.issued.pdfRevisions[1].id;
    document.querySelector('[data-invoice-pdf-revision]').dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => document.querySelector('[data-invoice-pdf-revision]')?.value === redesigned.issued.pdfRevisions[1].id);
    return {
      id: issued.invoice.id,
      number: issued.issued.number,
      pdf: Array.from(currentPdf),
      previousPdf: Array.from(previousPdf),
      revisions: redesigned.issued.pdfRevisions
    };
  })()`);
  dialog.showOpenDialog = originalShowOpenDialog;
  const pdf = Buffer.from(issuance.pdf);
  const previousPdf = Buffer.from(issuance.previousPdf);
  const { extractXml, validatePdfA, validateXml } = await import('@lucaapp/zugferd-ts');
  assert.notDeepEqual(previousPdf, pdf, 'redesign must create a distinct PDF revision');
  const validateArtifact = async (artifact, label) => {
    const xml = await extractXml(artifact);
    assert.match(xml, new RegExp(`<ram:ID>${issuance.number}</ram:ID>`));
    assert.match(xml, /<ram:GrandTotalAmount>7\.01<\/ram:GrandTotalAmount>/);
    assert.match(xml, /Mitgliedsbeitrag/);
    assert.match(xml, /Weitere Leistung/);
    assert.match(xml, /DE89370400440532013000/);
    assert.match(xml, /Alex &lt;Script&gt;/);
    assert.equal((await validateXml(xml, { profile: 'EN16931' })).valid, true,
      `${label} must contain schema- and EN-16931-valid invoice XML`);
    assert.equal((await validatePdfA(artifact)).valid, true,
      `${label} must pass the ZUGFeRD package PDF/A-3 check`);
    if (process.env.CLUBMANAGER_VERAPDF) {
      const pdfPath = path.join(os.tmpdir(), `clubmanager-verapdf-${randomUUID()}.pdf`);
      try {
        await fs.writeFile(pdfPath, artifact);
        const report = JSON.parse(execFileSync(process.env.CLUBMANAGER_VERAPDF,
          ['--flavour', '3b', '--format', 'json', pdfPath], { encoding: 'utf8' }));
        const results = report.report.jobs[0].validationResult;
        const validation = Array.isArray(results) ? results[0] : results;
        assert.equal(validation.compliant, true,
          `${label} must pass independent veraPDF validation: ${JSON.stringify(validation)}`);
      } finally {
        await fs.rm(pdfPath, { force: true });
      }
    }
    return xml;
  };
  const [previousXml, xml] = await Promise.all([
    validateArtifact(previousPdf, 'the original PDF revision'),
    validateArtifact(pdf, 'the redesigned PDF revision')
  ]);
  assert.equal(previousXml, xml, 'redesign must preserve the exact embedded invoice XML');

  const reloaded = new Promise(resolve => window.webContents.once('did-finish-load', resolve));
  window.webContents.reload();
  await reloaded;
  const downloaded = await window.webContents.executeJavaScript(`(async () => {
    const waitFor = async test => {
      for (let i = 0; i < 200; i++) {
        const value = await test();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error('Timed out waiting for issued invoice reload');
    };
    await waitFor(() => document.querySelector('#app')?.dataset.modulesLoaded === 'true');
    if (!(await window.club.getModules()).invoices) {
      throw new Error('The invoice module must remain enabled after reloading the issued invoice');
    }
    document.querySelector('[data-view="invoices"]').click();
    const select = await waitFor(() => document.querySelector('[data-action="select-invoice"][data-id="${issuance.id}"]'));
    select.click();
    await waitFor(() => document.querySelector('[data-action="preview-issued-invoice"]'));
    if (![...document.querySelectorAll('[data-invoice-field], [data-invoice-item-field]')].every(input => input.disabled) ||
        document.querySelector('[data-action="save-invoice"]') ||
        document.querySelector('[data-action="issue-invoice"]')) {
      throw new Error('Reloaded issued invoice contents must be read-only');
    }
    const record = (await window.club.listInvoices()).find(item => item.invoice.id === '${issuance.id}');
    try {
      await window.club.saveInvoice({ ...record.invoice, recipient: { ...record.invoice.recipient, name: 'Manipuliert' } }, record.revision,
        { folder: await window.club.getFolder() });
      throw new Error('An issued invoice must reject content changes after reload');
    } catch (error) {
      if (!error.message.includes('ausgestellte Rechnung')) throw error;
    }
    document.querySelector('[data-action="preview-issued-invoice"]').click();
    await waitFor(() => document.querySelector('.preview-pane iframe')?.src.startsWith('blob:'));
    const pdf = new Uint8Array(await window.club.readInvoicePdf(record.invoice.id, { folder: await window.club.getFolder() }));
    document.querySelector('[data-action="download-invoice-pdf"]').click();
    await waitFor(() => document.querySelector('.notice')?.textContent.includes('wurde heruntergeladen'));
    return Array.from(pdf);
  })()`);
  assert.deepEqual(Buffer.from(downloaded), pdf, 'preview and download must use the issued PDF revision');
  let calendarInvoiceId = null;
  if (calendarPort !== undefined) {
    calendarInvoiceId = await window.webContents.executeJavaScript(`(async () => {
    const RealDate = Date;
    class FixedDate extends RealDate {
      constructor(...args) {
        super(...(args.length ? args : ['2026-11-21T12:00:00Z']));
      }
      static now() {
        return new RealDate('2026-11-21T12:00:00Z').getTime();
      }
    }
    window.Date = FixedDate;
    let unexpectedConfirmation = '';
    const waitFor = async test => {
      for (let i = 0; i < 200; i++) {
        const value = await test();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error('Timed out waiting for calendar invoice draft: ' + JSON.stringify({
        error: document.querySelector('.notice.error')?.textContent || 'none',
        dialogOpen: Boolean(document.querySelector('[data-calendar-event-dialog]')),
        bodyInert: document.body.inert,
        content: document.querySelector('.content')?.innerText.slice(0, 500),
        confirmation: unexpectedConfirmation
      }));
    };
    const folder = await window.club.getFolder();
    const config = await window.club.getCalendarConfig();
    await window.club.setCalendarConfig('http://127.0.0.1:${calendarPort}/invoice-source.ics', {
      folder, revision: config.revision
    });
    document.querySelector('[data-view="calendar"]').click();
    await waitFor(() => !document.body.inert && document.querySelector('.calendar-grid'));
    document.querySelector('[data-action="calendar-today"]').click();
    await waitFor(() => !document.body.inert && document.querySelector('.calendar-grid'));
    const event = await waitFor(() => [...document.querySelectorAll('.calendar-grid-event')]
      .find(button => button.dataset.eventTitle === 'Vereinsfest' && button.dataset.startDate === '2026-11-27'));
    event.click();
    const dialog = await waitFor(() => document.querySelector('[data-calendar-event-dialog]'));
    const create = dialog.querySelector('[data-action="create-invoice-from-calendar"]');
    if (!create) throw new Error('The calendar detail must offer an explicit draft action');
    const originalConfirm = window.confirmAction;
    window.confirmAction = message => { unexpectedConfirmation = message; return true; };
    create.click();
    await waitFor(() => !document.body.inert && document.querySelector('[data-calendar-source]'));
    window.confirmAction = originalConfirm;
    if (unexpectedConfirmation) throw new Error('An unexpected duplicate prompt was shown: ' + unexpectedConfirmation);
    const read = selector => document.querySelector(selector)?.value;
    if (read('[data-invoice-field="invoiceDate"]') !== '2026-11-21' ||
        read('[data-invoice-field="serviceDate"]') !== '' ||
        read('[data-invoice-field="servicePeriodStart"]') !== '2026-11-27' ||
        read('[data-invoice-field="servicePeriodEnd"]') !== '2026-11-28' ||
        read('[data-invoice-item-field="description"]') !== 'Herbstabend' ||
        read('[data-invoice-field="recipient.name"]') !== 'Jana Muster' ||
        read('[data-invoice-field="recipient.street"]') !== 'Musterstraße 12a' ||
        read('[data-invoice-field="recipient.postalCode"]') !== '01234' ||
        read('[data-invoice-field="recipient.city"]') !== 'Neustadt am Fluss' ||
        read('[data-invoice-item-field="unitPriceEuro"]') !== '0,00') {
      throw new Error('A calendar draft must prefill the booking name and address while keeping event dates and normal invoice defaults');
    }
    const setInput = (selector, value) => {
      const input = document.querySelector(selector);
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    setInput('[data-invoice-field="recipient.name"]', 'Kalenderkunde');
    setInput('[data-invoice-item-field="unitPriceEuro"]', '25,00');
    document.querySelector('[data-action="save-invoice"]').click();
    await waitFor(() => !document.body.inert && document.querySelector('.status')?.textContent === 'Gespeichert');
    const record = (await window.club.listInvoices()).find(item =>
      item.invoice.calendarSource?.sourceUrl === 'http://127.0.0.1:${calendarPort}/invoice-source.ics');
    if (!record || record.invoice.calendarSource.eventId !== 'calendar-series@2026-11-27T00:00:00.000Z' ||
        record.invoice.calendarSource.uidless ||
        JSON.stringify(record.invoice.calendarSource.snapshot) !== JSON.stringify({
          title: 'Vereinsfest',
          start: '2026-11-27T00:00:00.000Z',
          end: '2026-11-29T00:00:00.000Z',
          allDay: true
        })) {
      throw new Error('A saved calendar draft must retain the exact recurring instance and an independent source snapshot');
    }
    try {
      await window.club.saveInvoice({
        ...record.invoice,
        calendarSource: { ...record.invoice.calendarSource, eventId: '' }
      }, record.revision, { folder });
      throw new Error('An invalid calendar source must not be persisted');
    } catch (error) {
      if (!error.message.includes('Ungültige Kalenderverknüpfung')) throw error;
    }
    document.querySelector('[data-view="calendar"]').click();
    await waitFor(() => !document.body.inert && document.querySelector('.calendar-grid'));
    const sameOccurrence = await waitFor(() => [...document.querySelectorAll('.calendar-grid-event')]
      .find(button => button.dataset.eventTitle === 'Vereinsfest' && button.dataset.startDate === '2026-11-27'));
    sameOccurrence.click();
    const duplicateDialog = await waitFor(() => document.querySelector('[data-calendar-event-dialog]'));
    let duplicatePrompt = '';
    window.confirmAction = message => { duplicatePrompt = message; return false; };
    duplicateDialog.querySelector('[data-action="create-invoice-from-calendar"]').click();
    await waitFor(() => !document.body.inert);
    if (!duplicatePrompt.includes('Kalenderkunde') ||
        (await window.club.listInvoices()).filter(item => item.invoice.calendarSource?.eventId === record.invoice.calendarSource.eventId).length !== 1) {
      throw new Error('Existing linked invoices must be shown before a duplicate draft is cancelled');
    }
    window.confirmAction = () => true;
    duplicateDialog.querySelector('[data-action="create-invoice-from-calendar"]').click();
    await waitFor(() => !document.body.inert && document.querySelector('[data-calendar-source]'));
    document.querySelector('[data-action="select-invoice"][data-id="' + record.invoice.id + '"]').click();
    await waitFor(() => !document.body.inert && document.querySelector('[data-calendar-source]'));
    window.confirmAction = originalConfirm;
    document.querySelector('[data-view="calendar"]').click();
    await waitFor(() => !document.body.inert && document.querySelector('.calendar-grid'));
    const uidlessEvent = await waitFor(() => [...document.querySelectorAll('.calendar-grid-event')]
      .find(button => button.dataset.eventTitle === 'Termin ohne UID'));
    uidlessEvent.click();
    const uidlessDialog = await waitFor(() => document.querySelector('[data-calendar-event-dialog]'));
    uidlessDialog.querySelector('[data-action="create-invoice-from-calendar"]').click();
    await waitFor(() => !document.body.inert && document.querySelector('[data-calendar-source]'));
    if (read('[data-invoice-field="serviceDate"]') !== '2026-11-25' ||
        read('[data-invoice-field="servicePeriodStart"]') !== '' ||
        read('[data-invoice-field="servicePeriodEnd"]') !== '') {
      throw new Error('A single-day calendar event must populate only the invoice service date');
    }
    if (read('[data-invoice-item-field="description"]') !== 'Termin ohne UID' ||
        read('[data-invoice-field="recipient.name"]') !== '' ||
        read('[data-invoice-field="recipient.postalCode"]') !== '' ||
        read('[data-invoice-field="recipient.city"]') !== '' ||
        !document.querySelector('.notice')?.textContent.includes('PLZ und Ort')) {
      throw new Error('Missing, ambiguous or malformed booking fields must not be guessed');
    }
    setInput('[data-invoice-field="recipient.name"]', 'UID-loser Kunde');
    setInput('[data-invoice-field="recipient.street"]', 'Kalenderweg 2');
    setInput('[data-invoice-field="recipient.postalCode"]', '12345');
    setInput('[data-invoice-field="recipient.city"]', 'Musterstadt');
    setInput('[data-invoice-item-field="unitPriceEuro"]', '10,00');
    document.querySelector('[data-action="save-invoice"]').click();
    await waitFor(() => !document.body.inert && document.querySelector('.status')?.textContent === 'Gespeichert');
    const uidlessRecord = (await window.club.listInvoices()).find(item =>
      item.invoice.calendarSource?.snapshot.title === 'Termin ohne UID');
    if (!uidlessRecord?.invoice.calendarSource.uidless ||
        !uidlessRecord.invoice.calendarSource.eventId.startsWith('uidless:')) {
      throw new Error('UID-less event identity must remain explicitly qualified and source snapshots are retained');
    }
    return record.invoice.id;
  })()`);
    setInvoiceFeed('changed');
    await window.webContents.executeJavaScript(`(async () => {
    const waitFor = async test => {
      for (let i = 0; i < 200; i++) {
        const value = await test();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error('Timed out waiting for changed calendar feed');
    };
    document.querySelector('[data-view="calendar"]').click();
    await waitFor(() => !document.body.inert && document.querySelector('.calendar-grid'));
    document.querySelector('[data-action="calendar-refresh"]').click();
    await waitFor(() => !document.body.inert &&
      [...document.querySelectorAll('.calendar-grid-event')].some(event => event.dataset.eventTitle === 'Vereinsfest geändert'));
    const record = (await window.club.listInvoices()).find(item => item.invoice.id === '${calendarInvoiceId}');
    if (record?.invoice.calendarSource?.snapshot.title !== 'Vereinsfest' ||
        record.invoice.calendarSource.snapshot.start !== '2026-11-27T00:00:00.000Z' ||
        record.invoice.items[0].description !== 'Herbstabend' ||
        record.invoice.recipient.name !== 'Kalenderkunde' ||
        record.invoice.recipient.street !== 'Musterstraße 12a' ||
        record.invoice.servicePeriodStart !== '2026-11-27' ||
        record.invoice.servicePeriodEnd !== '2026-11-28') {
      throw new Error('Later changes to the calendar feed must not alter an existing invoice draft or its source snapshot');
    }
    })()`);
  }
  return { id: issuance.id, pdf, number: issuance.number, calendarInvoiceId };
}

async function invoicePaymentSmoke(window) {
  const result = await window.webContents.executeJavaScript(`(async () => {
    const waitFor = async test => {
      for (let i = 0; i < 200; i++) {
        const value = await test();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error('Timed out waiting for invoice payment scenario');
    };
    const setValue = (selector, value) => {
      const input = document.querySelector(selector);
      if (!input) throw new Error('Missing payment input: ' + selector);
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const settle = async () => waitFor(() => !document.body.inert);
    const folder = await window.club.getFolder();
    document.querySelector('[data-view="invoices"]').click();
    await waitFor(() => document.querySelector('[data-action="new-invoice"]'));
    document.querySelector('[data-action="new-invoice"]').click();
    await waitFor(() => document.querySelector('[data-invoice-field="recipient.name"]'));
    setValue('[data-invoice-field="recipient.name"]', 'Zahlende Person');
    setValue('[data-invoice-field="recipient.street"]', 'Hauptstraße 1');
    setValue('[data-invoice-field="recipient.postalCode"]', '12345');
    setValue('[data-invoice-field="recipient.city"]', 'Musterstadt');
    setValue('[data-invoice-field="invoiceDate"]', '2020-01-01');
    setValue('[data-invoice-field="serviceDate"]', '2020-01-01');
    setValue('[data-invoice-field="dueDate"]', '2020-01-01');
    setValue('[data-invoice-item-field="description"]', 'Jahresbeitrag');
    setValue('[data-invoice-item="0"][data-invoice-item-field="unitPriceEuro"]', '100,00');
    if (document.querySelector('[data-invoice-payment-status]')) {
      throw new Error('An invoice draft must not offer payment recording');
    }
    document.querySelector('[data-action="save-invoice"]').click();
    await waitFor(async () => !document.body.inert &&
      (await window.club.listInvoices()).some(item => item.invoice.recipient.name === 'Zahlende Person'));
    const saved = (await window.club.listInvoices()).find(item => item.invoice.recipient.name === 'Zahlende Person');
    try {
      await window.club.recordInvoicePayment(saved.invoice.id,
        { date: saved.invoice.invoiceDate, amountCents: 1000 }, saved.revision, { folder });
      throw new Error('A draft must reject privileged payment recording');
    } catch (error) {
      if (!error.message.includes('nur für ausgestellte Rechnungen')) throw error;
    }
    try {
      await window.club.recordInvoicePayment(saved.invoice.id,
        { date: saved.invoice.invoiceDate, amountCents: 1000 }, saved.revision, { folder: folder + '-stale' });
      throw new Error('A payment with a stale folder context must be rejected');
    } catch (error) {
      if (!error.message.includes('Der aktive Datenordner hat sich geändert')) throw error;
    }
    document.querySelector('.invoice-release summary').click();
    document.querySelector('[data-action="issue-invoice"]').click();
    await waitFor(() => !document.body.inert && document.querySelector('[data-invoice-payment-status]'));
    const paymentDate = saved.invoice.invoiceDate;
    const statusText = () => document.querySelector('[data-invoice-payment-status]')?.textContent;
    const remainingText = () => document.querySelector('[data-invoice-payment-remaining]')?.textContent;
    if (statusText() !== 'Unbezahlt · überfällig' || remainingText() !== '100,00 €' ||
        document.querySelector('[data-invoice-girocode-warning]')) {
      throw new Error('An issued invoice without payments must show Unbezahlt and the full balance');
    }
    const listBadge = () => document.querySelector(
      '[data-action="select-invoice"][data-id="' + saved.invoice.id + '"] [data-invoice-list-payment-status]');
    if (!listBadge()?.classList.contains('badge') || listBadge().textContent !== 'Unbezahlt · überfällig') {
      throw new Error('The invoice list must show an overdue unpaid status badge');
    }
    const isRed = element => {
      const color = getComputedStyle(element).color.match(/[0-9]+/g).map(Number);
      return color[0] > color[1] && color[0] > color[2];
    };
    if (!isRed(listBadge())) throw new Error('An overdue unpaid status badge must be red');
    const navInvoiceBadge = () => document.querySelector('[data-overdue-invoice-badge]');
    const overdueListCount = () => document.querySelectorAll('[data-action="select-invoice"] [data-invoice-overdue]').length;
    const overdueBeforePayment = overdueListCount();
    if (navInvoiceBadge().hidden || navInvoiceBadge().textContent !== String(overdueBeforePayment) ||
        !document.querySelector('[data-view="invoices"]').getAttribute('aria-label').includes(overdueBeforePayment + ' überfällig')) {
      throw new Error('The invoice navigation badge must count overdue invoices');
    }
    if (parseFloat(getComputedStyle(listBadge()).borderRadius) < listBadge().offsetHeight / 2) {
      throw new Error('The payment status badge must be pill-shaped');
    }
    setValue('[data-payment-field="date"]', paymentDate);
    setValue('[data-payment-field="amount"]', '40,00');
    document.querySelector('[data-action="record-invoice-payment"]').click();
    await waitFor(() => !document.body.inert && statusText() === 'Teilweise bezahlt · überfällig');
    if (remainingText() !== '60,00 €' ||
        !document.querySelector('[data-invoice-girocode-warning]')?.textContent.includes('100,00 €')) {
      throw new Error('A 40,00 EUR payment must leave 60,00 EUR open and warn about the fixed GiroCode total');
    }
    if (listBadge()?.textContent !== 'Teilweise bezahlt · überfällig' || !isRed(listBadge()) ||
        !listBadge().closest('[data-action="select-invoice"]').textContent.includes('offen 60,00 €')) {
      throw new Error('The invoice list must show the partial payment state and open balance');
    }
    setValue('[data-payment-field="date"]', paymentDate);
    setValue('[data-payment-field="amount"]', '60,01');
    document.querySelector('[data-action="record-invoice-payment"]').click();
    await waitFor(() => !document.body.inert &&
      document.querySelector('.notice.error')?.textContent.includes('nicht übersteigen'));
    const afterOverpay = (await window.club.listInvoices()).find(item => item.invoice.id === saved.invoice.id);
    if (afterOverpay.payments.length !== 1 || remainingText() !== '60,00 €') {
      throw new Error('An overpayment must be rejected visibly and not stored');
    }
    document.querySelector('[data-action="edit-invoice-payment"]').click();
    await waitFor(() => document.querySelector('[data-payment-edit-field="amount"]'));
    if (!document.querySelector('[data-action="record-invoice-balance"]').disabled) {
      throw new Error('The balance payment must be disabled while a payment entry is being edited');
    }
    setValue('[data-payment-edit-field="amount"]', '30,00');
    document.querySelector('[data-action="save-invoice-payment"]').click();
    await waitFor(() => !document.body.inert && remainingText() === '70,00 €');
    setValue('[data-payment-field="date"]', paymentDate);
    setValue('[data-payment-field="amount"]', '10,00');
    document.querySelector('[data-action="record-invoice-payment"]').click();
    await waitFor(() => !document.body.inert && remainingText() === '60,00 €');
    const originalConfirm = window.confirmAction;
    window.confirmAction = () => true;
    document.querySelectorAll('[data-action="delete-invoice-payment"]')[1].click();
    await waitFor(() => !document.body.inert && remainingText() === '70,00 €');
    setValue('[data-payment-field="date"]', '');
    document.querySelector('[data-action="record-invoice-balance"]').click();
    await waitFor(() => !document.body.inert &&
      document.querySelector('.notice.error')?.textContent.includes('gültiges Zahlungsdatum'));
    if ((await window.club.listInvoices()).find(item => item.invoice.id === saved.invoice.id).payments.length !== 1) {
      throw new Error('A missing payment date must not record the balance');
    }
    setValue('[data-payment-field="date"]', paymentDate);
    setValue('[data-payment-field="amount"]', '');
    let confirmation = '';
    window.confirmAction = message => { confirmation = message; return false; };
    document.querySelector('[data-action="record-invoice-balance"]').click();
    await waitFor(() => !document.body.inert);
    if (!confirmation.includes('70,00 €') || !confirmation.includes('endgültig gesperrt') ||
        remainingText() !== '70,00 €' ||
        (await window.club.listInvoices()).find(item => item.invoice.id === saved.invoice.id).payments.length !== 1) {
      throw new Error('Cancelling the balance payment must preserve entries and show the final-lock warning');
    }
    window.confirmAction = () => true;
    document.querySelector('[data-action="record-invoice-balance"]').click();
    await waitFor(() => !document.body.inert && statusText() === 'Bezahlt');
    window.confirmAction = originalConfirm;
    if (remainingText() !== '0,00 €' || document.querySelector('[data-invoice-girocode-warning]') ||
        document.querySelector('[data-payment-field="amount"]') ||
        document.querySelector('[data-action="edit-invoice-payment"]') ||
        document.querySelector('[data-action="delete-invoice-payment"]') ||
        !document.querySelector('[data-invoice-payment-lock]')) {
      throw new Error('A fully paid invoice must lock its payment entries in the interface');
    }
    const paid = (await window.club.listInvoices()).find(item => item.invoice.id === saved.invoice.id);
    for (const attempt of [
      () => window.club.recordInvoicePayment(paid.invoice.id,
        { date: paymentDate, amountCents: 100 }, paid.revision, { folder }),
      () => window.club.updateInvoicePayment(paid.invoice.id, paid.payments[0].id,
        { date: paymentDate, amountCents: 100 }, paid.revision, { folder }),
      () => window.club.deleteInvoicePayment(paid.invoice.id, paid.payments[0].id, paid.revision, { folder })
    ]) {
      try {
        await attempt();
        throw new Error('A fully paid invoice must reject privileged payment changes');
      } catch (error) {
        if (!error.message.includes('endgültig gesperrt')) throw error;
      }
    }
    if (listBadge()?.textContent !== 'Bezahlt' ||
        listBadge().closest('[data-action="select-invoice"]').textContent.includes('offen') ||
        document.querySelector('[data-action="record-invoice-balance"]') ||
        paid.payments[1].amountCents !== 7000 || paid.payments[1].date !== paymentDate) {
      throw new Error('The invoice list must show the paid state');
    }
    const overdueAfterPayment = overdueListCount();
    if (overdueAfterPayment !== overdueBeforePayment - 1 ||
        navInvoiceBadge().hidden !== (overdueAfterPayment === 0) ||
        (overdueAfterPayment && navInvoiceBadge().textContent !== String(overdueAfterPayment))) {
      throw new Error('Paying an overdue invoice must update the invoice navigation badge');
    }
    const paidColorValue = getComputedStyle(listBadge()).color;
    const paidBackgroundValue = getComputedStyle(listBadge()).backgroundColor;
    const paidColor = paidColorValue.match(/[0-9]+/g)?.map(Number);
    const paidBackground = paidBackgroundValue.match(/[0-9]+/g)?.map(Number);
    if (!paidColor || !paidBackground) {
      throw new Error('Could not inspect paid badge colors: ' + paidColorValue + ', ' + paidBackgroundValue);
    }
    if (paidColor[1] <= paidColor[0] || paidColor[1] <= paidColor[2] ||
        paidBackground[1] <= paidBackground[0] || paidBackground[1] <= paidBackground[2] ||
        parseFloat(getComputedStyle(listBadge()).borderRadius) < listBadge().offsetHeight / 2) {
      throw new Error('The paid status badge must be green and pill-shaped');
    }
    await settle();
    return { id: paid.invoice.id, payments: paid.payments };
  })()`);
  assert.equal(result.payments.length, 2);
  assert.equal(result.payments.reduce((sum, payment) => sum + payment.amountCents, 0), 10000);
  return result;
}

async function calendarCacheSmoke(window, port, setCalendarAvailable) {
  const configure = async url => {
    await window.webContents.executeJavaScript(`(async () => {
      const waitFor = async test => {
        for (let i = 0; i < 200; i++) {
          const value = await test();
          if (value) return value;
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        throw new Error('Timed out waiting for calendar configuration');
      };
      const click = selector => {
        const element = document.querySelector(selector);
        if (!element) throw new Error('Missing calendar control: ' + selector);
        element.click();
      };
      await click('[data-view="settings"]');
      await waitFor(() => document.querySelector('[data-settings-tab="invoices"]'));
      await click('[data-settings-tab="invoices"]');
      await waitFor(() => document.querySelector('[data-calendar-url]'));
      document.querySelector('[data-calendar-url]').value = ${JSON.stringify(url)};
      click('[data-action="save-calendar-url"]');
      await waitFor(async () => (await window.club.getCalendarConfig()).url === ${JSON.stringify(url)});
    })()`);
  };
  await configure(`http://127.0.0.1:${port}/cache.ics`);
  setCalendarAvailable(true);
  await window.webContents.executeJavaScript(`(async () => {
    const waitFor = async test => {
      for (let i = 0; i < 200; i++) {
        const value = await test();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error('Timed out waiting for cached calendar');
    };
    document.querySelector('[data-view="calendar"]').click();
    await waitFor(() => document.querySelector('[data-event-title="Gemeinsamer Termin"]') &&
      document.querySelector('[data-calendar-fetched-at]'));
    document.querySelector('[data-action="calendar-refresh"]').click();
    await waitFor(() => document.querySelector('[data-calendar-fetched-at]'));
  })()`);

  setCalendarAvailable(false);
  await window.webContents.executeJavaScript(`(async () => {
    const waitFor = async test => {
      for (let i = 0; i < 200; i++) {
        const value = await test();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error('Timed out waiting for stale calendar state');
    };
    document.querySelector('[data-action="calendar-refresh"]').click();
    await waitFor(() => document.querySelector('[data-calendar-stale]') &&
      document.querySelector('[data-event-title="Gemeinsamer Termin"]'));
  })()`);

  await configure(`http://127.0.0.1:${port}/missing-cache.ics`);
  setCalendarAvailable(false);
  await window.webContents.executeJavaScript(`(async () => {
    const waitFor = async test => {
      for (let i = 0; i < 200; i++) {
        const value = await test();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error('Timed out waiting for calendar fetch error');
    };
    document.querySelector('[data-view="calendar"]').click();
    await waitFor(() => document.querySelector('.calendar-grid') &&
      document.querySelector('[role="alert"]')?.textContent.includes('503'));
    if (document.querySelector('[data-calendar-fetched-at]')) {
      throw new Error('A source without a matching cache must not show a fetch time');
    }
  })()`);

  setCalendarAvailable(true);
  await window.webContents.executeJavaScript(`(async () => {
    const waitFor = async test => {
      for (let i = 0; i < 200; i++) {
        const value = await test();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error('Timed out waiting for calendar recovery');
    };
    document.querySelector('[data-action="calendar-refresh"]').click();
    await waitFor(() => document.querySelector('[data-event-title="Wiederhergestellter Termin"]') &&
      document.querySelector('[data-calendar-fetched-at]') &&
      !document.querySelector('[data-calendar-stale]'));
  })()`);
}

async function calendarRetentionSmoke(window, port, setFeed) {
  const url = `http://127.0.0.1:${port}/retention.ics`;
  await window.webContents.executeJavaScript(`(async () => {
    const folder = await window.club.getFolder();
    const config = await window.club.getCalendarConfig();
    const saved = await window.club.setCalendarConfig(${JSON.stringify(url)}, { folder, revision: config.revision });
    const result = await window.club.fetchCalendar({ folder, revision: saved.revision });
    if (result.events.length !== 4) throw new Error('Retention fixture was not fetched');
  })()`);
  setFeed('empty');
  await window.webContents.executeJavaScript(`(async () => {
    const folder = await window.club.getFolder();
    const config = await window.club.getCalendarConfig();
    const result = await window.club.fetchCalendar({ folder, revision: config.revision });
    if (result.events.length !== 4) throw new Error('Recurring occurrences were not retained');
  })()`);
  await window.webContents.executeJavaScript(`(async () => {
    const waitFor = async test => {
      for (let i = 0; i < 200; i++) {
        if (test()) return;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error('Timed out waiting for retained calendar events');
    };
    document.querySelector('[data-view="settings"]').click();
    await waitFor(() => document.querySelector('[data-settings-tab="invoices"]'));
    document.querySelector('[data-view="calendar"]').click();
    await waitFor(() => document.querySelector('[data-event-title="Retained 1"]'));
    const bar = document.querySelector('[data-event-title="Retained 1"]');
    if (bar.dataset.startDate !== '2026-11-25' || bar.dataset.endDate !== '2026-11-29') {
      throw new Error('Retained multi-day event did not span the week');
    }
    const recurringBar = document.querySelector('[data-event-title="Retained 3"]');
    if (!recurringBar || recurringBar.dataset.startDate !== '2026-11-25' || recurringBar.dataset.endDate !== '2026-11-29') {
      throw new Error('Retained recurring multi-day event did not span the week');
    }
    bar.click();
    await waitFor(() => document.querySelector('[data-calendar-event-dialog]'));
    const detail = document.querySelector('[data-calendar-event-dialog]');
    if (!detail.open || !detail.textContent.includes('Clubhaus') || detail.querySelector('input, textarea')) {
      throw new Error('Retained event details are not read-only');
    }
    detail.querySelector('[data-action="close-calendar-event"]').click();
    await waitFor(() => !document.querySelector('[data-calendar-event-dialog]'));
    document.querySelector('[data-event-title="Retained 2"]').click();
    await waitFor(() => document.querySelector('[data-calendar-event-dialog]'));
    if (!document.querySelector('[data-calendar-event-dialog] h2').textContent.includes('Retained 2')) {
      throw new Error('Colliding identified and UID-less events opened the wrong details');
    }
    document.querySelector('[data-calendar-event-dialog] [data-action="close-calendar-event"]').click();
    document.querySelector('[data-action="calendar-more"][data-date="2026-11-25"]').click();
    await waitFor(() => document.querySelector('[data-calendar-overflow-dialog]'));
    const hidden = document.querySelector('[data-calendar-overflow-dialog] [data-event-title="Retained 4"]');
    if (!hidden) throw new Error('Retained event missing from crowded-day overflow');
    hidden.click();
    await waitFor(() => document.querySelector('[data-calendar-event-dialog]'));
    document.querySelector('[data-calendar-event-dialog] [data-action="close-calendar-event"]').click();
    document.querySelector('[data-calendar-overflow-dialog] [data-action="close-calendar-overflow"]').click();
  })()`);
  setFeed('offline');
  await window.webContents.executeJavaScript(`(async () => {
    document.querySelector('[data-action="calendar-refresh"]').click();
    for (let i = 0; i < 200; i++) {
      if (document.querySelector('[data-calendar-stale]') && document.querySelector('[data-event-title="Retained 1"]')) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('Retained events or offline warning missing');
  })()`);
}

async function previewSelectionSmoke(window) {
  window.setSize(1100, 800);
  for (const module of ['meetings', 'letters']) {
    const fixtures = await window.webContents.executeJavaScript(`(async () => {
      const meetings = ${JSON.stringify(module)} === 'meetings';
      const fixtures = [];
      for (const [index, title] of ['Vorschau A', 'Vorschau B', 'Ohne Export', 'Nicht lesbar'].entries()) {
        const base = { id: crypto.randomUUID(), title, date: '2026-01-02' };
        const record = meetings
          ? { ...base, attendance: [], points: [] }
          : { ...base, includeAddress: false, address: { name: '', company: '', street: '', postalCode: '', city: '' },
              content: title, signatures: [] };
        const revision = await (meetings ? window.club.saveMeeting : window.club.saveLetter)(record, null);
        const file = index >= 2 ? null : meetings
          ? await window.club.exportMeeting(record, revision, false)
          : await window.club.exportLetter(record, revision);
        fixtures.push({ id: record.id, file });
      }
      return fixtures;
    })()`);
    const [first, second, missing, unreadable] = fixtures;
    await fs.mkdir(path.join(path.dirname(second.file), `${unreadable.id}.pdf`));
    const [a, b] = await Promise.all([first, second].map(async ({ id, file }) => ({
      id, hash: createHash('sha256').update(await fs.readFile(file)).digest('hex')
    })));
    assert.notEqual(a.hash, b.hash, `${module}: PDF fixtures must be distinct`);
    const loaded = new Promise(resolve => window.webContents.once('did-finish-load', resolve));
    window.webContents.reload();
    await loaded;
    await window.webContents.executeJavaScript(`(async () => {
      const module = ${JSON.stringify(module)};
      const [a, b, missing, unreadable] = ${JSON.stringify([a, b, missing.id, unreadable.id])};
      const meetings = module === 'meetings';
      const query = selector => document.querySelector(selector);
      for (let i = 0; i < 200 && query('#app')?.dataset.modulesLoaded !== 'true'; i++) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      const click = async selector => {
        const control = query(selector);
        if (!control) throw new Error(module + ': missing control ' + selector);
        control.click();
        for (let i = 0; i < 200 && document.body.inert; i++) await new Promise(resolve => setTimeout(resolve, 10));
        if (document.body.inert) throw new Error(module + ': action did not finish: ' + selector);
      };
      const select = id => click('[data-list-results] [data-id="' + id + '"]');
      const frame = () => query('.preview-pane iframe');
      // Capture the bytes sent to the built-in viewer without changing the app's CSP.
      const blobs = new Map();
      const createObjectURL = URL.createObjectURL;
      URL.createObjectURL = blob => {
        const url = createObjectURL(blob);
        blobs.set(url, blob);
        return url;
      };
      const assertPdf = async (fixture, scenario) => {
        if (query('[data-list-results] .selected')?.dataset.id !== fixture.id || !frame()) {
          throw new Error(module + ': ' + scenario + ' must display the selected item with an open PDF preview');
        }
        const bytes = await blobs.get(frame().src).arrayBuffer();
        const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).toHex();
        if (hash !== fixture.hash) throw new Error(module + ': ' + scenario + ' displayed the wrong PDF');
      };
      await click('[data-view="' + module + '"]');
      await select(a.id);
      await click('[data-action="' + (meetings ? 'toggle-preview' : 'toggle-letter-preview') + '"]');
      await assertPdf(a, 'opening the preview');
      const splitter = () => query('[data-preview-splitter]');
      const width = () => splitter()?.getAttribute('aria-valuenow');
      const initialWidth = width();
      splitter().focus();
      splitter().dispatchEvent(new KeyboardEvent('keydown', {
        key: initialWidth === splitter().getAttribute('aria-valuemin') ? 'ArrowLeft' : 'ArrowRight', bubbles: true
      }));
      const resizedWidth = width();
      if (resizedWidth === initialWidth) throw new Error(module + ': resizing the preview did not change its width');
      const originalFrame = frame();
      await select(b.id);
      await assertPdf(b, 'switching list items');
      if (frame() === originalFrame || new URL(frame().src).hash) {
        throw new Error(module + ': the new PDF must start in a fresh viewer at its default first page');
      }
      if (width() !== resizedWidth) throw new Error(module + ': switching items changed the preview width');

      const selectedId = () => query('[data-list-results] .selected')?.dataset.id;
      const assertMessage = (id, role, text) => {
        if (selectedId() !== id || frame() || width() !== resizedWidth ||
            !query('.preview-pane [role="' + role + '"]')?.textContent.includes(text)) {
          throw new Error(module + ': the panel should show only the expected message for the selected item: ' + text);
        }
      };
      await select(missing);
      assertMessage(missing, 'status', 'noch kein PDF exportiert');
      await select(unreadable);
      assertMessage(unreadable, 'alert', 'konnte nicht gelesen werden');
      await select(a.id);
      const switching = select(b.id);
      // The list is inert during a switch; even a queued click must not start a competing update.
      query('[data-list-results] [data-id="' + a.id + '"]').click();
      await switching;
      await assertPdf(b, 'finishing a switch with a second click while busy');
      await select(a.id);
      await assertPdf(a, 'quickly switching back from an unreadable PDF');

      const currentUrl = frame().src;
      await click('[data-action="' + (meetings ? 'export' : 'export-letter') + '"]');
      if (frame()?.src !== currentUrl || !query('.notice')?.textContent.includes('PDF gespeichert')) {
        throw new Error(module + ': re-exporting the selected item must keep the current preview snapshot');
      }

      const editorTitle = query(meetings ? '[data-field="title"]' : '[data-letter-field="title"]');
      editorTitle.value = 'Entwurf für die Vorschau';
      editorTitle.dispatchEvent(new Event('input', { bubbles: true }));
      const retainedFrame = frame();
      const originalConfirm = window.confirmAction;
      try {
        let prompted = false;
        window.confirmAction = message => {
          prompted = message.includes('Ungespeicherte Änderungen');
          return false;
        };
        await select(b.id);
        if (!prompted || frame() !== retainedFrame || selectedId() !== a.id || !editorTitle.isConnected ||
            editorTitle.value !== 'Entwurf für die Vorschau') {
          throw new Error(module + ': canceling a switch must preserve the draft, selection and PDF viewer');
        }
        window.confirmAction = () => true;
        await select(missing);
      } finally {
        window.confirmAction = originalConfirm;
      }
      assertMessage(missing, 'status', 'noch kein PDF exportiert');
      await click('.preview-pane [data-action="close-preview"]');
      await select(b.id);
      if (selectedId() !== b.id || query('.preview-pane')) {
        throw new Error(module + ': closing the empty panel must keep it closed on the next selection');
      }
      await click('[data-action="' + (meetings ? 'toggle-preview' : 'toggle-letter-preview') + '"]');
      await select(unreadable);
      assertMessage(unreadable, 'alert', 'konnte nicht gelesen werden');
      await click('.preview-pane [data-action="close-preview"]');
      if (query('.preview-pane')) throw new Error(module + ': the unreadable preview must close normally');
      await select(b.id);
      await click('[data-action="' + (meetings ? 'toggle-preview' : 'toggle-letter-preview') + '"]');
      await click('[data-view="' + (meetings ? 'letters' : 'meetings') + '"]');
      await click('[data-view="' + module + '"]');
      await select(b.id);
      if (query('.preview-pane')) throw new Error(module + ': leaving the module must not carry over the preview');
    })()`);
  }
}

async function main() {
  const taskDescription = 'Veranstaltungsort kontaktieren\nTermin bestätigen';
  app.setVersion(require('../package.json').version);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clubmanager-electron-test-'));
  process.on('exit', () => fsSync.rmSync(root, { recursive: true, force: true }));
  const data = path.join(root, 'data');
  const secondData = path.join(root, 'second-club');
  const invoiceDownloadPath = path.join(root, 'invoice-download.pdf');
  const secondCssFile = path.join(root, 'second.css');
  const customizationDirectory = path.join(data, 'customizations');
  const customizationCss = path.join(customizationDirectory, 'pdf.css');
  const customizationMeetingTemplate = path.join(customizationDirectory, 'meeting.html');
  const customizationLetterTemplate = path.join(customizationDirectory, 'letter.html');
  const cssFile = path.join(root, 'custom.css');
  const templateFile = path.join(root, 'meeting.html');
  const letterTemplateFile = path.join(root, 'letter.html');
  const signaturePng = path.join(root, 'signature.png');
  const signatureSvg = path.join(root, 'signature.svg');
  let selectedSignature = signaturePng;
  let selectedCssFile = cssFile;
  let selectedDataFolder = data;
  let calendarAvailable = true;
  let retentionFeed = 'full';
  let invoiceCalendarFeed = 'original';
  const anonymousEvent = ['BEGIN:VEVENT', 'DTSTART;VALUE=DATE:20261125',
    'DTEND;VALUE=DATE:20261130', 'SUMMARY:Retained 1', 'LOCATION:Clubhaus', 'END:VEVENT'];
  const anonymousId = require('../src/main/calendar').parseIcs(
    ['BEGIN:VCALENDAR', ...anonymousEvent, 'END:VCALENDAR'].join('\r\n'))[0].id;
  const calendarServer = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'text/calendar');
    if (request.url === '/retention.ics') {
      if (retentionFeed === 'offline') {
        response.statusCode = 503;
        response.end('unavailable');
      } else {
        response.end(['BEGIN:VCALENDAR', ...(retentionFeed === 'full' ? [1, 2, 3, 4].flatMap(number => [
          'BEGIN:VEVENT', ...(number === 1 || number === 4 ? [] : [`UID:${number === 2 ? anonymousId : `retained-${number}`}`]), 'DTSTART;VALUE=DATE:20261125',
          'DTEND;VALUE=DATE:20261130', ...(number >= 3 ? ['RRULE:FREQ=DAILY;COUNT=1'] : []),
          `SUMMARY:Retained ${number}`, 'LOCATION:Clubhaus', 'END:VEVENT'
        ]) : []), 'END:VCALENDAR'].join('\r\n'));
      }
      return;
    }
    if (request.url === '/cache.ics' || request.url === '/missing-cache.ics') {
      if (!calendarAvailable) {
        response.statusCode = 503;
        response.end('unavailable');
        return;
      }
      const title = request.url === '/cache.ics' ? 'Gemeinsamer Termin' : 'Wiederhergestellter Termin';
      response.end(`BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:${title}\r\nDTSTART:20261121T100000Z\r\nSUMMARY:${title}\r\nEND:VEVENT\r\nEND:VCALENDAR`);
      return;
    }
    if (request.url === '/slow.ics') {
      setTimeout(() => response.end('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:slow\r\nDTSTART:20261121T100000Z\r\nSUMMARY:Langsam\r\nEND:VEVENT\r\nEND:VCALENDAR'), 700);
      return;
    }
    if (request.url === '/b.ics') {
      response.end('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:b\r\nDTSTART:20261121T100000Z\r\nSUMMARY:Schnell\r\nEND:VEVENT\r\nEND:VCALENDAR');
      return;
    }
    if (request.url === '/invoice-source.ics') {
      const changed = invoiceCalendarFeed === 'changed';
      const booking = [
        `Veranstaltungsname: ${changed ? 'Herbstabend geändert' : 'Herbstabend'} `,
        ' Vor- und Nachname: Jana Muster ',
        ` Straße und Hausnummer: ${changed ? 'Anderer Weg 5' : 'Musterstraße 12a'} `,
        ' PLZ und Ort: 01234 Neustadt am Fluss ',
        ' Email: buchung@example.invalid ',
        ' Beschreibung: Bitte nicht den Namen aus dem Freitext übernehmen: Andere Person. ',
        ' Abholung Schlüssel (HH:MM): 26.11.2026 ',
        ' Rückgabe des Schlüssels (HH:MM): 29.11.2026 ',
        ' Mietgegenstand: Vereinsheim'
      ].join('\\n');
      response.end(['BEGIN:VCALENDAR', 'BEGIN:VEVENT',
        'UID:calendar-series', 'DTSTART;VALUE=DATE:20261127', 'DTEND;VALUE=DATE:20261129',
        'RRULE:FREQ=DAILY;COUNT=3', `SUMMARY:Vereinsfest${changed ? ' geändert' : ''}`,
        `DESCRIPTION:${booking}`, 'END:VEVENT',
        'BEGIN:VEVENT', 'DTSTART;VALUE=DATE:20261125', 'DTEND;VALUE=DATE:20261126',
        'SUMMARY:Termin ohne UID',
        'DESCRIPTION:Vor- und Nachname: Alex Muster\\nVor- und Nachname: Kim Muster\\nPLZ und Ort: 1234 Neustadt',
        'END:VEVENT', 'END:VCALENDAR'].join('\r\n'));
      return;
    }
    response.end([
      'BEGIN:VCALENDAR',
      'BEGIN:VTIMEZONE',
      'TZID:Europe/Berlin',
      'BEGIN:STANDARD',
      'DTSTART:19701025T030000',
      'TZOFFSETFROM:+0200',
      'TZOFFSETTO:+0100',
      'TZNAME:CET',
      'END:STANDARD',
      'BEGIN:DAYLIGHT',
      'DTSTART:19700329T020000',
      'TZOFFSETFROM:+0100',
      'TZOFFSETTO:+0200',
      'TZNAME:CEST',
      'END:DAYLIGHT',
      'END:VTIMEZONE',
      'BEGIN:VEVENT',
      'UID:berlin',
      'DTSTART;TZID=Europe/Berlin:20261121T103000',
      'DTEND;TZID=Europe/Berlin:20261121T113000',
      'SUMMARY:Berliner Termin',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:a',
      'DTSTART:20261121T100000Z',
      'DTEND:20261121T113000Z',
      'SUMMARY:Tagesordnung',
      'LOCATION:Clubhaus',
      'DESCRIPTION:Ordentliche Jahreshauptversammlung\\nWeitere Informationen',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:overflow1',
      'DTSTART:20261121T120000Z',
      'SUMMARY:Zusatztermin',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:overflow2',
      'DTSTART:20261121T130000Z',
      'SUMMARY:Weiterer Termin',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:overflow3',
      'DTSTART:20261121T140000Z',
      'SUMMARY:Dritter Termin',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:missing',
      'DTSTART:20261121T150000Z',
      'SUMMARY:Ohne Angaben',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:xss',
      'DTSTART:20261121T160000Z',
      'SUMMARY:<img src=x onerror=window.calendarXss=1>',
      'DESCRIPTION:<script>window.calendarXss=1</script>',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:conference',
      'DTSTART;VALUE=DATE:20261130',
      'DTEND;VALUE=DATE:20261202',
      'SUMMARY:Konferenz',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:multi-day-timed',
      'DTSTART:20261112T180000Z',
      'DTEND:20261117T200000Z',
      'SUMMARY:Mehrtagestermin',
      'END:VEVENT',
      ...[1, 2, 3, 4].flatMap(number => [
        'BEGIN:VEVENT',
        `UID:overlapping-multi-day-${number}`,
        'DTSTART;VALUE=DATE:20261125',
        'DTEND;VALUE=DATE:20261130',
        `SUMMARY:Gleichzeitig ${number}`,
        'END:VEVENT'
      ]),
      'BEGIN:VEVENT',
      'UID:all-day-november-21',
      'DTSTART;VALUE=DATE:20261121',
      'DTEND;VALUE=DATE:20261122',
      'SUMMARY:All-day only November 21',
      'END:VEVENT',
      ...[1, 2, 3, 4].flatMap(number => [
        'BEGIN:VEVENT',
        `UID:november-20-${number}`,
        `DTSTART:20261120T${String(160000 + number * 10000)}Z`,
        `DTEND:20261120T${String(163000 + number * 10000)}Z`,
        `SUMMARY:November 20 event ${number}`,
        'END:VEVENT'
      ]),
      'BEGIN:VEVENT',
      'UID:series',
      'DTSTART:20261121T100000Z',
      'DTEND:20261121T110000Z',
      'RRULE:FREQ=DAILY;COUNT=5',
      'EXDATE:20261124T100000Z',
      'SUMMARY:Serie',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:series',
      'RECURRENCE-ID:20261122T100000Z',
      'DTSTART:20261123T120000Z',
      'DTEND:20261123T130000Z',
      'SUMMARY:Verschoben',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:series',
      'RECURRENCE-ID:20261123T100000Z',
      'DTSTART:20261123T100000Z',
      'DTEND:20261123T110000Z',
      'STATUS:CANCELLED',
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n'));
  });
  await new Promise(resolve => calendarServer.listen(0, '127.0.0.1', resolve));
  const calendarPort = calendarServer.address().port;
  await fs.writeFile(cssFile, 'body { color: rgb(65, 43, 21); }');
  await fs.writeFile(templateFile, '<main><h1>Vorlage {{title}}</h1>{{attendance}}{{points}}{{open_tasks}}</main>');
  await fs.writeFile(letterTemplateFile, '<main class="letter"><h1>Briefvorlage {{title}}</h1><p>{{club_name}}</p>{{date}}{{address}}{{content}}{{signatures}}</main>');
  await fs.writeFile(signaturePng, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'));
  await fs.writeFile(signatureSvg, '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><path d="M1 15 Q20 0 39 15" fill="none" stroke="black"/></svg>');
  await fs.mkdir(data);
  await fs.mkdir(secondData);
  await fs.mkdir(customizationDirectory, { recursive: true });
  await fs.writeFile(customizationCss, 'body { color: rgb(9, 8, 7); }');
  app.setPath('userData', path.join(root, 'settings'));
  await fs.mkdir(app.getPath('userData'));
  await fs.writeFile(path.join(app.getPath('userData'), 'settings.json'), JSON.stringify({ protocolCss: cssFile }));
  let cancelCssDialog = false;
  let invoiceSaveDialogOptions;
  dialog.showOpenDialog = async (window, options) => options.properties.includes('openFile')
    ? (options.title === 'Unterschrift auswählen' ? { canceled: false, filePaths: [selectedSignature] }
      : options.title === 'HTML-Vorlage für Briefe auswählen' ? { canceled: false, filePaths: [letterTemplateFile] }
      : options.filters?.[0]?.extensions.includes('html') ? { canceled: false, filePaths: [templateFile] }
      : cancelCssDialog ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [selectedCssFile] })
    : { canceled: false, filePaths: [selectedDataFolder] };
  dialog.showSaveDialog = async (window, options) => {
    invoiceSaveDialogOptions = options;
    return { canceled: false, filePath: invoiceDownloadPath };
  };
  const pdfColors = [];
  const pdfPointHeadings = [];
  const pdfVoteResults = [];
  const pdfOpenTasks = [];
  const pdfTitles = [];
  const pdfDocuments = [];
  app.on('browser-window-created', (event, window) => {
    if (window.isVisible()) return;
    const printToPDF = window.webContents.printToPDF.bind(window.webContents);
    window.webContents.printToPDF = async options => {
      pdfTitles.push(await window.webContents.executeJavaScript('document.querySelector("main h1")?.textContent'));
      pdfDocuments.push(await window.webContents.executeJavaScript('document.body.innerHTML'));
      pdfColors.push(await window.webContents.executeJavaScript('getComputedStyle(document.body).color'));
      pdfPointHeadings.push(await window.webContents.executeJavaScript(
        `Array.from(document.querySelectorAll('.point-heading h3'), element => element.textContent)`));
      pdfVoteResults.push(await window.webContents.executeJavaScript(
        `Array.from(document.querySelectorAll('.vote-result'), element => element.textContent)`));
      pdfOpenTasks.push(await window.webContents.executeJavaScript(
        `Array.from(document.querySelectorAll('.open-task-group'), group => ({ name: group.querySelector('h3').textContent,
          tasks: [...group.querySelectorAll('li')].map(item => item.textContent) }))`));
      return printToPDF(options);
    };
  });
  const openedPaths = [];
  let openError = '';
  shell.openPath = async file => { openedPaths.push(file); return openError; };

  const timeout = setTimeout(() => {
    console.error('Electron smoke test timed out.');
    app.exit(1);
  }, 60000);
  async function focusSmokeWindow(appWindow) {
    app.focus({ steal: true });
    appWindow.focus();
    for (let attempt = 0; attempt < 50; attempt++) {
      if (await appWindow.webContents.executeJavaScript('document.hasFocus()')) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(await appWindow.webContents.executeJavaScript('document.hasFocus()'), true,
      'The smoke app window must have document focus');
  }
  async function runFolderRecoverySmoke(appWindow, mode = '', invoiceId = '', calendarInvoiceId = '') {
    const output = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(__dirname, 'electron-folder-recovery-smoke.cjs')], {
        env: {
          ...process.env,
          CLUBMANAGER_SMOKE_ROOT: root,
          CLUBMANAGER_RECOVERY_MODE: mode,
          CLUBMANAGER_INVOICE_ID: invoiceId,
          CLUBMANAGER_CALENDAR_INVOICE_ID: calendarInvoiceId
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
        else reject(new Error(`Folder recovery smoke test failed (${code}):\n${stdout}${stderr}`));
      });
    });
    if (mode === 'invoice-restart-check') {
      assert.match(output, /Electron invoice restart smoke test passed:/,
        'The invoice restart smoke must report that its assertions ran');
    }
    process.stdout.write(output);
    await focusSmokeWindow(appWindow);
  }
  let splash;
  let splashWasFirstWindow;
  let appWindowCreatedAfterSplashShown;
  app.once('browser-window-created', (event, window) => {
    splash = window;
    splashWasFirstWindow = BrowserWindow.getAllWindows().length === 1;
    window.webContents.once('did-finish-load', async () => {
      try {
        assert.equal(Menu.getApplicationMenu(), null, 'The app has no native application menu');
        assert.equal(splashWasFirstWindow, true, 'The splash is the only window created initially');
        for (let attempt = 0; attempt < 100 && !window.isVisible(); attempt++) {
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        assert.equal(window.isVisible(), true, 'The splash screen appears after its page loads');
        assert.match(await window.webContents.executeJavaScript('document.body.textContent'), /ClubManager[\s\S]*Wird gestartet/,
          'The splash screen identifies the app and indicates that it is starting');
        assert.equal(await window.webContents.executeJavaScript(
          'document.querySelector(".brand")?.complete && document.querySelector(".brand")?.naturalWidth > 0'),
          true, 'The splash screen displays the packaged app icon');
      } catch (error) {
        console.error(error);
        clearTimeout(timeout);
        app.exit(1);
      }
    });
  });
  let startupWindowHandled = false;
  let startupHandshakeObserved = false;
  app.on('browser-window-created', (event, window) => {
    if (window === splash || startupWindowHandled) return;
    startupWindowHandled = true;
    appWindowCreatedAfterSplashShown = Boolean(splash && splash.isVisible());
    const appWindowInitiallyVisible = window.isVisible();
    ipcMain.prependOnceListener('app:startup-complete', event => {
      try {
        assert.equal(event.sender, window.webContents, 'The app window reports startup completion');
        assert.equal(appWindowInitiallyVisible, false, 'The app window is initially hidden');
        assert.equal(window.isVisible(), false, 'The app window stays hidden until its first render is ready');
        assert.ok(splash && splash.isVisible(), 'The splash screen remains visible while the app initializes');
        startupHandshakeObserved = true;
      } catch (error) {
        console.error(error);
        clearTimeout(timeout);
        app.exit(1);
      }
    });
    window.webContents.once('did-finish-load', async () => {
      try {
        assert.equal(appWindowCreatedAfterSplashShown, true, 'The splash appears before the app window is created');
        assert.equal(app.commandLine.getSwitchValue('lang'), 'de-DE',
          'Chromium uses the German locale for native date controls');
        await window.webContents.executeJavaScript(`(async () => {
          for (let i = 0; i < 200 && document.querySelector('#app')?.dataset.modulesLoaded !== 'true'; i++) {
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          if (document.querySelector('main h1')?.textContent !== 'Versionsverlauf' ||
              !document.querySelector('main').textContent.includes('Version ${app.getVersion()}')) {
            throw new Error('First launch must show the current version history: ' +
              JSON.stringify({ heading: document.querySelector('main h1')?.textContent,
                content: document.querySelector('main').textContent, expectedVersion: '${app.getVersion()}' }));
          }
          const sectionedEntry = [...document.querySelectorAll('main .card')].find(card =>
            card.querySelector('h2')?.textContent === 'Version 0.1.5');
          const sectionTitles = [...sectionedEntry.querySelectorAll('h3')].map(heading => heading.textContent);
          if (sectionTitles.join('|') !== 'Allgemein|Sitzungen|Briefe' ||
              !sectionedEntry.querySelector('ul li') ||
              ![...document.querySelectorAll('main .card')].some(card =>
                card.querySelector('h2')?.textContent === 'Version 0.1.4' && card.querySelector('ul li'))) {
            throw new Error('Current release sections and legacy release notes must be displayed');
          }
        })()`);
        for (let attempt = 0; attempt < 100 && !window.isVisible(); attempt++) {
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        assert.equal(window.isVisible(), true, 'The app window appears after the first render');
        assert.equal(startupHandshakeObserved, true, 'The startup handshake was observed before the app window appeared');
        for (let attempt = 0; attempt < 100 && !splash.isDestroyed(); attempt++) {
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        assert.equal(splash.isDestroyed(), true, 'The splash screen closes after the app window appears');
        await window.webContents.executeJavaScript(`(async () => {
          const button = document.querySelector('[data-action="toggle-sidebar"]');
          const sidebar = document.querySelector('.activity');
          if (button.getAttribute('aria-pressed') !== 'false' || sidebar.getBoundingClientRect().width !== 190) throw new Error('Sidebar must default to expanded');
          const font = await document.fonts.load('24px "Material Icons"');
          if (!font.length || !document.fonts.check('24px "Material Icons"')) throw new Error('Local Material Icons font did not load');
          const canvas = document.createElement('canvas');
          const context = canvas.getContext('2d');
          context.font = '24px "Material Icons"';
          for (const nav of document.querySelectorAll('.activity [data-view]')) {
            const icon = nav.querySelector('.nav-icon');
            if (!icon.classList.contains('material-icons') || context.measureText(icon.textContent).width > 30 ||
                nav.hasAttribute('title')) throw new Error('Missing Material icon or unexpected expanded tooltip for ' + nav.dataset.view);
          }
          const iconColor = view => getComputedStyle(document.querySelector('[data-view="' + view + '"] .nav-icon')).color;
          if (new Set(['meetings', 'members', 'invoices', 'letters'].map(iconColor)).size !== 4 ||
              !['tasks', 'decisions', 'tops', 'statistics'].every(view => iconColor(view) === iconColor('meetings'))) {
            throw new Error('Module colors must distinguish groups and match their submodules');
          }
          button.focus();
          button.click();
          for (let i = 0; i < 200 && button.getAttribute('aria-pressed') !== 'true'; i++) await new Promise(resolve => setTimeout(resolve, 25));
          const animations = sidebar.getAnimations().filter(animation => animation.transitionProperty === 'width');
          if (!matchMedia('(prefers-reduced-motion: reduce)').matches && !animations.length) throw new Error('Sidebar width should animate');
          await Promise.all(animations.map(animation => animation.finished));
          if (sidebar.getBoundingClientRect().width !== 58 ||
              getComputedStyle(document.querySelector('[data-view="meetings"] .nav-label')).visibility !== 'hidden' ||
              getComputedStyle(document.querySelector('[data-view="tasks"] .nav-icon')).display === 'none' ||
              document.activeElement !== button) throw new Error('Collapsed sidebar must show icons, hide labels, and retain focus');
          for (const nav of document.querySelectorAll('.activity [data-view]')) {
            if (nav.title !== nav.getAttribute('aria-label')) throw new Error('Missing collapsed tooltip for ' + nav.dataset.view);
          }
          document.querySelector('[data-view="settings"]').click();
          for (let i = 0; i < 200 && !document.querySelector('[data-view="settings"]').classList.contains('active'); i++) await new Promise(resolve => setTimeout(resolve, 25));
          if (!document.querySelector('[data-view="settings"]').classList.contains('active')) throw new Error('Collapsed navigation must remain usable');
        })()`);
        const sidebarSettingsFile = path.join(app.getPath('userData'), 'settings.json');
        assert.equal(JSON.parse(await fs.readFile(sidebarSettingsFile, 'utf8')).sidebarCollapsed, true);
        await assert.rejects(window.webContents.executeJavaScript(`window.club.setModules({ meetings: true, members: false, invoices: false, letters: false })`), /Datenordner/);
        assert.equal(JSON.parse(await fs.readFile(sidebarSettingsFile, 'utf8')).sidebarCollapsed, true);
        const reloadFinished = new Promise(resolve => window.webContents.once('did-finish-load', resolve));
        window.webContents.reload();
        await reloadFinished;
        await window.webContents.executeJavaScript(`(async () => {
          for (let i = 0; i < 200 && document.querySelector('#app')?.dataset.modulesLoaded !== 'true'; i++) {
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          const sidebarToggle = document.querySelector('[data-action="toggle-sidebar"]');
          if (sidebarToggle.getAttribute('aria-pressed') !== 'true' || document.querySelector('.activity').getBoundingClientRect().width !== 58) throw new Error('Sidebar preference must survive reload');
          sidebarToggle.click();
          for (let i = 0; i < 200 && sidebarToggle.getAttribute('aria-pressed') !== 'false'; i++) await new Promise(resolve => setTimeout(resolve, 25));
          await Promise.all(document.querySelector('.activity').getAnimations().filter(animation => animation.transitionProperty === 'width').map(animation => animation.finished));
          if (sidebarToggle.getAttribute('aria-pressed') !== 'false' || document.querySelector('.activity').getBoundingClientRect().width !== 190 ||
              getComputedStyle(document.querySelector('[data-view="meetings"] .nav-label')).visibility !== 'visible') throw new Error('Sidebar must expand again');
          if ([...document.querySelectorAll('.activity [data-view]')].some(nav => nav.hasAttribute('title'))) throw new Error('Expanded sidebar must not show redundant tooltips');
          if (document.querySelector('main h1')?.textContent === 'Versionsverlauf') throw new Error('Same version must not reopen history');
          const manualButton = document.querySelector('[data-view="manual"]');
          if (manualButton.nextElementSibling?.dataset.view !== 'changelog') throw new Error('Manual must be above the version history');
          manualButton.click();
          for (let i = 0; i < 200 && document.querySelector('main h1')?.textContent !== 'ClubManager-Handbuch'; i++) await new Promise(resolve => setTimeout(resolve, 25));
          if (document.querySelector('main h1')?.textContent !== 'ClubManager-Handbuch' ||
              !document.querySelector('main').textContent.includes('Version ${app.getVersion()}') ||
              !document.querySelector('main').textContent.includes('Erste Schritte und Navigation') ||
              !document.querySelector('main').textContent.includes('Briefe')) throw new Error('Versioned manual must be available without a data folder');
          document.querySelector('[data-view="changelog"]').click();
          for (let i = 0; i < 200; i++) {
            if (document.querySelector('main h1')?.textContent === 'Versionsverlauf') return;
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          throw new Error('Version history must be accessible without a data folder');
        })()`);
        window.webContents.debugger.attach('1.3');
        try {
          await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
          });
          await window.webContents.executeJavaScript(`(async () => {
            const sidebar = document.querySelector('.activity');
            const button = document.querySelector('[data-action="toggle-sidebar"]');
            if (!matchMedia('(prefers-reduced-motion: reduce)').matches) throw new Error('Reduced motion emulation failed');
            for (const [collapsed, width] of [[true, 58], [false, 190]]) {
              button.click();
              for (let i = 0; i < 200 && button.getAttribute('aria-pressed') !== String(collapsed); i++) {
                await new Promise(resolve => setTimeout(resolve, 25));
              }
              if (button.getAttribute('aria-pressed') !== String(collapsed) || sidebar.getBoundingClientRect().width !== width ||
                  sidebar.getAnimations().some(animation => animation.transitionProperty === 'width')) throw new Error('Reduced motion must disable sidebar animation');
            }
          })()`);
        } finally {
          await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] });
          window.webContents.debugger.detach();
        }
        const originalVersion = app.getVersion();
        const [major, minor, patch] = originalVersion.split('.').map(Number);
        app.setVersion(`${major}.${minor}.${patch + 1}`);
        const updatedReload = new Promise(resolve => window.webContents.once('did-finish-load', resolve));
        window.webContents.reload();
        await updatedReload;
        await window.webContents.executeJavaScript(`(async () => {
          for (let i = 0; i < 200 && document.querySelector('#app')?.dataset.modulesLoaded !== 'true'; i++) {
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          if (document.querySelector('main h1')?.textContent !== 'Versionsverlauf') throw new Error('A changed version must reopen history');
        })()`);
        app.setVersion(originalVersion);
        const restoredReload = new Promise(resolve => window.webContents.once('did-finish-load', resolve));
        window.webContents.reload();
        await restoredReload;
        await window.webContents.executeJavaScript(`(async () => {
          const waitFor = async test => {
            for (let i = 0; i < 200; i++) {
              const value = await test();
              if (value) return value;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Timed out waiting for UI');
          };
          for (let i = 0; i < 200 && document.querySelector('#app')?.dataset.modulesLoaded !== 'true'; i++) {
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          document.querySelector('[data-view="settings"]').click();
          for (let i = 0; i < 200; i++) {
            if (document.querySelector('[data-action="choose-protocol-css"]')) break;
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          if (!document.querySelector('[data-protocol-css]').textContent.includes('Standardlayout')) throw new Error('Missing default CSS');
          if (document.querySelector('[data-app-version]')?.textContent !== 'Version: ${app.getVersion()}') {
            throw new Error('Settings must display the running app version without a data folder');
          }
          const tabNames = [...document.querySelectorAll('[data-settings-tab]')].map(tab => tab.textContent);
          if (tabNames.join('|') !== 'Allgemein|Sitzungen|Mitglieder|Rechnungen|Briefe') throw new Error('Every module must have a settings tab');
          for (const module of ['meetings', 'members', 'invoices', 'letters']) {
            if (document.querySelector('[data-settings-tab="' + module + '"]') === null) throw new Error('Missing module settings tab: ' + module);
            const nav = document.querySelector('[data-module-nav="' + module + '"]') ||
              document.querySelector('[data-module-view="' + module + '"]');
            if (!nav.hidden) throw new Error('Module visible without a data folder: ' + module);
          }
          document.querySelector('[data-settings-tab="members"]').click();
          await waitFor(() => document.querySelector('[data-module-toggle="members"]'));
          if (!document.querySelector('[data-module-toggle="members"]').disabled) throw new Error('Module control must be disabled without a folder');
          document.querySelector('[data-settings-tab="general"]').click();
          await waitFor(() => document.querySelector('[data-action="choose-folder"]'));
          document.querySelector('[data-action="choose-folder"]').click();
          await waitFor(async () => await window.club.getFolder() === ${JSON.stringify(data)} && !document.body.inert);
          await waitFor(() => document.querySelector('.notice')?.textContent);
          const migrationNotice = document.querySelector('.notice');
          if (!migrationNotice.classList.contains('error') || !migrationNotice.textContent.includes('PDF-CSS')) {
            throw new Error('Legacy migration conflict was not reported: ' + migrationNotice.textContent);
          }
          const setModule = async (module, enabled) => {
            await waitFor(() => !document.body.inert);
            document.querySelector('[data-settings-tab="' + module + '"]').click();
            await waitFor(() => document.querySelector('[data-module-toggle="' + module + '"]'));
            const toggle = document.querySelector('[data-module-toggle="' + module + '"]');
            toggle.checked = enabled;
            toggle.dispatchEvent(new Event('change', { bubbles: true }));
            await waitFor(() => !document.body.inert && (
              (document.querySelector('[data-module-nav="' + module + '"]') ||
                document.querySelector('[data-module-view="' + module + '"]')).hidden === !enabled));
          };
          await setModule('members', true);
          await setModule('invoices', true);
          await setModule('letters', true);
          await setModule('letters', false);
          if (!document.querySelector('[data-module-view="letters"]').hidden) throw new Error('Disabled module remains in sidebar');
          await setModule('letters', true);
          await setModule('meetings', false);
          if (!document.querySelector('[data-view="statistics"]').hidden ||
              !document.querySelector('[data-module-nav="meetings"]').hidden) throw new Error('Disabled statistics navigation remains visible');
          await setModule('meetings', true);
          if (document.querySelector('[data-view="statistics"]').hidden) throw new Error('Enabled statistics navigation is hidden');
          if (JSON.stringify(await window.club.getModules()) !== JSON.stringify({ meetings: true, members: true, invoices: true, letters: true })) {
            throw new Error('Enabled modules were not persisted');
          }
          document.querySelector('[data-settings-tab="general"]').click();
          await waitFor(() => document.querySelector('[data-action="choose-protocol-css"]'));
          await waitFor(() => document.querySelector('[data-action="reset-protocol-css"]'));
        })()`);
        const settingsFile = path.join(app.getPath('userData'), 'settings.json');
        assert.deepEqual(JSON.parse(await fs.readFile(settingsFile, 'utf8')), {
          dataFolders: [{ path: data, name: 'data', available: true, moduleSettingsKnown: true }], activeFolder: data, protocolCss: null, meetingTemplate: null, letterTemplate: null, modules: { meetings: true, members: false, invoices: false, letters: false }, sidebarCollapsed: false, lastSeenVersion: app.getVersion()
        });
        assert.equal(await window.webContents.executeJavaScript('window.club.getProtocolCss()'), customizationCss);
        assert.equal(await fs.readFile(customizationCss, 'utf8'), 'body { color: rgb(9, 8, 7); }');
        const appUiColor = await window.webContents.executeJavaScript('getComputedStyle(document.body).color');
        await window.webContents.executeJavaScript(`(async () => {
          document.querySelector('[data-action="open-customizations"]').click();
          for (let i = 0; i < 200; i++) {
            if (!document.body.inert && document.querySelector('.notice')?.textContent.includes('geöffnet')) return;
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          throw new Error('Opening the customization directory timed out');
        })()`);
        assert.equal(openedPaths.at(-1), customizationDirectory);
        openedPaths.length = 0;
        assert.equal(await window.webContents.executeJavaScript('getComputedStyle(document.body).color'), appUiColor);
        cancelCssDialog = true;
        await window.webContents.executeJavaScript(`(async () => {
          const button = document.querySelector('[data-action="choose-protocol-css"]');
          button.click();
          for (let i = 0; i < 200; i++) {
            if (!button.isConnected) return;
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          throw new Error('CSS dialog cancellation timed out');
        })()`);
        assert.equal(JSON.parse(await fs.readFile(settingsFile, 'utf8')).protocolCss, null);
        assert.equal(await window.webContents.executeJavaScript('window.club.getProtocolCss()'), customizationCss);
        cancelCssDialog = false;
        await fs.writeFile(cssFile, 'body { color: rgb(99, 99, 99); }');
        const result = await window.webContents.executeJavaScript(`(async () => {
          const waitFor = async (test) => {
            for (let i = 0; i < 200; i++) {
              const value = test();
              if (value) return value;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Timed out waiting for UI');
          };
          const click = async selector => {
            const element = await waitFor(() => !document.body.inert && document.querySelector(selector));
            element.click();
          };
          const checkTrashButton = (action, label, danger = false) => {
            const button = document.querySelector('[data-action="' + action + '"]');
            const icon = button?.querySelector('svg[aria-hidden="true"]');
            const size = button?.getBoundingClientRect();
            if (!icon || button.textContent.trim() || button.title !== label ||
                button.getAttribute('aria-label') !== label || size.width !== 36 || size.height !== 36 ||
                button.classList.contains('danger') !== danger) {
              throw new Error('Expected a compact, labeled trash button for ' + action);
            }
            return icon.outerHTML;
          };
          await click('[data-view="settings"]');
          await waitFor(() => document.querySelector('[data-folder-switcher]')?.value === ${JSON.stringify(data)});
          const checkControlAlignment = selectors => {
            const controls = selectors.map(selector => document.querySelector(selector).getBoundingClientRect());
            if (controls.some(rect => Math.abs(rect.height - controls[0].height) > 1 ||
                Math.abs(rect.bottom - controls[0].bottom) > 1)) {
              throw new Error('Single-line fields and actions must align: ' + selectors.join(', '));
            }
            return controls[0];
          };
          checkControlAlignment(['[data-folder-switcher]', '.app-header [data-action="choose-folder"]']);
          checkControlAlignment(['[data-folder-name]', '[data-action="rename-folder"]']);
          if (document.querySelector('[data-app-version]')?.textContent !== 'Version: ${app.getVersion()}') {
            throw new Error('Settings must display the running app version with a data folder');
          }
          const invoiceToggle = document.querySelector('[data-action="toggle-invoice-nav"]');
          const invoiceHeading = document.querySelector('[data-view="invoices"]');
          const invoiceSubnav = document.querySelector('#invoice-subnav');
          invoiceToggle.click();
          if (!document.querySelector('[data-view="settings"]').classList.contains('active') ||
              invoiceToggle.getAttribute('aria-expanded') !== 'false' || !invoiceSubnav.hidden) {
            throw new Error('Invoice chevron must collapse its subnavigation without leaving Settings');
          }
          invoiceHeading.click();
          await waitFor(() => !document.body.inert && invoiceHeading.classList.contains('active'));
          if (invoiceToggle.getAttribute('aria-expanded') !== 'false' || !invoiceSubnav.hidden) {
            throw new Error('Opening Invoices must leave its subnavigation collapsed');
          }
          invoiceToggle.click();
          if (invoiceToggle.getAttribute('aria-expanded') !== 'true' || invoiceSubnav.hidden) {
            throw new Error('Invoice chevron must reopen its subnavigation');
          }
          await click('[data-view="meetings"]');
          await waitFor(() => document.querySelector('.list'));
          await click('[data-view="statistics"]');
          await waitFor(() => document.querySelector('main h1')?.textContent === 'Statistiken');
          if (document.querySelector('[data-stat-open]').textContent !== '0' ||
              !document.querySelector('main').textContent.includes('keine Aufgaben mit ausreichend gültigen Datumsangaben')) {
            throw new Error('Empty statistics view is incorrect');
          }
          await click('[data-view="decisions"]');
          await waitFor(() => document.querySelector('main h1')?.textContent === 'Entscheidungen');
          if (!document.querySelector('main').textContent.includes('Keine Entscheidungen vorhanden.')) throw new Error('Empty decisions view missing');
          await click('[data-view="meetings"]');
          await waitFor(() => document.querySelector('.list'));
          if (document.querySelector('[data-action="sample"]') || document.querySelector('.list').textContent.includes('Beispielsitzung')) {
            throw new Error('Sample meeting button must not be present');
          }
          await click('[data-action="new"]');
          const addButton = await waitFor(() => document.querySelector('[data-action="add-point"]'));
          const emptyMessage = [...document.querySelectorAll('main p')].find(p => p.textContent === 'Noch keine TOPs vorhanden.');
          if (!emptyMessage || !(emptyMessage.compareDocumentPosition(addButton) & Node.DOCUMENT_POSITION_FOLLOWING)) {
            throw new Error('TOP button should follow the empty list');
          }
          await click('[data-action="add-point"]');
          await waitFor(() => document.querySelector('[data-point="0"][data-field="headline"]'));
          await click('[data-action="add-point"]');
          await waitFor(() => document.querySelector('[data-point="1"][data-field="headline"]'));
          const pointSections = [...document.querySelectorAll('main section.card')];
          const lastAddButton = document.querySelector('[data-action="add-point"]');
          if (pointSections.length !== 2 || !(pointSections[1].compareDocumentPosition(lastAddButton) & Node.DOCUMENT_POSITION_FOLLOWING)) {
            throw new Error('TOP button should follow all added points');
          }
          const emptyPointToggle = pointSections[0].querySelector('[data-action="toggle-meeting-point"]');
          if (emptyPointToggle.getAttribute('aria-expanded') !== 'true') throw new Error('New TOPs must start expanded');
          emptyPointToggle.click();
          if (!emptyPointToggle.textContent.includes('TOP 1: Ohne Überschrift')) {
            throw new Error('A collapsed untitled TOP must show a placeholder');
          }
          emptyPointToggle.click();
          const setInput = (selector, value) => {
            const element = document.querySelector(selector);
            element.value = value;
            element.dispatchEvent(new Event('input', { bubbles: true }));
          };
          setInput('[data-field="title"]', 'Beispiel: Vorstandssitzung');
          setInput('[data-field="chair"]', 'Alex & Sam');
          const dirtyEditor = document.querySelector('[data-markdown-editor="0"] .cm-editor');
          const sidebarToggle = document.querySelector('[data-action="toggle-sidebar"]');
          sidebarToggle.click();
          await waitFor(() => sidebarToggle.getAttribute('aria-pressed') === 'true');
          if (document.querySelector('[data-markdown-editor="0"] .cm-editor') !== dirtyEditor ||
              document.querySelector('[data-field="title"]').value !== 'Beispiel: Vorstandssitzung') throw new Error('Sidebar toggle must preserve unsaved editor state');
          const meetingToggle = document.querySelector('[data-action="toggle-meeting-nav"]');
          const sidebar = document.querySelector('.activity');
          await Promise.all(sidebar.getAnimations().map(animation => animation.finished));
          const rect = meetingToggle.getBoundingClientRect();
          if (rect.width < 24 || rect.right > sidebar.getBoundingClientRect().right ||
              document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest('button') !== meetingToggle) {
            throw new Error('Meeting chevron must remain clickable in the compact sidebar');
          }
          meetingToggle.click();
          sidebarToggle.click();
          await waitFor(() => sidebarToggle.getAttribute('aria-pressed') === 'false');
          await Promise.all(sidebar.getAnimations({ subtree: true }).map(animation => animation.finished));
          const meetingHeading = document.querySelector('[data-view="meetings"]');
          const assertExpanded = expanded => {
            if (meetingToggle.getAttribute('aria-expanded') !== String(expanded) ||
                document.querySelector('#meeting-subnav').hidden === expanded) {
              throw new Error('Unexpected Meeting subnavigation state: expected expanded=' + expanded);
            }
          };
          assertExpanded(false);
          meetingToggle.click();
          meetingHeading.querySelector('.nav-icon').click();
          assertExpanded(true);
          meetingToggle.querySelector('.nav-chevron').dispatchEvent(new MouseEvent('click', { bubbles: true }));
          assertExpanded(false);
          meetingHeading.querySelector('.nav-label').click();
          assertExpanded(false);
          meetingToggle.click();
          assertExpanded(true);
          if (document.querySelector('[data-markdown-editor="0"] .cm-editor') !== dirtyEditor ||
              document.querySelector('[data-field="title"]').value !== 'Beispiel: Vorstandssitzung') {
            throw new Error('Collapsing navigation must preserve unsaved editor state');
          }
          const originalConfirm = window.confirmAction;
          window.confirmAction = () => false;
          await click('[data-view="decisions"]');
          await waitFor(() => !document.body.inert);
          window.confirmAction = originalConfirm;
          if (document.querySelector('main h1')?.textContent !== 'Sitzung bearbeiten' ||
              document.querySelector('[data-field="title"]').value !== 'Beispiel: Vorstandssitzung') {
            throw new Error('Declining to discard must preserve the meeting');
          }
          setInput('[data-field="date"]', clubDates.localDate());
          const attendanceGroup = status => document.querySelector('[data-attendance-group="' + status + '"]');
          const pills = status => [...attendanceGroup(status).querySelectorAll('[data-attendance-pill]')];
          const names = status => pills(status).map(pill => pill.textContent.trim()).join('|');
          const visibleAttendanceInputs = () => [...document.querySelectorAll('[data-attendance-input]')]
            .filter(input => input.checkVisibility({ visibilityProperty: true }))
            .map(input => input.closest('[data-attendance-group]').dataset.attendanceGroup).join('|');
          const initialAttendanceInputs = visibleAttendanceInputs();
          if (initialAttendanceInputs) throw new Error('Attendance text fields are visible before editing: ' + initialAttendanceInputs);
          const editAttendance = (status, value) => {
            const group = attendanceGroup(status);
            const editButton = group.querySelector('[data-attendance-edit]');
            editButton.click();
            const input = group.querySelector('[data-attendance-input]');
            if (document.activeElement !== input || visibleAttendanceInputs() !== status || editButton.checkVisibility() ||
                group.querySelector('[data-attendance-names]').checkVisibility({ visibilityProperty: true })) {
              throw new Error('Editing attendance must focus the selected text field and hide its edit button and pills');
            }
            if (value !== undefined) input.value = value;
            return input;
          };
          const attendanceKey = (input, key) =>
            input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
          const attendanceGroups = [...document.querySelectorAll('[data-attendance-group]')];
          const attendanceOptions = attendanceGroups.map(group => group.querySelector('legend').textContent);
          const attendanceBounds = attendanceGroups.map(group => group.getBoundingClientRect());
          if (attendanceBounds.some((bounds, index) => index > 0 &&
              (bounds.left !== attendanceBounds[0].left || bounds.top < attendanceBounds[index - 1].bottom))) {
            throw new Error('Attendance categories must be stacked vertically');
          }
          if (!document.querySelector('#attendance-help')?.textContent.includes('Semikolon (;)')) {
            throw new Error('Attendance must explain how to separate names');
          }
          editAttendance('attending', ' Alex Beispiel ;; Alex Beispiel; "Gäste; Vorstand" ');
          document.querySelector('[data-field="title"]').focus();
          if (visibleAttendanceInputs() || names('attending') !== 'Alex Beispiel|Alex Beispiel|Gäste; Vorstand') {
            throw new Error('Leaving the input must show trimmed, individual pills without empty names');
          }
          const reopenedAttendance = editAttendance('attending');
          if (reopenedAttendance.value !== 'Alex Beispiel; Alex Beispiel; "Gäste; Vorstand"') {
            throw new Error('Opening the field again must preserve the quoted name');
          }
          reopenedAttendance.value = 'Nicht übernehmen';
          attendanceKey(reopenedAttendance, 'Escape');
          if (visibleAttendanceInputs() || names('attending') !== 'Alex Beispiel|Alex Beispiel|Gäste; Vorstand') {
            throw new Error('Escape must hide the text field and discard just the text edit');
          }
          attendanceKey(editAttendance('excused', 'Sam Beispiel'), 'Enter');
          if (visibleAttendanceInputs() || names('excused') !== 'Sam Beispiel') {
            throw new Error('Enter must hide the text field and commit the edited category');
          }
          const transfer = new DataTransfer();
          const dragAttendance = (element, type) =>
            element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
          const pill = pills('attending')[1];
          if (getComputedStyle(pill).borderRadius !== '999px') throw new Error('Attendance names must display as pills');
          dragAttendance(pill, 'dragstart');
          if (dragAttendance(attendanceGroup('excused'), 'dragover')) throw new Error('An attendance category must accept a pill dragged from another category');
          dragAttendance(attendanceGroup('excused'), 'drop');
          if (names('attending') !== 'Alex Beispiel|Gäste; Vorstand' || names('excused') !== 'Sam Beispiel|Alex Beispiel') {
            throw new Error('Dragging a duplicate must move only that pill to the end of the destination');
          }
          pills('attending')[1].click();
          const moveToUnexcused = document.querySelector('[popover]:popover-open [data-attendance-move="unexcused"]');
          if (!moveToUnexcused || !moveToUnexcused.closest('[popover]').contains(document.activeElement)) {
            throw new Error('Activating a pill must open its status menu and move focus into it');
          }
          moveToUnexcused.click();
          if (names('unexcused') !== 'Gäste; Vorstand' || names('attending') !== 'Alex Beispiel' ||
              document.activeElement !== pills('unexcused')[0]) {
            throw new Error('The status menu must move the pill to the empty category and keep it focused');
          }
          for (const [status, color] of [
            ['attending', 'rgb(217, 243, 227)'],
            ['excused', 'rgb(255, 240, 207)'],
            ['unexcused', 'rgb(253, 225, 225)']
          ]) {
            const group = attendanceGroup(status);
            const statusPills = pills(status);
            const groupStyle = getComputedStyle(group);
            const contentRight = group.getBoundingClientRect().right - parseFloat(groupStyle.paddingRight) - parseFloat(groupStyle.borderRightWidth);
            const editButton = group.querySelector('[data-attendance-edit]').getBoundingClientRect();
            const firstPill = statusPills[0].getBoundingClientRect();
            if (editButton.height === 0 || Math.abs(firstPill.top - editButton.top) > 1 ||
                firstPill.right > editButton.left || Math.abs(editButton.right - contentRight) > 1) {
              throw new Error('Attendance pills must start at the top left beside the edit button: ' + status);
            }
            if (statusPills.some(pill => getComputedStyle(pill).backgroundColor !== color)) {
              throw new Error('Attendance pills must take the color of their current status: ' + status);
            }
          }
          setInput('[data-point="0"][data-field="headline"]', 'Kommende Veranstaltung');
          setInput('[data-point="0"][data-field="responsible"]', 'TOP Leitung & Team');
          setInput('[data-point="1"][data-field="headline"]', 'Budget');
          setInput('[data-point="1"][data-field="type"]', 'decision');
          const voteSelect = document.querySelector('[data-point="1"][data-vote-result]');
          const decisionCard = voteSelect.closest('section');
          if (decisionCard.querySelector('[data-action="add-task"]') || decisionCard.textContent.includes('Aufgaben')) {
            throw new Error('A decision TOP without tasks must not show the task section');
          }
          const voteOptions = [...voteSelect.options].map(option => option.textContent);
          if (voteOptions.join('|') !== 'Kein Ergebnis ausgewählt|Einstimmig angenommen|Einstimmig abgelehnt|Angenommen mit|Abgelehnt mit') {
            throw new Error('Unexpected vote options: ' + voteOptions);
          }
          setInput('[data-point="1"][data-vote-result]', 'unanimous_accepted');
          if (!document.querySelector('[data-point="1"][data-vote-count="yes"]').closest('.vote-counts').hidden) throw new Error('Unanimous vote should hide counts');
          setInput('[data-point="1"][data-vote-result]', 'accepted');
          if (document.querySelector('[data-point="1"][data-vote-count="yes"]').closest('.vote-counts').hidden) throw new Error('Mixed vote should show counts');
          setInput('[data-point="1"][data-vote-count="yes"]', '5');
          setInput('[data-point="1"][data-vote-count="no"]', '1');
          setInput('[data-point="1"][data-vote-count="abstain"]', '0');
          setInput('[data-point="1"][data-vote-result]', 'unanimous_rejected');
          setInput('[data-point="1"][data-vote-result]', 'rejected');
          if (document.querySelector('[data-point="1"][data-vote-count="yes"]').value !== '5') throw new Error('Vote counts must survive result changes');
          setInput('[data-point="1"][data-vote-result]', 'accepted');
          const initialEditor = document.querySelector('[data-markdown-editor="0"] .cm-content');
          initialEditor.focus();
          document.execCommand('insertText', false, 'Den **Veranstaltungsplan** und den Veranstaltungsort besprechen.');
          const addTaskSelector = '[data-action="add-task"][data-index="0"]';
          const emptyAddTask = document.querySelector(addTaskSelector);
          if (emptyAddTask.previousElementSibling?.textContent !== 'Aufgaben') {
            throw new Error('An empty TOP must show add-task just below the task heading');
          }
          const addTask = async (index, bottomGap) => {
            const before = document.querySelector('.content');
            before.scrollTop += document.querySelector(addTaskSelector).getBoundingClientRect().bottom -
              before.getBoundingClientRect().bottom + bottomGap;
            const previousScroll = before.scrollTop;
            await click(addTaskSelector);
            const description = await waitFor(() => document.querySelector('[data-point="0"][data-task="' + index + '"][data-field="description"]'));
            const button = document.querySelector(addTaskSelector);
            const row = description.closest('.meeting-task-row');
            const content = button.closest('.content');
            const visibleTop = document.querySelector('.meeting-toolbar').getBoundingClientRect().bottom;
            const visibleBottom = content.getBoundingClientRect().bottom;
            if (button.previousElementSibling !== row || document.activeElement !== button ||
                button.getBoundingClientRect().bottom > visibleBottom + 1 ||
                button.getBoundingClientRect().top < visibleTop - 1) {
              throw new Error('Add-task must follow the new row and remain visible and focused');
            }
            return { rowTop: row.getBoundingClientRect().top, visibleTop, scrolled: content.scrollTop - previousScroll };
          };
          const firstTask = await addTask(0, 240);
          if (Math.abs(firstTask.scrolled) > 1 || firstTask.rowTop < firstTask.visibleTop - 1) {
            throw new Error('Adding a task that already fits must not move the viewport');
          }
          const descriptionSelector = '[data-point="0"][data-task="0"][data-field="description"]';
          const descriptionField = document.querySelector(descriptionSelector);
          const taskRow = descriptionField.closest('.meeting-task-row');
          const emptyHeight = descriptionField.clientHeight;
          const taskRect = selector => taskRow.querySelector(selector).getBoundingClientRect();
          const middle = rect => (rect.top + rect.bottom) / 2;
          const doneRect = taskRect('[data-field="done"]');
          const descriptionRect = descriptionField.getBoundingClientRect();
          const responsibleRect = taskRect('[data-field="responsible"]');
          const dueRect = taskRect('[data-field="dueDate"]');
          const removeRect = taskRect('[data-action="remove-task"]');
          const rowMiddle = (Math.min(descriptionRect.top, responsibleRect.top) + Math.max(descriptionRect.bottom, dueRect.bottom)) / 2;
          if (descriptionField.tagName !== 'TEXTAREA' || descriptionField.rows !== 2 ||
              doneRect.width !== doneRect.height || doneRect.right > descriptionRect.left ||
              descriptionRect.right > responsibleRect.left || Math.abs(responsibleRect.left - dueRect.left) > 1 ||
              responsibleRect.bottom > dueRect.top + 1 || dueRect.right > removeRect.left ||
              Math.abs(middle(doneRect) - rowMiddle) > 1 || Math.abs(middle(removeRect) - rowMiddle) > 1) {
            throw new Error('Task rows must show check, description, responsible above due date, and a centered remove action');
          }
          setInput('[data-point="0"][data-task="0"][data-field="dueDate"]', '2000-01-01');
          if (!taskRow.classList.contains('is-overdue') || taskRow.querySelector('.meeting-task-due').hasAttribute('data-empty')) {
            throw new Error('An open task with a past due date must be marked overdue');
          }
          const doneCheckbox = taskRow.querySelector('[data-field="done"]');
          doneCheckbox.click();
          if (!taskRow.classList.contains('is-done') || taskRow.classList.contains('is-overdue') ||
              taskRow.querySelector('.meeting-task-due').getBoundingClientRect().height !== 0 ||
              !taskRow.querySelector('.task-completed-date').textContent.startsWith('Erledigt am:') ||
              getComputedStyle(descriptionField).textDecorationLine !== 'line-through') {
            throw new Error('A completed task must strike its description and show the completion date instead of the due date');
          }
          doneCheckbox.click();
          setInput('[data-point="0"][data-task="0"][data-field="dueDate"]', '');
          if (taskRow.className !== 'meeting-task-row' || !taskRow.querySelector('.meeting-task-due').hasAttribute('data-empty')) {
            throw new Error('Reopening a task without due date must restore the open task layout');
          }
          checkControlAlignment(['[data-action="move-up"][data-index="0"]', '[data-action="remove-point"][data-index="0"]']);
          checkControlAlignment(['[data-point="0"][data-field="headline"]', '[data-point="0"][data-field="type"]']);
          setInput(descriptionSelector, Array(7).fill('Lange Aufgabe').join('\\n'));
          if (descriptionField.clientHeight <= emptyHeight || descriptionField.scrollHeight > descriptionField.clientHeight + 1) {
            throw new Error('A long task description must grow without internal scrolling');
          }
          setInput(descriptionSelector, ${JSON.stringify(taskDescription)});
          if (Math.abs(descriptionField.clientHeight - emptyHeight) > 1) {
            throw new Error('A short task description must return to its two-line height');
          }
          setInput('[data-point="0"][data-task="0"][data-field="responsible"]', 'Alex Beispiel');
          const trashIcon = checkTrashButton('remove-task', 'Aufgabe entfernen');
          if (checkTrashButton('remove-point', 'TOP löschen') !== trashIcon) {
            throw new Error('Meeting remove actions must share one trash icon');
          }
          for (let index = 1; index <= 8; index++) {
            const task = await addTask(index, 1);
            if (task.scrolled <= 1 || task.rowTop < task.visibleTop - 1) {
              throw new Error('Adding a task at the bottom must reveal the new row below the toolbar');
            }
          }
          const tallTaskStyle = document.createElement('style');
          tallTaskStyle.nonce = 'clubmanager-editor';
          tallTaskStyle.textContent = '.meeting-task-row:has([data-point="0"][data-task="9"]) { min-height: 100vh; }';
          document.head.append(tallTaskStyle);
          const tallTask = await addTask(9, 1);
          if (tallTask.rowTop >= tallTask.visibleTop - 1) {
            throw new Error('A task taller than the viewport must give visibility priority to the add-task button');
          }
          tallTaskStyle.remove();
          for (let index = 9; index >= 1; index--) {
            await click('[data-action="remove-task"][data-index="0"][data-task="' + index + '"]');
            await waitFor(() => !document.querySelector('[data-action="remove-task"][data-index="0"][data-task="' + index + '"]'));
          }
          setInput('[data-point="0"][data-field="type"]', 'decision');
          if (document.querySelector('[data-point="0"][data-field="type"]').value !== 'discussion' ||
              !document.querySelector('.notice.error')?.textContent.includes('Entfernen Sie zuerst die Aufgaben')) {
            throw new Error('Changing a TOP with tasks to a decision should be blocked');
          }
          const absentBeforeExport = !document.querySelector('[data-action="open-protocol"]');
          const language = document.documentElement.lang;
          const navigation = [...document.querySelectorAll('[data-view]')].map(button => button.getAttribute('aria-label'));
          const visibleNavigation = [...document.querySelectorAll('[data-view]')].map(button => {
            const label = button.querySelector('.nav-label');
            const icon = button.querySelector('.nav-icon');
            const labelRect = label.getBoundingClientRect();
            const iconRect = icon.getBoundingClientRect();
            const buttonRect = button.getBoundingClientRect();
            return { text: label.textContent, visible: getComputedStyle(label).visibility === 'visible' &&
              labelRect.width > 0 && labelRect.left >= iconRect.right && labelRect.right <= buttonRect.right };
          });
          const typeOptions = [...document.querySelector('[data-point="0"][data-field="type"]').options].map(option => option.textContent);
          const editor = document.querySelector('[data-markdown-editor="0"] .cm-content');
          await waitFor(() => editor.querySelector('.markdown-strong'));
          const markdownToolbar = document.querySelector('[data-markdown-editor="0"] .markdown-toolbar');
          const formats = [
            ['Fett', '**Wort**', '.markdown-strong'],
            ['Kursiv', '*Wort*', '.markdown-emphasis'],
            ['Unterstrichen', '<u>Wort</u>', '.markdown-underline'],
            ['Durchgestrichen', '~~Wort~~', '.markdown-strike']
          ];
          for (const [label, raw, preview] of formats) {
            editor.focus();
            document.execCommand('selectAll');
            document.execCommand('insertText', false, 'Wort');
            document.execCommand('selectAll');
            await new Promise(resolve => setTimeout(resolve, 50));
            markdownToolbar.querySelector('[aria-label="' + label + '"]').click();
            if (editor.textContent !== raw) throw new Error(label + ': expected ' + raw + ', got ' + editor.textContent);
            document.querySelector('[data-field="title"]').focus();
            await waitFor(() => editor.querySelector(preview) && editor.textContent === 'Wort');
            editor.focus();
            markdownToolbar.querySelector('[aria-label="' + label + '"]').click();
            await waitFor(() => editor.textContent === 'Wort');
            document.execCommand('selectAll');
            document.execCommand('delete');
            await new Promise(resolve => setTimeout(resolve, 50));
            markdownToolbar.querySelector('[aria-label="' + label + '"]').focus();
            markdownToolbar.querySelector('[aria-label="' + label + '"]').click();
            document.execCommand('insertText', false, 'Wort');
            await waitFor(() => editor.textContent === raw);
          }
          editor.focus();
          document.execCommand('selectAll');
          document.execCommand('insertText', false, 'Wort');
          document.execCommand('selectAll');
          await new Promise(resolve => setTimeout(resolve, 50));
          markdownToolbar.querySelector('[aria-label="Fett"]').click();
          markdownToolbar.querySelector('[aria-label="Kursiv"]').click();
          await waitFor(() => editor.textContent === '***Wort***');
          markdownToolbar.querySelector('[aria-label="Kursiv"]').click();
          await waitFor(() => editor.textContent === '**Wort**');
          editor.focus();
          document.execCommand('selectAll');
          document.execCommand('insertText', false, 'Den **Veranstaltungsplan** und den Veranstaltungsort besprechen.');
          document.querySelector('[data-field="title"]').focus();
          await waitFor(() => editor.querySelector('.markdown-strong'));
          const previewText = editor.textContent;
          const bold = editor.querySelector('.markdown-strong');
          editor.focus();
          const selection = window.getSelection();
          selection.setPosition(bold.firstChild, 2);
          document.dispatchEvent(new Event('selectionchange'));
          await waitFor(() => editor.textContent.includes('**Veranstaltungsplan**'));
          const rawVisible = editor.textContent.includes('**Veranstaltungsplan**');
          document.querySelector('[data-field="title"]').focus();
          await waitFor(() => !editor.textContent.includes('**Veranstaltungsplan**'));
          editor.focus();
          document.execCommand('selectAll');
          document.execCommand('insertText', false, '   # Planung\\n**Fett** und *kursiv* [Web](https://example.com)\\n<u>Unterstrichen</u> und ~~Durchgestrichen~~\\n[x](https://a "mehr\\nZeilen")\\n\\n- Apfel\\n  - Birne\\n\\n1. Eins\\n2. Zwei\\n\\n- [ ] Offen\\n- [x] Fertig');
          await waitFor(() => document.querySelector('.status').textContent === 'Ungespeicherte Änderungen');
          document.querySelector('[data-field="title"]').focus();
          await waitFor(() => editor.querySelector('.markdown-strong') && editor.querySelector('.markdown-emphasis') && editor.querySelector('.markdown-heading-1'));
          const editedPreview = editor.textContent;
          if (!editor.querySelector('.markdown-underline') || !editor.querySelector('.markdown-strike')) {
            throw new Error('Underline and strikethrough must be visible in the preview');
          }
          const renderedLink = !!editor.querySelector('.markdown-link') && !editedPreview.includes('https://example.com');
          await waitFor(() => editor.querySelectorAll('.markdown-task').length === 2);
          const bullets = editor.querySelectorAll('.markdown-bullet').length;
          const numbers = [...editor.querySelectorAll('.markdown-list-number')].map(element => element.textContent);
          const tasksBefore = [...editor.querySelectorAll('.markdown-task')].map(element => element.checked);
          editor.querySelector('.markdown-task').click();
          await waitFor(() => editor.querySelector('.markdown-task')?.checked);
          const content = document.querySelector('.content');
          const dueInput = document.querySelector('[data-point="0"][data-task="0"][data-field="dueDate"]');
          dueInput.value = '2000-01-01';
          dueInput.dispatchEvent(new Event('input', { bubbles: true }));
          const toolbar = document.querySelector('.meeting-toolbar');
          const topBefore = toolbar.getBoundingClientRect().top;
          content.scrollTop = content.scrollHeight;
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const toolbarTop = toolbar.getBoundingClientRect().top;
          const containerTop = content.getBoundingClientRect().top;
          const scrolled = content.scrollTop;
          const firstSaveRect = document.querySelector('[data-action="save"]').getBoundingClientRect();
          const stickyVisible = firstSaveRect.top >= containerTop && firstSaveRect.bottom <= content.getBoundingClientRect().bottom;
          editor.focus({ preventScroll: true });
          editor.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }));
          await waitFor(() => document.querySelector('[role="status"]')?.textContent.includes('Sitzung gespeichert'));
          if (checkTrashButton('delete-meeting', 'Sitzung löschen', true) !== trashIcon) {
            throw new Error('Saved meeting deletion must show the shared trash icon in its danger style');
          }
          if (document.querySelector(descriptionSelector).value !== ${JSON.stringify(taskDescription)} ||
              !(await window.club.listMeetings()).some(({ meeting }) => meeting.points[0].tasks[0]?.description === ${JSON.stringify(taskDescription)})) {
            throw new Error('Saving must preserve task description line breaks');
          }
          if (document.querySelector('[data-field="chair"]').value !== 'Alex & Sam') throw new Error('Meeting chair must persist after saving');
          const savedScroll = document.querySelector('.content').scrollTop;
          const savedMeetingRow = () => document.querySelector('[data-list-results] [data-action="select"]');
          if (savedMeetingRow().querySelector('.meeting-lock-icon')) throw new Error('Legacy meetings without a read-only flag must not show a lock');
          const readOnlyToggle = document.querySelector('[data-meeting-read-only]');
          readOnlyToggle.checked = true;
          readOnlyToggle.dispatchEvent(new Event('change', { bubbles: true }));
          if (savedMeetingRow().querySelector('.meeting-lock-icon')) throw new Error('Unsaved read-only changes must not affect the meeting list');
          await click('[data-action="save"]');
          const lockIcon = await waitFor(() => savedMeetingRow()?.querySelector('.meeting-lock-icon'));
          if (lockIcon.title !== 'Protokoll schreibgeschützt' ||
              !savedMeetingRow().getAttribute('aria-label')?.endsWith(', Protokoll schreibgeschützt')) {
            throw new Error('Saved read-only meetings need a labeled lock icon');
          }
          const pointToggle = index => document.querySelector('[data-action="toggle-meeting-point"][data-index="' + index + '"]');
          const pointCard = index => pointToggle(index).closest('[data-meeting-point]');
          const pointBody = index => document.getElementById(pointToggle(index).getAttribute('aria-controls'));
          if (pointToggle(0).disabled || pointCard(0).querySelector('[data-meeting-point-grip]').draggable ||
              !pointCard(0).querySelector('[data-action="move-down"]').disabled) {
            throw new Error('Read-only TOPs may collapse but must not be sortable');
          }
          pointToggle(0).click();
          if (!pointBody(0).hidden || pointToggle(0).getAttribute('aria-expanded') !== 'false' ||
              !pointToggle(0).textContent.includes('TOP 1: Kommende Veranstaltung')) {
            throw new Error('A collapsed TOP must retain its number and headline');
          }
          const contentsToggle = () => document.querySelector('[data-action="toggle-meeting-contents"]');
          const contents = () => document.getElementById(contentsToggle().getAttribute('aria-controls'));
          const contentsEntry = index => contents().querySelector('[data-index="' + index + '"]');
          if (!contents().hidden || contentsToggle().getAttribute('aria-expanded') !== 'false') {
            throw new Error('Meeting contents must start collapsed');
          }
          contentsToggle().click();
          if (contents().hidden || !contentsEntry(0).textContent.includes('TOP 1: Kommende Veranstaltung')) {
            throw new Error('The chevron must reveal numbered TOPs beneath the meeting');
          }
          pointToggle(1).click();
          const readOnlyEditor = pointCard(0);
          contentsEntry(0).click();
          const heading = pointToggle(0).getBoundingClientRect();
          if (pointBody(0).hidden || !pointBody(1).hidden || pointCard(0) !== readOnlyEditor ||
              document.activeElement !== pointToggle(0) ||
              heading.top < document.querySelector('.meeting-toolbar').getBoundingClientRect().bottom ||
              heading.bottom > document.querySelector('.content').getBoundingClientRect().bottom) {
            throw new Error('Jumping in a read-only meeting must expand, reveal and focus only the selected TOP');
          }
          pointToggle(0).click();
          pointToggle(1).click();
          const lockConfirm = window.confirmAction;
          window.confirmAction = () => true;
          const unlockToggle = document.querySelector('[data-meeting-read-only]');
          unlockToggle.checked = false;
          unlockToggle.dispatchEvent(new Event('change', { bubbles: true }));
          await waitFor(() => document.querySelector('.status')?.textContent.includes('Ungespeicherte Änderungen'));
          window.confirmAction = lockConfirm;
          if (!savedMeetingRow().querySelector('.meeting-lock-icon')) throw new Error('Unsaved unlock changes must not affect the meeting list');
          await click('[data-action="save"]');
          await waitFor(() => !savedMeetingRow()?.querySelector('.meeting-lock-icon'));
          if (!pointBody(0).hidden) throw new Error('Saving must preserve the collapsed TOP');
          const dataTransfer = new DataTransfer();
          const drag = (target, type, clientY) => target.dispatchEvent(new DragEvent(type, {
            bubbles: true, cancelable: true, dataTransfer, clientY
          }));
          const grip = pointCard(0).querySelector('[data-meeting-point-grip]');
          const destination = pointCard(1);
          const y = destination.getBoundingClientRect().bottom - 1;
          drag(grip, 'dragstart');
          drag(destination, 'dragover', y);
          if (destination.dataset.pointDrop !== 'after' || !pointBody(0).hidden ||
              !document.querySelector('.status').textContent.includes('Gespeichert')) {
            throw new Error('Dragging must mark the insertion without changing the draft');
          }
          drag(grip, 'dragend');
          if (destination.hasAttribute('data-point-drop')) throw new Error('Canceling drag must clear the insertion marker');
          drag(grip, 'dragstart');
          drag(destination, 'dragover', y);
          drag(destination, 'drop', y);
          if (pointBody(0).hidden || !pointBody(1).hidden ||
              !pointToggle(1).textContent.includes('TOP 2: Kommende Veranstaltung') ||
              !document.querySelector('.status').textContent.includes('Ungespeicherte')) {
            throw new Error('Dropping must reorder and renumber the TOPs without resetting their collapsed state');
          }
          if (contents().hidden || !contentsEntry(1).textContent.includes('TOP 2: Kommende Veranstaltung')) {
            throw new Error('The contents must immediately follow unsaved agenda order');
          }
          const headline = document.querySelector('[data-point="0"][data-field="headline"]');
          const originalHeadline = headline.value;
          setInput('[data-point="0"][data-field="headline"]', '   ');
          if (contentsEntry(0).textContent.trim() !== 'TOP 1: Ohne Überschrift') {
            throw new Error('The contents must immediately reflect unsaved headlines');
          }
          setInput('[data-point="0"][data-field="headline"]', originalHeadline);
          const agendaSize = contents().children.length;
          await click('[data-action="add-point"]');
          if (contents().children.length !== agendaSize + 1 || !contentsEntry(agendaSize).textContent.includes('Ohne Überschrift')) {
            throw new Error('A new unsaved TOP must immediately appear in the contents');
          }
          const removeConfirm = window.confirmAction;
          window.confirmAction = () => true;
          await click('[data-action="remove-point"][data-index="' + agendaSize + '"]');
          await waitFor(() => !document.body.inert && contents().children.length === agendaSize);
          window.confirmAction = removeConfirm;
          if (contents().children.length !== agendaSize) throw new Error('A removed unsaved TOP must disappear from the contents');
          await click('[data-action="move-up"][data-index="1"]');
          await waitFor(() => pointBody(0).hidden);
          await click('[data-action="move-down"][data-index="0"]');
          await waitFor(() => pointBody(1).hidden);
          pointToggle(1).click();
          if (pointBody(1).hidden || pointToggle(1).getAttribute('aria-expanded') !== 'true') {
            throw new Error('A collapsed TOP must expand again after being reordered');
          }
          const persistedChecks = [...document.querySelectorAll('[data-markdown-editor="1"] .markdown-task')].map(element => element.checked);
          const title = document.querySelector('[data-field="title"]');
          title.focus();
          title.value = 'Beispiel: Vorstandssitzung aktualisiert';
          title.dispatchEvent(new Event('input', { bubbles: true }));
          const meetingSearch = document.querySelector('[data-list-search="meetings"]');
          const searchMeetings = value => {
            meetingSearch.value = value;
            meetingSearch.dispatchEvent(new Event('input', { bubbles: true }));
          };
          searchMeetings('VORSTANDS');
          if (document.querySelectorAll('[data-list-results] [data-action="select"]').length !== 1) throw new Error('Meeting title search failed');
          searchMeetings('nicht vorhanden');
          if (!document.querySelector('[data-list-results]').textContent.includes('Keine Sitzungen entsprechen der Suche.')) throw new Error('Meeting no-results message missing');
          if (document.querySelector('[data-field="title"]') !== title || title.value !== 'Beispiel: Vorstandssitzung aktualisiert' ||
              !document.querySelector('.status').textContent.includes('Ungespeicherte')) throw new Error('Meeting search changed the dirty editor');
          const meetingDate = document.querySelector('[data-field="date"]').value;
          searchMeetings(meetingDate);
          if (!document.querySelector('[data-list-results] [data-action="select"]')) throw new Error('Meeting ISO date search failed');
          searchMeetings('');
          if (!document.querySelector('[data-list-results] .selected')) throw new Error('Meeting selection lost after clearing search');
          title.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true }));
          await waitFor(() => document.querySelector('[role="status"]')?.textContent.includes('Sitzung gespeichert'));
          await click('[data-action="export"]');
          const notice = await waitFor(() => {
            const text = document.querySelector('[role="status"]')?.textContent;
            return text?.includes('PDF gespeichert') && text;
          });
          await waitFor(() => document.querySelector('[data-action="open-protocol"]'));
          const previewButton = document.querySelector('[data-action="toggle-preview"]');
          if (!previewButton?.querySelector('svg') || previewButton.getAttribute('aria-label') !== 'PDF-Vorschau öffnen') {
            throw new Error('PDF preview control should be a compact, accessible icon button');
          }
          const buttonRect = previewButton.getBoundingClientRect();
          const stageRect = document.querySelector('.meeting-stage').getBoundingClientRect();
          if (Math.abs(buttonRect.right - stageRect.right) > 16 || Math.abs(buttonRect.top - stageRect.top) > 16 ||
              previewButton.closest('.meeting-actions')) {
            throw new Error('PDF preview icon must sit in the meeting view’s upper-right corner, outside the action row');
          }
          await click('[data-action="toggle-preview"]');
          await waitFor(() => document.querySelector('.preview-pane iframe'));
          if (document.querySelector('[data-action="toggle-preview"]').getAttribute('aria-pressed') !== 'true') {
            throw new Error('PDF preview icon button should expose its open state');
          }
          const splitter = document.querySelector('[data-preview-splitter]');
          if (!splitter || !document.querySelector('.preview-pane iframe').src.startsWith('blob:')) {
            throw new Error('Saved meeting PDF preview did not open');
          }
          const previewWidth = Number(splitter.getAttribute('aria-valuenow'));
          splitter.focus();
          splitter.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
          if (Number(splitter.getAttribute('aria-valuenow')) <= previewWidth) {
            throw new Error('PDF preview splitter did not resize with the keyboard');
          }
          const narrowRow = document.querySelector('.meeting-task-row');
          const narrowRowRect = narrowRow.getBoundingClientRect();
          const narrowRect = selector => narrowRow.querySelector(selector).getBoundingClientRect();
          const narrowFields = ['[data-field="done"]', '[data-field="description"]', '[data-field="responsible"]',
            '[data-field="dueDate"]', '[data-action="remove-task"]'].map(narrowRect);
          if (narrowFields.some(rect => rect.right > narrowRowRect.right + 1) ||
              narrowFields[2].top < narrowFields[1].bottom - 1 || narrowFields[3].top < narrowFields[2].bottom - 1 ||
              narrowFields[4].left < narrowFields[1].right) {
            throw new Error('With a narrow PDF preview layout, task metadata must move below the description without horizontal overflow');
          }
          await click('[data-action="close-preview"]');
          if (document.querySelector('.preview-pane')) throw new Error('PDF preview did not close');
          const afterExportContent = document.querySelector('.content');
          afterExportContent.scrollTop = afterExportContent.scrollHeight;
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const toolbarRect = document.querySelector('.meeting-toolbar').getBoundingClientRect();
          const actionRects = [...document.querySelectorAll('.meeting-actions button')].map(element => {
            const rect = element.getBoundingClientRect();
            return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
          });
          const noOverlap = actionRects.every((rect, index) => actionRects.slice(index + 1).every(other =>
            rect.right <= other.left || other.right <= rect.left || rect.bottom <= other.top || other.bottom <= rect.top));
          const afterExportVisible = actionRects.every(rect => rect.left >= toolbarRect.left && rect.right <= toolbarRect.right &&
            rect.top >= afterExportContent.getBoundingClientRect().top && rect.bottom <= afterExportContent.getBoundingClientRect().bottom);
          await click('[data-action="open-protocol"]');
          await waitFor(() => !document.body.inert);
          const toggle = document.querySelector('[data-action="toggle-meeting-nav"]');
          toggle.click();
          if (toggle.getAttribute('aria-expanded') !== 'false' || !document.querySelector('#meeting-subnav').hidden ||
              document.querySelector('main h1')?.textContent !== 'Sitzung bearbeiten') throw new Error('Meeting navigation did not collapse independently');
          toggle.click();
          if (toggle.getAttribute('aria-expanded') !== 'true' || document.querySelector('#meeting-subnav').hidden) throw new Error('Meeting navigation did not expand');
          await click('[data-view="tasks"]');
          await waitFor(() => document.querySelector('main h1')?.textContent === 'Offene Aufgaben');
          const taskCell = await waitFor(() => document.querySelector('.task-description'));
          if (taskCell.innerText !== ${JSON.stringify(taskDescription)} || getComputedStyle(taskCell).whiteSpace !== 'pre-line') {
            throw new Error('Open Tasks must display the saved description with its line breaks');
          }
          return { notice, tasks: document.querySelector('main').textContent, overdue: document.querySelectorAll('.overdue').length, language, navigation, visibleNavigation, attendanceOptions, typeOptions, absentBeforeExport, previewText, rawVisible, editedPreview, renderedLink, bullets, numbers, tasksBefore, persistedChecks, topBefore, toolbarTop, containerTop, scrolled, stickyVisible, savedScroll, afterExportVisible, noOverlap };
        })()`);
        assert.equal(result.language, 'de');
        assert.ok(result.scrolled > 100, 'Meeting must scroll for the sticky toolbar test');
        assert.ok(Math.abs(result.toolbarTop - result.containerTop) <= 1, 'Toolbar must stick to the top');
        assert.ok(result.stickyVisible);
        assert.ok(Math.abs(result.savedScroll - result.scrolled) <= 1, 'Saving must preserve scroll position');
        assert.ok(result.afterExportVisible);
        assert.ok(result.noOverlap);
        assert.ok(!result.previewText.includes('**'));
        assert.ok(result.rawVisible);
        assert.ok(!result.editedPreview.includes('**'));
        assert.match(result.editedPreview, /Fett/);
        assert.ok(result.renderedLink);
        assert.equal(result.bullets, 2);
        assert.deepEqual(result.numbers, ['1.', '2.']);
        assert.deepEqual(result.tasksBefore, [false, true]);
        assert.deepEqual(result.persistedChecks, [true, true]);
        assert.ok(result.absentBeforeExport);
        assert.deepEqual(result.navigation, ['Sitzungen', 'Offene Aufgaben', 'Entscheidungen', 'Alle TOPs', 'Statistiken', 'Mitglieder', 'Rechnungen', 'Kalender', 'Statistiken', 'Briefe', 'Handbuch', 'Versionsverlauf', 'Einstellungen']);
        assert.deepEqual(result.visibleNavigation.map(item => item.text), result.navigation);
        assert.ok(result.visibleNavigation.every(item => item.visible), 'Navigation labels must be visible next to their icons: ' +
          result.visibleNavigation.filter(item => !item.visible).map(item => item.text).join(', '));
        assert.deepEqual(result.attendanceOptions, ['Anwesend', 'Entschuldigt abwesend', 'Unentschuldigt abwesend']);
        assert.deepEqual(result.typeOptions, ['Diskussion', 'Entscheidung', 'Information']);
        assert.match(result.tasks, /Veranstaltungsort kontaktieren/);
        assert.match(result.tasks, /01\.01\.2000/);
        assert.match(result.tasks, /Überfällig/);
        assert.equal(result.overdue, 1);
        const meetingsDir = path.join(data, 'meetings');
        const files = await fs.readdir(meetingsDir);
        const jsonFile = files.find(file => file.endsWith('.json'));
        assert.ok(jsonFile);
        const saved = JSON.parse(await fs.readFile(path.join(meetingsDir, jsonFile), 'utf8'));
        assert.deepEqual(saved.meeting.attendance, [
          { name: 'Alex Beispiel', status: 'attending' },
          { name: 'Sam Beispiel', status: 'excused' },
          { name: 'Alex Beispiel', status: 'excused' },
          { name: 'Gäste; Vorstand', status: 'unexcused' }
        ]);
        assert.equal(saved.meeting.title, 'Beispiel: Vorstandssitzung aktualisiert');
        assert.equal(saved.meeting.chair, 'Alex & Sam');
        assert.equal(saved.meeting.points[0].headline, 'Budget');
        assert.deepEqual(saved.meeting.points[0].vote, { result: 'accepted', yes: 5, no: 1, abstain: 0 });
        assert.equal(saved.meeting.points[1].headline, 'Kommende Veranstaltung');
        assert.equal(saved.meeting.points[1].responsible, 'TOP Leitung & Team');
        assert.equal(saved.meeting.points[0].responsible, undefined);
        assert.equal(saved.meeting.points[1].tasks[0].description, taskDescription);
        assert.equal(saved.meeting.points[1].tasks[0].responsible, 'Alex Beispiel');
        assert.equal(saved.meeting.points[1].tasks[0].dueDate, '2000-01-01');
        assert.equal(saved.meeting.points[1].details, '   # Planung\n**Fett** und *kursiv* [Web](https://example.com)\n<u>Unterstrichen</u> und ~~Durchgestrichen~~\n[x](https://a "mehr\nZeilen")\n\n- Apfel\n  - Birne\n\n1. Eins\n2. Zwei\n\n- [x] Offen\n- [x] Fertig');
        const pdf = await fs.readFile(path.join(meetingsDir, 'protocols', `${saved.meeting.id}.pdf`));
        assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
        assert.match(pdfDocuments[0], /<p class="chair">Sitzungsleitung: Alex &amp; Sam<\/p>/);
        assert.match(pdfDocuments[0], /<strong>Entschuldigt abwesend:<\/strong> Sam Beispiel, Alex Beispiel/);
        assert.match(pdfDocuments[0], /<strong>Unentschuldigt abwesend:<\/strong> Gäste; Vorstand/);
        assert.deepEqual(pdfColors, ['rgb(9, 8, 7)']);
        assert.deepEqual(pdfPointHeadings, [['1. Budget', '2. Kommende Veranstaltung (TOP Leitung & Team)']]);
        assert.deepEqual(pdfVoteResults, [['Abstimmung: Angenommen mit 5 Ja-Stimmen, 1 Gegenstimmen, 0 Enthaltungen']]);
        assert.deepEqual(JSON.parse(await fs.readFile(settingsFile, 'utf8')), {
          dataFolders: [{ path: data, name: 'data', available: true, moduleSettingsKnown: true }], activeFolder: data, protocolCss: null, meetingTemplate: null, letterTemplate: null, modules: { meetings: true, members: false, invoices: false, letters: false }, sidebarCollapsed: false, lastSeenVersion: app.getVersion()
        });
        assert.deepEqual(openedPaths, [path.join(meetingsDir, 'protocols', `${saved.meeting.id}.pdf`)]);
        const corruptMeeting = path.join(meetingsDir, `${randomUUID()}.json`);
        await fs.writeFile(corruptMeeting, '{');
        try {
          await window.webContents.executeJavaScript(`(async () => {
            document.querySelector('[data-view="changelog"]').click();
            for (let i = 0; i < 200; i++) {
              if (document.querySelector('main h1')?.textContent === 'Versionsverlauf') {
                if (document.querySelector('.notice.error')) throw new Error('History must not load meeting data');
                return;
              }
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('History must open even if meeting data is invalid');
          })()`);
        } finally {
          await fs.unlink(corruptMeeting);
        }
        const earlierFiles = [];
        let undatedId;
        for (const [date, description] of [['2000-01-01', 'Alte offene Aufgabe'], [saved.meeting.date, 'Gleicher Tag'], ['9999-12-31', 'Zukünftige Aufgabe'], ['', 'Ohne Datum']]) {
          const record = { version: 1, meeting: { id: randomUUID(), title: 'Andere Sitzung', date, attendance: [],
            points: [{ headline: 'Alter TOP', type: 'discussion', details: '', tasks: [
              { description, responsible: 'Alex Beispiel; Sam', done: false },
              { description: 'Alte erledigte Aufgabe', responsible: 'Sam', done: true }
            ] }] } };
          const file = path.join(meetingsDir, `${record.meeting.id}.json`);
          if (!date) undatedId = record.meeting.id;
          earlierFiles.push(file);
          await fs.writeFile(file, JSON.stringify(record));
        }
        await window.webContents.executeJavaScript(`(async () => {
          const waitFor = async test => {
            for (let i = 0; i < 200; i++) {
              const value = test();
              if (value) return value;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Timed out waiting for PDF export');
          };
          document.querySelector('[data-view="meetings"]').click();
          await waitFor(() => document.querySelector('[data-action="select"][data-id="${saved.meeting.id}"]'));
          const search = document.querySelector('[data-list-search="meetings"]');
          search.value = 'andere';
          search.dispatchEvent(new Event('input', { bubbles: true }));
          if (document.querySelectorAll('[data-list-results] [data-action="select"]').length !== 4 ||
              document.querySelector('[data-action="select"][data-id="${saved.meeting.id}"]')) throw new Error('Meeting search must filter multiple records');
          search.value = '';
          search.dispatchEvent(new Event('input', { bubbles: true }));
          const savedContents = document.querySelector('[data-action="toggle-meeting-contents"][data-id="${saved.meeting.id}"]');
          const otherContents = document.querySelector('[data-action="toggle-meeting-contents"][data-id="${undatedId}"]');
          if (savedContents.getAttribute('aria-expanded') !== 'true') throw new Error('Search and navigation must preserve expanded contents');
          otherContents.click();
          if (otherContents.getAttribute('aria-expanded') !== 'true' || savedContents.getAttribute('aria-expanded') !== 'true') {
            throw new Error('Different meetings must have independent contents');
          }
          document.querySelector('[data-action="jump-to-meeting-point"][data-id="${saved.meeting.id}"][data-index="1"]').click();
          await waitFor(() => document.activeElement?.matches('[data-action="toggle-meeting-point"][data-index="1"]'));
          if (!document.querySelector('[data-action="select"][data-id="${saved.meeting.id}"]').classList.contains('selected')) {
            throw new Error('A contents entry must open its meeting before focusing the TOP');
          }
          const title = document.querySelector('[data-field="title"]');
          const originalTitle = title.value;
          title.value = 'Ungespeicherte Sitzung';
          title.dispatchEvent(new Event('input', { bubbles: true }));
          const confirmDiscard = window.confirmAction;
          let prompts = 0;
          window.confirmAction = () => { prompts++; return false; };
          document.querySelector('[data-action="jump-to-meeting-point"][data-id="${undatedId}"]').click();
          await waitFor(() => !document.body.inert);
          window.confirmAction = confirmDiscard;
          if (prompts !== 1 || !title.isConnected || title.value !== 'Ungespeicherte Sitzung') {
            throw new Error('Canceling a jump to another meeting must retain unsaved edits');
          }
          window.confirmAction = () => true;
          document.querySelector('[data-action="select"][data-id="${saved.meeting.id}"]').click();
          await waitFor(() => !title.isConnected && !document.body.inert &&
            document.querySelector('[data-field="title"]')?.value === originalTitle);
          window.confirmAction = confirmDiscard;
          const option = document.querySelector('[data-include-earlier-tasks]');
          if (option.checked) throw new Error('Earlier tasks must be unchecked by default');
          option.click();
          document.querySelector('[data-action="export"]').click();
          await waitFor(() => document.querySelector('.notice')?.textContent.includes('PDF gespeichert'));
          if (!document.querySelector('[data-include-earlier-tasks]').checked) throw new Error('Export option should survive rerender');
          document.querySelector('[data-include-earlier-tasks]').click();
          document.querySelector('[data-action="export"]').click();
          await waitFor(() => document.querySelector('.notice')?.textContent.includes('PDF gespeichert') && !document.body.inert);
        })()`);
        const included = pdfOpenTasks.at(-2);
        const excluded = pdfOpenTasks.at(-1);
        for (const name of ['Alex Beispiel', 'Sam']) {
          assert.ok(included.find(group => group.name === name)?.tasks.some(task => task.includes('Alte offene Aufgabe')));
        }
        assert.ok(included.some(group => group.tasks.some(task => task.includes('Veranstaltungsort kontaktieren'))));
        assert.ok(!included.some(group => group.tasks.some(task => /Gleicher Tag|Zukünftige Aufgabe|Ohne Datum|Alte erledigte Aufgabe/.test(task))));
        assert.ok(!excluded.some(group => group.tasks.some(task => task.includes('Alte offene Aufgabe'))));
        const missingDateError = await window.webContents.executeJavaScript(`(async () => {
          const waitFor = async test => {
            for (let i = 0; i < 200; i++) {
              const value = test();
              if (value) return value;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Timed out waiting for date validation');
          };
          document.querySelector('[data-action="select"][data-id="${undatedId}"]').click();
          await waitFor(() => document.querySelector('[data-field="title"]')?.value === 'Andere Sitzung');
          document.querySelector('[data-include-earlier-tasks]').click();
          document.querySelector('[data-action="export"]').click();
          return await waitFor(() => document.querySelector('.notice.error')?.textContent);
        })()`);
        assert.match(missingDateError, /gültiges Sitzungsdatum/);
        for (const file of earlierFiles) await fs.unlink(file);
        const statsRecord = { version: 1, meeting: { id: randomUUID(), title: 'Statistiktest', date: '2000-01-01', attendance: [],
          points: [{ headline: 'Statistik', type: 'discussion', details: '', tasks: [
            { description: 'Offen', responsible: '', done: false, dueDate: '2000-01-02' },
            { description: 'Erledigt', responsible: '', done: true, completedDate: '2000-01-03' },
            { description: 'Alt', responsible: '', done: true }
          ] }] } };
        const statsFile = path.join(meetingsDir, `${statsRecord.meeting.id}.json`);
        await fs.writeFile(statsFile, JSON.stringify(statsRecord));
        const statistics = await window.webContents.executeJavaScript(`(async () => {
          const waitFor = async test => {
            for (let i = 0; i < 200; i++) {
              const value = test();
              if (value) return value;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Timed out waiting for statistics');
          };
          document.querySelector('[data-view="statistics"]').click();
          await waitFor(() => document.querySelector('main h1')?.textContent === 'Statistiken');
          const expected = clubTaskStatistics.summarize(await window.club.listMeetings());
          const actual = {
            open: Number(document.querySelector('[data-stat-open]').textContent),
            completed: Number(document.querySelector('[data-stat-completed]').textContent),
            overdue: Number(document.querySelector('[data-stat-overdue]').textContent),
            points: [...document.querySelectorAll('.statistics-data tbody tr')].map(row => ({
              date: row.cells[0].textContent, open: Number(row.cells[1].textContent)
            })),
            description: document.querySelector('main').textContent,
            circles: document.querySelectorAll('.statistics-point').length
          };
          document.querySelector('[data-action="refresh-statistics"]').click();
          await waitFor(() => document.querySelector('.notice')?.textContent === 'Statistiken neu geladen.');
          return { actual, expected, formatted: expected.points.map(point => ({ date: clubDates.formatDate(point.date), open: point.open })) };
        })()`);
        assert.equal(statistics.actual.open, statistics.expected.open);
        assert.equal(statistics.actual.completed, statistics.expected.completed);
        assert.equal(statistics.actual.overdue, statistics.expected.overdue);
        assert.deepEqual(statistics.actual.points, statistics.formatted);
        assert.equal(statistics.actual.circles, statistics.expected.points.length);
        assert.match(statistics.actual.description, /ausgeschlossen: 1/);
        await fs.unlink(statsFile);
        const fixture = structuredClone(saved);
        fixture.meeting.points.push(
          { headline: 'Alt <Beschluss>', type: 'decision', details: 'Zweite Entscheidung', tasks: [] },
          { headline: 'Ablehnung', type: 'decision', details: '', tasks: [], vote: { result: 'unanimous_rejected', yes: null, no: null, abstain: null } },
          { headline: 'Keine Entscheidung', type: 'info', details: '', tasks: [], vote: { result: 'accepted', yes: 2, no: null, abstain: null } }
        );
        fixture.meeting.points[0].details = 'Budget <img src=x> prüfen\nZweite Zeile';
        fixture.meeting.points[1].details = 'Veranstaltungsplan besprechen';
        await fs.writeFile(path.join(meetingsDir, jsonFile), JSON.stringify(fixture, null, 2) + '\n');
        const second = structuredClone(saved);
        second.meeting.id = randomUUID();
        second.meeting.title = 'Weitere Sitzung';
        second.meeting.date = '';
        second.meeting.points = [{ headline: 'Weitere Entscheidung', type: 'decision', details: '', tasks: [],
          vote: { result: 'accepted', yes: null, no: null, abstain: null } }];
        const secondFile = path.join(meetingsDir, `${second.meeting.id}.json`);
        await fs.writeFile(secondFile, JSON.stringify(second, null, 2) + '\n');
        const decisions = await window.webContents.executeJavaScript(`(async () => {
          const waitFor = async test => {
            for (let i = 0; i < 200; i++) {
              const value = test();
              if (value) return value;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Timed out waiting for decisions');
          };
          const click = async selector => {
            const element = await waitFor(() => !document.body.inert && document.querySelector(selector));
            if (!element) throw new Error('Element not found: ' + selector);
            element.click();
          };
          document.querySelector('[data-view="decisions"]').click();
          await waitFor(() => document.querySelector('main h1')?.textContent === 'Entscheidungen');
          const rows = [...document.querySelectorAll('.decisions-table tbody tr')].map(row => ({
            cells: [...row.querySelectorAll('td')].map(cell => cell.textContent),
            color: getComputedStyle(row.querySelector('.decision-result')).backgroundColor
          }));
          if (document.querySelector('.decisions-table img')) throw new Error('Decision title was not escaped');
          const firstDetails = '[data-action="toggle-decision-details"][data-id="${saved.meeting.id}"][data-index="0"]';
          const secondDetails = '[data-action="toggle-decision-details"][data-id="${saved.meeting.id}"][data-index="2"]';
          const emptyDetails = '[data-action="toggle-decision-details"][data-id="${second.meeting.id}"][data-index="0"]';
          if (document.querySelector('.decisions-table .top-details-row')) throw new Error('Decision details must initially be collapsed');
          await click(firstDetails);
          const firstButton = document.querySelector(firstDetails);
          const firstRow = firstButton.closest('tr').nextElementSibling;
          if (firstButton.getAttribute('aria-expanded') !== 'true' || document.activeElement !== firstButton ||
              firstRow?.cells[0].colSpan !== 6 || firstRow.querySelector('.top-details-content')?.id !== firstButton.getAttribute('aria-controls') ||
              firstRow.querySelector('.top-details-content')?.textContent !== 'Budget <img src=x> prüfen\\nZweite Zeile' ||
              firstRow.querySelector('img')) throw new Error('Decision details should expand safely across the table and retain focus');
          await click(secondDetails);
          if (document.querySelectorAll('.decisions-table .top-details-row').length !== 1 ||
              document.querySelector(secondDetails).closest('tr').nextElementSibling.textContent !== 'Zweite Entscheidung' ||
              document.querySelector(firstDetails).getAttribute('aria-expanded') !== 'false') throw new Error('Only the selected decision should be expanded');
          await click(emptyDetails);
          if (document.querySelector(emptyDetails).closest('tr').nextElementSibling.textContent !== 'Keine Details vorhanden.') {
            throw new Error('Empty decision details must show a placeholder');
          }
          await click(emptyDetails);
          if (document.querySelector('.decisions-table .top-details-row')) throw new Error('Decision details must collapse');
          const search = document.querySelector('[data-decision-search]');
          const filter = value => {
            search.focus();
            search.value = value;
            search.dispatchEvent(new Event('input', { bubbles: true }));
            if (document.activeElement !== search) throw new Error('Search must retain focus while filtering');
            return [...document.querySelectorAll('.decisions-table tbody tr')].map(row => row.cells[0].textContent);
          };
          const searches = {
            title: filter('  bUDgEt  '),
            result: filter('einstimmig abgelehnt'),
            meeting: filter('weitere sitzung'),
            date: filter(clubDates.formatDate(clubDates.localDate())),
            isoDate: filter(clubDates.localDate()),
            none: filter('kein treffer'),
            emptyMessage: document.querySelector('#decision-results').textContent,
            cleared: filter('')
          };
          const resultFilter = document.querySelector('[data-decision-result]');
          const filterResult = value => {
            resultFilter.value = value;
            resultFilter.dispatchEvent(new Event('change', { bubbles: true }));
            return [...document.querySelectorAll('[data-decision-row]')].map(row => row.cells[0].textContent);
          };
          if ([...resultFilter.options].map(option => option.value).join('|') !==
              '|none|all_accepted|all_rejected|unanimous_accepted|unanimous_rejected|accepted|rejected') throw new Error('Missing outcome filter options');
          if (filterResult('none').join('|') !== 'Alt <Beschluss>') throw new Error('Missing outcome filter must include legacy decisions');
          if (filterResult('unanimous_rejected').join('|') !== 'Ablehnung') throw new Error('Unanimous rejection filter failed');
          if (filterResult('accepted').length !== 2) throw new Error('Acceptance filter must include both decisions with and without vote counts');
          if (filterResult('rejected').length !== 0 || !document.querySelector('#decision-results').textContent.includes('Keine Entscheidungen entsprechen den Filtern.')) {
            throw new Error('Empty outcome filter must be reported');
          }
          if (filterResult('unanimous_accepted').length !== 0) throw new Error('Unanimous acceptance filter failed');
          filterResult('accepted');
          filter('budget');
          if (document.querySelectorAll('[data-decision-row]').length !== 1) throw new Error('Search and outcome filters must combine');
          document.querySelector('[data-action="refresh-decisions"]').click();
          await waitFor(() => document.querySelector('.notice')?.textContent === 'Entscheidungen neu geladen.');
          if (document.querySelector('[data-decision-search]').value !== 'budget' ||
              document.querySelector('[data-decision-result]').value !== 'accepted' ||
              document.querySelectorAll('.decisions-table tbody tr').length !== 1) throw new Error('Reload must preserve both filters');
          document.querySelector('[data-action="select-decision-meeting"]').click();
          await waitFor(() => document.querySelector('main h1')?.textContent === 'Sitzung bearbeiten');
          const title = document.querySelector('[data-field="title"]').value;
          await click('[data-view="tops"]');
          await waitFor(() => document.querySelector('main h1')?.textContent === 'Alle TOPs');
          const totalTopCount = document.querySelectorAll('[data-top-row]').length;
          const topHeaders = [...document.querySelectorAll('.tops-table thead th')].map(header => header.textContent);
          const initialTopRow = document.querySelector('[data-top-row]');
          const initialTopTitle = initialTopRow.cells[0].textContent;
          const initialTopDate = initialTopRow.cells[5].textContent;
          const expectedMeetingDate = clubDates.formatDate('${saved.meeting.date}');
          const setTopFilter = (name, value, eventName) => {
            const filter = document.querySelector('[data-top-filter="' + name + '"]');
            filter.value = value;
            filter.dispatchEvent(new Event(eventName, { bubbles: true }));
          };
          const allTopDetails = [...document.querySelectorAll('[data-top-row]')].map(row => row.cells[2].textContent);
          const typeBadge = document.querySelector('[data-top-row] .top-type');
          const typeBadgeRadius = getComputedStyle(typeBadge).borderRadius;
          const typeBadgeClass = [...typeBadge.classList].find(name => name.startsWith('top-type-'));
          const detailsToggle = '[data-top-row] .top-details-toggle[data-id="${saved.meeting.id}"][data-index="1"]';
          const detailsInitiallyHidden = !document.querySelector('.top-details-row');
          await click(detailsToggle);
          const expandedDetailsRow = document.querySelector('.top-details-row');
          const detailsExpanded = expandedDetailsRow?.cells[0].colSpan === 7 &&
            expandedDetailsRow.querySelector('.top-details-content')?.textContent.includes('Veranstaltungsplan besprechen') &&
            document.querySelector(detailsToggle).getAttribute('aria-expanded') === 'true';
          await click(detailsToggle);
          const detailsCollapsed = !document.querySelector('.top-details-row');
          setTopFilter('search', 'veranstaltungsplan', 'input');
          const detailSearch = [...document.querySelectorAll('[data-top-row]')].map(row => row.cells[0].textContent);
          if (!detailSearch.length) throw new Error('TOP details search failed: ' + JSON.stringify({ allTopDetails, search: document.querySelector('[data-top-filter="search"]').value }));
          setTopFilter('search', '', 'input');
          setTopFilter('type', 'decision', 'change');
          const decisionTopCount = document.querySelectorAll('[data-top-row]').length;
          setTopFilter('meeting', '${second.meeting.id}', 'change');
          const filteredTopCount = document.querySelectorAll('[data-top-row]').length;
          setTopFilter('type', '', 'change');
          setTopFilter('meeting', '', 'change');
          setTopFilter('type', 'discussion', 'change');
          document.querySelector('[data-action="refresh-tops"]').click();
          await waitFor(() => document.querySelector('.notice')?.textContent === 'TOPs neu geladen.');
          const filterPreserved = document.querySelector('[data-top-filter="type"]').value === 'discussion' &&
            document.querySelectorAll('[data-top-row]').length === 1;
          await click('[data-action="clear-top-filters"]');
          await waitFor(() => document.querySelectorAll('[data-top-row]').length === totalTopCount);
          await click('[data-action="select-top-meeting"][data-id="${second.meeting.id}"]');
          await waitFor(() => document.querySelector('main h1')?.textContent === 'Sitzung bearbeiten');
          const openedTopMeeting = document.querySelector('[data-field="title"]').value;
          document.querySelector('[data-view="tasks"]').click();
          await waitFor(() => document.querySelector('main h1')?.textContent === 'Offene Aufgaben');
          return { rows, title, searches, tops: { totalTopCount, topHeaders, initialTopTitle, initialTopDate, expectedMeetingDate, detailSearch, decisionTopCount, filteredTopCount, filterPreserved, openedTopMeeting,
            typeBadge: typeBadge.textContent, typeBadgeClass, typeBadgeRadius, detailsInitiallyHidden, detailsExpanded, detailsCollapsed } };
        })()`);
        assert.equal(decisions.rows.length, 4);
        assert.deepEqual(decisions.rows.map(row => row.cells[0]), ['Budget', 'Alt <Beschluss>', 'Ablehnung', 'Weitere Entscheidung']);
        assert.match(decisions.rows[0].cells[1], /Angenommen mit 5 Ja-Stimmen, 1 Gegenstimmen, 0 Enthaltungen/);
        assert.equal(decisions.rows[1].cells[1], 'Kein Ergebnis ausgewählt');
        assert.equal(decisions.rows[2].cells[1], 'Einstimmig abgelehnt');
        assert.equal(decisions.rows[3].cells[1], 'Angenommen');
        assert.equal(decisions.rows[3].cells[2], 'Weitere Sitzung');
        assert.equal(decisions.rows[3].cells[3], 'Kein Datum');
        assert.equal(decisions.rows[0].color, 'rgb(255, 240, 207)');
        assert.equal(decisions.rows[2].color, 'rgb(253, 225, 225)');
        assert.deepEqual(decisions.searches.title, ['Budget']);
        assert.deepEqual(decisions.searches.result, ['Ablehnung']);
        assert.deepEqual(decisions.searches.meeting, ['Weitere Entscheidung']);
        assert.deepEqual(decisions.searches.date, ['Budget', 'Alt <Beschluss>', 'Ablehnung']);
        assert.deepEqual(decisions.searches.isoDate, decisions.searches.date);
        assert.deepEqual(decisions.searches.none, []);
        assert.match(decisions.searches.emptyMessage, /Keine Entscheidungen entsprechen der Suche/);
        assert.equal(decisions.searches.cleared.length, 4);
        assert.equal(decisions.title, saved.meeting.title);
        assert.equal(decisions.tops.totalTopCount, 6);
        assert.deepEqual(decisions.tops.topHeaders, ['TOP', 'Typ', 'Details', 'Verantwortlich', 'Sitzung', 'Datum', 'Aktion']);
        assert.equal(decisions.tops.initialTopTitle, 'Budget');
        assert.equal(decisions.tops.initialTopDate, decisions.tops.expectedMeetingDate);
        assert.deepEqual(decisions.tops.detailSearch, ['Kommende Veranstaltung']);
        assert.equal(decisions.tops.decisionTopCount, 4);
        assert.equal(decisions.tops.filteredTopCount, 1);
        assert.equal(decisions.tops.filterPreserved, true);
        assert.equal(decisions.tops.openedTopMeeting, 'Weitere Sitzung');
        assert.equal(decisions.tops.typeBadge, 'Entscheidung');
        assert.equal(decisions.tops.typeBadgeClass, 'top-type-decision');
        assert.equal(decisions.tops.typeBadgeRadius, '999px');
        assert.equal(decisions.tops.detailsInitiallyHidden, true);
        assert.equal(decisions.tops.detailsExpanded, true);
        assert.equal(decisions.tops.detailsCollapsed, true);
        const grouped = structuredClone(second);
        grouped.meeting.id = randomUUID();
        grouped.meeting.title = 'Gruppierte Ergebnisse';
        grouped.meeting.points = [
          ['Einstimmig Ja', 'unanimous_accepted'],
          ['Mehrheitlich Ja', 'accepted'],
          ['Einstimmig Nein', 'unanimous_rejected'],
          ['Mehrheitlich Nein', 'rejected']
        ].map(([headline, result]) => ({ headline, type: 'decision', details: '', tasks: [],
          vote: { result, yes: null, no: null, abstain: null } }));
        const groupedFile = path.join(meetingsDir, `${grouped.meeting.id}.json`);
        await fs.writeFile(groupedFile, JSON.stringify(grouped, null, 2) + '\n');
        try {
          await window.webContents.executeJavaScript(`(async () => {
            const waitFor = async test => {
              for (let i = 0; i < 200; i++) {
                if (test()) return;
                await new Promise(resolve => setTimeout(resolve, 25));
              }
              throw new Error('Timed out waiting for grouped decision filters');
            };
            document.querySelector('[data-view="decisions"]').click();
            await waitFor(() => document.querySelector('[data-decision-result]'));
            const search = document.querySelector('[data-decision-search]');
            const result = document.querySelector('[data-decision-result]');
            const names = () => [...document.querySelectorAll('[data-decision-row]')].map(row => row.cells[0].textContent);
            search.value = 'Gruppierte Ergebnisse';
            search.dispatchEvent(new Event('input', { bubbles: true }));
            for (const [value, expected] of [
              ['all_accepted', ['Einstimmig Ja', 'Mehrheitlich Ja']],
              ['all_rejected', ['Einstimmig Nein', 'Mehrheitlich Nein']],
              ['unanimous_accepted', ['Einstimmig Ja']],
              ['accepted', ['Mehrheitlich Ja']],
              ['unanimous_rejected', ['Einstimmig Nein']],
              ['rejected', ['Mehrheitlich Nein']]
            ]) {
              result.value = value;
              result.dispatchEvent(new Event('change', { bubbles: true }));
              if (JSON.stringify(names()) !== JSON.stringify(expected)) throw new Error('Incorrect filter results for ' + value);
            }
            result.value = 'all_accepted';
            result.dispatchEvent(new Event('change', { bubbles: true }));
            document.querySelector('[data-action="refresh-decisions"]').click();
            await waitFor(() => !document.body.inert && document.querySelector('.notice')?.textContent === 'Entscheidungen neu geladen.');
            if (document.querySelector('[data-decision-result]').value !== 'all_accepted' ||
                JSON.stringify(names()) !== JSON.stringify(['Einstimmig Ja', 'Mehrheitlich Ja'])) {
              throw new Error('Grouped filter must survive reload');
            }
            document.querySelector('[data-view="tasks"]').click();
            await waitFor(() => document.querySelector('main h1')?.textContent === 'Offene Aufgaben');
          })()`);
        } finally {
          await fs.unlink(groupedFile);
        }
        await fs.unlink(secondFile);
        const detailFixture = structuredClone(saved);
        detailFixture.meeting.id = randomUUID();
        detailFixture.meeting.title = 'Aufgaben Detailtest';
        detailFixture.meeting.points = [
          { headline: 'Gemeinsamer TOP', type: 'info', details: 'Details <img src=x> prüfen\nZweite Zeile', tasks: [
            { description: 'Detailaufgabe A', responsible: '', done: false },
            { description: 'Detailaufgabe B', responsible: '', done: false }
          ] },
          { headline: 'Leerer TOP', type: 'discussion', details: '', tasks: [
            { description: 'Detailaufgabe C', responsible: '', done: false }
          ] }
        ];
        const detailFile = path.join(meetingsDir, `${detailFixture.meeting.id}.json`);
        await fs.writeFile(detailFile, JSON.stringify(detailFixture, null, 2) + '\n');
        try {
          await window.webContents.executeJavaScript(`(async () => {
            const waitFor = async test => {
              for (let i = 0; i < 200; i++) {
                if (test()) return;
                await new Promise(resolve => setTimeout(resolve, 25));
              }
              throw new Error('Timed out waiting for task details');
            };
            const click = async selector => {
              document.querySelector(selector).click();
              await waitFor(() => !document.body.inert);
            };
            await click('[data-action="refresh-tasks"]');
            const search = document.querySelector('[data-task-filter="search"]');
            search.value = 'Aufgaben Detailtest';
            search.dispatchEvent(new Event('input', { bubbles: true }));
            const buttons = () => [...document.querySelectorAll('[data-action="toggle-task-details"]')];
            if (buttons().length !== 3 || document.querySelector('.top-details-row')) throw new Error('Task details must initially be collapsed');
            if (new Set(buttons().map(button => button.getAttribute('aria-controls'))).size !== 3) throw new Error('Task detail IDs must be unique');
            await click('[data-action="toggle-task-details"][data-index="0"][data-task-index="0"]');
            let first = document.querySelector('[data-action="toggle-task-details"][data-index="0"][data-task-index="0"]');
            let row = first.closest('tr').nextElementSibling;
            if (first.getAttribute('aria-expanded') !== 'true' || document.activeElement !== first ||
                row.cells[0].colSpan !== 9 || row.querySelector('.top-details-content')?.id !== first.getAttribute('aria-controls') ||
                row.querySelector('.top-details-content')?.textContent !== 'Details <img src=x> prüfen\\nZweite Zeile' ||
                row.querySelector('img')) throw new Error('Task TOP details were not safely expanded');
            await click('[data-action="toggle-task-details"][data-index="0"][data-task-index="1"]');
            if (document.querySelectorAll('.top-details-row').length !== 1 ||
                document.querySelector('[data-action="toggle-task-details"][data-index="0"][data-task-index="0"]').getAttribute('aria-expanded') !== 'false' ||
                document.querySelector('[data-action="toggle-task-details"][data-index="0"][data-task-index="1"]').getAttribute('aria-expanded') !== 'true') {
              throw new Error('Each task must have an independent detail toggle');
            }
            await click('[data-sort="description"]');
            if (document.querySelector('[data-action="toggle-task-details"][data-index="0"][data-task-index="1"]').getAttribute('aria-expanded') !== 'true') throw new Error('Sorting must preserve expanded task');
            search.value = 'Detailaufgabe B';
            search.dispatchEvent(new Event('input', { bubbles: true }));
            if (!document.querySelector('.top-details-row')) throw new Error('Filtering must preserve matching task details');
            search.value = 'Aufgaben Detailtest';
            search.dispatchEvent(new Event('input', { bubbles: true }));
            await click('[data-action="toggle-task-details"][data-index="1"][data-task-index="0"]');
            if (document.querySelector('.top-details-content')?.textContent !== 'Keine Details vorhanden.') throw new Error('Missing TOP detail fallback');
            await click('[data-action="toggle-task-details"][data-index="1"][data-task-index="0"]');
            if (document.querySelector('.top-details-row')) throw new Error('Task details must collapse');
            await click('[data-action="toggle-task-details"][data-index="0"][data-task-index="0"]');
            document.querySelector('[data-complete-task][data-point-index="0"][data-task-index="0"]').click();
            await waitFor(() => document.querySelector('.notice')?.textContent === 'Aufgabe als erledigt markiert.');
            if (document.querySelector('.top-details-row') || document.querySelectorAll('[data-task-row]').length !== 2) throw new Error('Completing expanded task must remove its details');
            await click('[data-action="toggle-task-details"][data-index="0"][data-task-index="1"]');
            await click('[data-action="refresh-tasks"]');
            if (document.querySelector('.top-details-row')) throw new Error('Reload must clear stale task details');
            await click('[data-action="clear-task-filters"]');
          })()`);
        } finally {
          await fs.unlink(detailFile);
        }
        const badgeFixture = structuredClone(saved);
        badgeFixture.meeting.id = randomUUID();
        badgeFixture.meeting.title = 'Badge Test';
        const badgeNow = new Date();
        const badgeToday = [badgeNow.getFullYear(), String(badgeNow.getMonth() + 1).padStart(2, '0'), String(badgeNow.getDate()).padStart(2, '0')].join('-');
        badgeFixture.meeting.points = [{ headline: 'Badge TOP', type: 'info', details: 'Badge Details', tasks: [
          { description: 'Überfällig A', responsible: 'Alex', done: false, dueDate: '2000-01-01' },
          { description: 'Heute fällig', responsible: 'Alex', done: false, dueDate: badgeToday },
          { description: 'Bereits erledigt', responsible: 'Sam', done: true, dueDate: '2000-01-01', completedDate: '2000-01-02' }
        ] }];
        const badgeFile = path.join(meetingsDir, `${badgeFixture.meeting.id}.json`);
        await fs.writeFile(badgeFile, JSON.stringify(badgeFixture));
        try {
          await window.webContents.executeJavaScript(`(async () => {
            const waitFor = async test => {
              for (let i = 0; i < 200; i++) {
                if (test()) return;
                await new Promise(resolve => setTimeout(resolve, 25));
              }
              throw new Error('Timed out testing overdue badge and completed tasks');
            };
            const badge = () => document.querySelector('[data-overdue-badge]');
            const clickAndWait = async selector => {
              document.querySelector(selector).click();
              await waitFor(() => !document.body.inert);
            };
            await clickAndWait('[data-action="refresh-tasks"]');
            if (badge().hidden || badge().textContent !== '2' ||
                !document.querySelector('[data-view="tasks"]').getAttribute('aria-label').includes('2 überfällig')) throw new Error('Badge must count all saved overdue open tasks');
            const search = document.querySelector('[data-task-filter="search"]');
            search.value = 'Badge Test';
            search.dispatchEvent(new Event('input', { bubbles: true }));
            const group = name => document.querySelector('[data-task-group="' + name + '"]');
            if (badge().textContent !== '2' || !group('overdue')?.textContent.includes('Überfällig A') ||
                !group('other')?.textContent.includes('Heute fällig') ||
                document.querySelector('#task-results').textContent.includes('Bereits erledigt') ||
                group('overdue').compareDocumentPosition(group('other')) !== Node.DOCUMENT_POSITION_FOLLOWING) {
              throw new Error('Overdue and non-overdue open tasks must be separated without filtering the badge');
            }
            document.querySelector('[data-show-completed]').click();
            if (!group('other')?.textContent.includes('Bereits erledigt') ||
                group('overdue').textContent.includes('Bereits erledigt') ||
                !group('other').querySelector('[data-complete-task]:checked')) throw new Error('Completed overdue task belongs in the other table');
            const task = index => document.querySelector('[data-complete-task][data-id="${badgeFixture.meeting.id}"][data-task-index="' + index + '"]');
            task(0).click();
            await waitFor(() => document.querySelector('.notice')?.textContent === 'Aufgabe als erledigt markiert.');
            if (badge().textContent !== '1' || !group('other').textContent.includes('Überfällig A') || !task(0).checked) throw new Error('Completing overdue task must update badge and move row');
            task(0).click();
            await waitFor(() => document.querySelector('.notice')?.textContent === 'Aufgabe wieder geöffnet.');
            if (badge().textContent !== '2' || !group('overdue').textContent.includes('Überfällig A') || task(0).checked) throw new Error('Reopening overdue task must update badge and move row');
            document.querySelector('[data-show-completed]').click();
            if (document.querySelector('#task-results').textContent.includes('Bereits erledigt')) throw new Error('Completed tasks should be hidden again');
            await clickAndWait('[data-action="clear-task-filters"]');
            const RealDate = Date;
            const nextDay = new RealDate();
            nextDay.setDate(nextDay.getDate() + 1);
            class Tomorrow extends RealDate {
              constructor(...args) { super(...(args.length ? args : [nextDay.getTime()])); }
              static now() { return nextDay.getTime(); }
            }
            try {
              window.Date = Tomorrow;
              document.dispatchEvent(new Event('visibilitychange'));
              if (badge().textContent !== '3' || !group('overdue').textContent.includes('Heute fällig')) throw new Error('Badge and overdue table must update on a new local day');
            } finally {
              window.Date = RealDate;
              document.dispatchEvent(new Event('visibilitychange'));
            }
            if (badge().textContent !== '2') throw new Error('Badge must restore after local day changes back');
          })()`);
          const reopened = JSON.parse(await fs.readFile(badgeFile, 'utf8')).meeting.points[0].tasks[0];
          assert.equal(reopened.done, false);
          assert.equal(reopened.completedDate, undefined);
        } finally {
          await fs.unlink(badgeFile);
        }
        const now = new Date();
        const today = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
        saved.meeting.points[0].tasks.push({ description: 'Budget prüfen', responsible: 'Zoe Beispiel', done: false, dueDate: today });
        await fs.writeFile(path.join(meetingsDir, jsonFile), JSON.stringify(saved, null, 2) + '\n');
        window.setSize(850, 700);
        await new Promise(resolve => setTimeout(resolve, 200));
        const table = await window.webContents.executeJavaScript(`(async () => {
          const waitFor = async (test) => {
            for (let i = 0; i < 200; i++) {
              const value = test();
              if (value) return value;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Timed out waiting for table');
          };
          const rows = () => [...document.querySelectorAll('.tasks-table tbody tr')].map(row => row.cells[1].textContent);
          const filter = (name, value) => {
            const input = document.querySelector('[data-task-filter="' + name + '"]');
            input.focus();
            input.value = value;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            return document.activeElement === input;
          };
          document.querySelector('[data-action="refresh-tasks"]').click();
          await waitFor(() => rows().length === 2);
          const viewport = document.querySelector('.table-scroll');
          const taskTable = document.querySelector('.tasks-table');
          const columnWidths = [...taskTable.querySelectorAll('thead th')].map(cell => cell.getBoundingClientRect().width);
          const horizontalOverflow = viewport.scrollWidth > viewport.clientWidth;
          viewport.scrollLeft = viewport.scrollWidth;
          const scrollAtEnd = viewport.scrollLeft;
          document.querySelector('[data-sort="dueDate"]').click();
          await waitFor(() => document.querySelector('[data-sort="dueDate"]').closest('th').getAttribute('aria-sort') === 'ascending');
          const scrollAfterSort = document.querySelector('.table-scroll').scrollLeft;
          filter('search', 'Budget');
          const scrollAfterFilter = document.querySelector('.table-scroll').scrollLeft;
          filter('search', '');
          const overdueRows = [...document.querySelectorAll('.tasks-table tbody tr')].filter(row => row.querySelector('.overdue')).map(row => row.cells[1].textContent);
          const dueOrder = rows();
          document.querySelector('[data-sort="description"]').click();
          await waitFor(() => document.querySelector('[aria-sort="ascending"]'));
          const ascending = rows();
          document.querySelector('[data-sort="description"]').click();
          await waitFor(() => document.querySelector('[aria-sort="descending"]'));
          const descending = rows();
          const keptFocus = filter('search', 'BUDGET') && filter('responsible', 'zoe');
          const filtered = rows();
          filter('responsible', 'Niemand');
          const noMatch = document.querySelector('#task-results').textContent.includes('Keine Aufgaben entsprechen den Filtern.');
          document.querySelector('[data-action="clear-task-filters"]').click();
          await waitFor(() => rows().length === 2);
          filter('search', 'budget');
          document.querySelector('[data-complete-task]').click();
          await waitFor(() => document.querySelector('.notice')?.textContent === 'Aufgabe als erledigt markiert.');
          const remainingFiltered = document.querySelector('#task-results').textContent;
          document.querySelector('[data-action="clear-task-filters"]').click();
          await waitFor(() => rows().length === 1);
          return { ascending, descending, keptFocus, filtered, noMatch, remainingFiltered, remaining: rows(), overdueRows, dueOrder,
            columnWidths, horizontalOverflow, scrollAtEnd, scrollAfterSort, scrollAfterFilter };
        })()`);
        assert.ok(table.horizontalOverflow, 'Table should scroll horizontally in a narrow window');
        assert.ok(table.columnWidths[1] >= 180, 'Task column should have room for descriptions');
        assert.ok(table.columnWidths[2] >= 120, 'Responsible column should remain readable');
        assert.ok(table.columnWidths[7] >= 120, 'Deadline column should remain readable');
        assert.ok(table.scrollAtEnd > 0);
        assert.equal(table.scrollAfterSort, table.scrollAtEnd);
        assert.equal(table.scrollAfterFilter, 0, 'A different table starts at its own scroll position');
        assert.deepEqual(table.ascending, [taskDescription, 'Budget prüfen']);
        assert.deepEqual(table.overdueRows, [taskDescription]);
        assert.deepEqual(table.dueOrder, [taskDescription, 'Budget prüfen']);
        assert.deepEqual(table.descending, [taskDescription, 'Budget prüfen']);
        assert.ok(table.keptFocus);
        assert.deepEqual(table.filtered, ['Budget prüfen']);
        assert.ok(table.noMatch);
        assert.match(table.remainingFiltered, /Keine Aufgaben entsprechen den Filtern/);
        assert.deepEqual(table.remaining, [taskDescription]);
        const afterTable = JSON.parse(await fs.readFile(path.join(meetingsDir, jsonFile), 'utf8'));
        assert.equal(afterTable.meeting.points[0].tasks[0].done, true);
        assert.equal(afterTable.meeting.points[0].tasks[0].completedDate, today);
        assert.equal(afterTable.meeting.points[1].tasks[0].done, false);
        assert.equal(afterTable.meeting.points[0].tasks[0].dueDate, today);
        afterTable.meeting.points[1].tasks[0].responsible = 'Updated externally';
        await fs.writeFile(path.join(meetingsDir, jsonFile), JSON.stringify(afterTable, null, 2) + '\n');
        const completion = await window.webContents.executeJavaScript(`(async () => {
          const waitFor = async (test) => {
            for (let i = 0; i < 200; i++) {
              const value = test();
              if (value) return value;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Timed out waiting for completion UI');
          };
          document.querySelector('[data-complete-task]').click();
          const conflict = await waitFor(() => {
            const notice = document.querySelector('.notice.error')?.textContent;
            return notice?.includes('auf dem Datenträger geändert') && notice;
          });
          const stillOpen = !!document.querySelector('[data-complete-task]:not(:checked)');
          document.querySelector('[data-action="refresh-tasks"]').click();
          await waitFor(() => document.querySelector('.tasks-table tbody')?.textContent.includes('Updated externally'));
          document.querySelector('[data-complete-task]').click();
          await waitFor(() => document.querySelector('[role="status"]')?.textContent === 'Aufgabe als erledigt markiert.');
          const empty = document.querySelector('main').textContent.includes('Keine offenen Aufgaben.');
          if (!document.querySelector('[data-overdue-badge]').hidden ||
              document.querySelector('[data-view="tasks"]').getAttribute('aria-label') !== 'Offene Aufgaben') throw new Error('Empty overdue badge must be hidden');
          document.querySelector('[data-view="meetings"]').click();
          await waitFor(() => document.querySelector('[data-action="select"]'));
          document.querySelector('[data-action="select"]').click();
          await waitFor(() => document.querySelector('[data-point="1"][data-field="done"]'));
          return { conflict, stillOpen, empty, checked: document.querySelector('[data-point="1"][data-field="done"]').checked,
            contentOverflows: document.querySelector('.content').scrollWidth > document.querySelector('.content').clientWidth,
            responsible: document.querySelector('[data-point="1"][data-field="responsible"]').value,
            vote: document.querySelector('[data-point="0"][data-vote-result]').value,
            legacyTask: !!document.querySelector('[data-point="0"][data-task="0"][data-field="description"]'),
            legacyAdd: !!document.querySelector('[data-action="add-task"][data-index="0"]'),
            openAvailable: !!document.querySelector('[data-action="open-protocol"]') };
        })()`);
        assert.match(completion.conflict, /auf dem Datenträger geändert/);
        assert.doesNotMatch(completion.conflict, /Error invoking remote method/);
        assert.ok(completion.stillOpen);
        assert.ok(completion.empty);
        assert.equal(completion.contentOverflows, false, 'Meeting editor should fit at the minimum window width');
        assert.ok(completion.checked);
        assert.equal(completion.responsible, 'TOP Leitung & Team');
        assert.equal(completion.vote, 'accepted');
        assert.ok(completion.legacyTask);
        assert.equal(completion.legacyAdd, false);
        assert.ok(completion.openAvailable);
        const completed = JSON.parse(await fs.readFile(path.join(meetingsDir, jsonFile), 'utf8'));
        assert.equal(completed.meeting.points[1].tasks[0].done, true);
        assert.equal(completed.meeting.points[1].tasks[0].completedDate, today);
        assert.equal(completed.meeting.points[1].tasks[0].responsible, 'Updated externally');
        const reopen = await window.webContents.executeJavaScript(`(async () => {
          const waitFor = async (test) => {
            for (let i = 0; i < 200; i++) {
              const value = test();
              if (value) return value;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Timed out waiting for meeting save');
          };
          const checkbox = document.querySelector('[data-point="1"][data-field="done"]');
          const priorLabel = checkbox.closest('.meeting-task-row').querySelector('.task-completed-date').textContent;
          checkbox.click();
          const clearedLabel = checkbox.closest('.meeting-task-row').querySelector('.task-completed-date').textContent;
          document.querySelector('[data-action="save"]').click();
          await waitFor(() => document.querySelector('.notice')?.textContent === 'Sitzung gespeichert.');
          return { priorLabel, clearedLabel };
        })()`);
        assert.match(reopen.priorLabel, /Erledigt am:/);
        assert.equal(reopen.clearedLabel, '');
        const reopened = JSON.parse(await fs.readFile(path.join(meetingsDir, jsonFile), 'utf8'));
        assert.equal(reopened.meeting.points[1].tasks[0].done, false);
        assert.equal(reopened.meeting.points[1].tasks[0].completedDate, undefined);
        await window.webContents.executeJavaScript(`(async () => {
          const checkbox = document.querySelector('[data-point="1"][data-field="done"]');
          checkbox.click();
          document.querySelector('[data-action="save"]').click();
          for (let i = 0; i < 200; i++) {
            if (!checkbox.isConnected && document.querySelector('.notice')?.textContent === 'Sitzung gespeichert.') return;
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          throw new Error('Timed out waiting for meeting save');
        })()`);
        const recompleted = JSON.parse(await fs.readFile(path.join(meetingsDir, jsonFile), 'utf8'));
        assert.equal(recompleted.meeting.points[1].tasks[0].completedDate, today);
        await window.webContents.executeJavaScript(`(async () => {
          const waitFor = async test => {
            for (let i = 0; i < 200; i++) {
              const value = test();
              if (value) return value;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Timed out testing read-only protocol');
          };
          document.querySelector('[data-meeting-read-only]').click();
          if (!document.querySelector('[data-field="title"]').disabled ||
              !document.querySelector('[data-field="chair"]').disabled ||
              document.querySelector('[data-attendance-edit], [data-attendance-pill][draggable="true"]') ||
              !document.querySelector('[data-attendance-names]')?.textContent.includes('Alex Beispiel') ||
              !document.querySelector('[data-point="0"][data-vote-result]').disabled ||
              !document.querySelector('[data-action="add-point"]').disabled ||
              !document.querySelector('[data-point="1"][data-task="0"][data-field="description"]').disabled ||
              document.querySelector('[data-point="1"][data-task="0"][data-field="done"]').disabled ||
              document.querySelector('[data-markdown-editor="0"] .cm-content').getAttribute('contenteditable') !== 'false' ||
              !document.querySelector('[data-markdown-editor="0"] .markdown-format').disabled ||
              !document.querySelector('.markdown-task') ||
              [...document.querySelectorAll('.markdown-task')].some(task => !task.disabled)) {
            throw new Error('Read-only protocol must block editing, but allow task status changes');
          }
          const task = document.querySelector('[data-point="1"][data-task="0"][data-field="done"]');
          task.click();
          document.querySelector('[data-action="save"]').click();
          await waitFor(() => !task.isConnected && document.querySelector('.notice')?.textContent === 'Sitzung gespeichert.');
          document.querySelector('[data-view="tasks"]').click();
          const overviewTask = await waitFor(() => document.querySelector('[data-complete-task][data-id="${saved.meeting.id}"][data-point-index="1"][data-task-index="0"]'));
          overviewTask.click();
          await waitFor(() => document.querySelector('.notice')?.textContent === 'Aufgabe als erledigt markiert.');
          document.querySelector('[data-view="meetings"]').click();
          const select = await waitFor(() => document.querySelector('[data-action="select"][data-id="${saved.meeting.id}"]'));
          select.click();
          await waitFor(() => document.querySelector('[data-meeting-read-only]')?.checked);
          if (!document.querySelector('[data-point="1"][data-task="0"][data-field="done"]').checked) {
            throw new Error('Task completion in the overview must persist on a read-only protocol');
          }
          const originalConfirm = window.confirmAction;
          let confirmations = 0;
          try {
            window.confirmAction = () => { confirmations++; return false; };
            document.querySelector('[data-meeting-read-only]').click();
            await waitFor(() => document.querySelector('[data-meeting-read-only]')?.checked);
            if (!document.querySelector('[data-meeting-read-only]').checked ||
                !document.querySelector('[data-field="title"]').disabled) throw new Error('Cancelling unlock must retain protection');
            window.confirmAction = () => { confirmations++; return true; };
            document.querySelector('[data-meeting-read-only]').click();
            await waitFor(() => !document.querySelector('[data-meeting-read-only]')?.checked &&
              !document.querySelector('[data-field="title"]').disabled &&
              document.querySelector('[data-markdown-editor="0"] .cm-content').getAttribute('contenteditable') === 'true');
            if (document.querySelector('[data-meeting-read-only]').checked ||
                document.querySelector('[data-field="title"]').disabled ||
                document.querySelector('[data-markdown-editor="0"] .cm-content').getAttribute('contenteditable') !== 'true' ||
                confirmations !== 2) throw new Error('Confirming unlock must restore editing');
          } finally {
            window.confirmAction = originalConfirm;
          }
          const unlock = document.querySelector('[data-meeting-read-only]');
          document.querySelector('[data-action="save"]').click();
          await waitFor(() => !unlock.isConnected && document.querySelector('.notice')?.textContent === 'Sitzung gespeichert.');
        })()`);
        const unlocked = JSON.parse(await fs.readFile(path.join(meetingsDir, jsonFile), 'utf8'));
        assert.equal(unlocked.meeting.readOnly, false);
        assert.equal(unlocked.meeting.points[1].tasks[0].done, true);
        openError = 'Testfehler';
        const openFailure = await window.webContents.executeJavaScript(`(async () => {
          document.querySelector('[data-action="open-protocol"]').click();
          for (let i = 0; i < 200; i++) {
            const text = document.querySelector('.notice.error')?.textContent;
            if (text) return text;
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          throw new Error('Timed out waiting for PDF open error');
        })()`);
        assert.match(openFailure, /konnte nicht geöffnet werden: Testfehler/);
        await fs.unlink(path.join(meetingsDir, 'protocols', `${saved.meeting.id}.pdf`));
        const missing = await window.webContents.executeJavaScript(`(async () => {
          document.querySelector('[data-action="open-protocol"]').click();
          for (let i = 0; i < 200; i++) {
            const text = document.querySelector('.notice.error')?.textContent;
            if (text?.includes('nicht gefunden')) return text;
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          throw new Error('Timed out waiting for missing PDF error');
        })()`);
        assert.match(missing, /nicht gefunden/);
        await fs.unlink(cssFile);
        await fs.unlink(customizationCss);
        await window.webContents.executeJavaScript(`(async () => {
          const waitFor = async test => {
            for (let i = 0; i < 200; i++) {
              const value = test();
              if (value) return value;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('CSS reset timed out');
          };
          document.querySelector('[data-view="settings"]').click();
          await waitFor(() => document.querySelector('[data-action="reset-protocol-css"]'));
          window.confirmAction = () => false;
          document.querySelector('[data-action="reset-protocol-css"]').click();
          await new Promise(resolve => setTimeout(resolve, 50));
          if (!await window.club.getProtocolCss()) throw new Error('Canceling CSS reset must preserve the customization');
          window.confirmAction = () => true;
          document.querySelector('[data-action="reset-protocol-css"]').click();
          await waitFor(() => document.querySelector('[data-protocol-css]')?.textContent.includes('Standardlayout'));
          document.querySelector('[data-view="meetings"]').click();
          await waitFor(() => document.querySelector('[data-action="select"]'));
          document.querySelector('[data-action="select"]').click();
          await waitFor(() => document.querySelector('[data-action="export"]'));
          document.querySelector('[data-action="export"]').click();
          await waitFor(() => document.querySelector('.notice')?.textContent.includes('PDF gespeichert'));
        })()`);
        assert.deepEqual(pdfColors, ['rgb(9, 8, 7)', 'rgb(9, 8, 7)', 'rgb(9, 8, 7)', 'rgb(36, 41, 47)']);
        assert.deepEqual(JSON.parse(await fs.readFile(settingsFile, 'utf8')), {
          dataFolders: [{ path: data, name: 'data', available: true, moduleSettingsKnown: true }], activeFolder: data, protocolCss: null, meetingTemplate: null, letterTemplate: null, modules: { meetings: true, members: false, invoices: false, letters: false }, sidebarCollapsed: false, lastSeenVersion: app.getVersion()
        });
        await window.webContents.executeJavaScript(`(async () => {
          const waitFor = async test => {
            for (let i = 0; i < 200; i++) {
              const value = test();
              if (value) return value;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Meeting template selection timed out');
          };
          document.querySelector('[data-view="settings"]').click();
          await waitFor(() => document.querySelector('[data-settings-tab="meetings"]'));
          document.querySelector('[data-settings-tab="meetings"]').click();
          await waitFor(() => document.querySelector('[data-action="choose-meeting-template"]'));
          document.querySelector('[data-action="choose-meeting-template"]').click();
          await waitFor(() => document.querySelector('[data-action="reset-meeting-template"]'));
        })()`);
        assert.equal(JSON.parse(await fs.readFile(settingsFile, 'utf8')).meetingTemplate, null);
        assert.equal(await window.webContents.executeJavaScript('window.club.getMeetingTemplate()'), customizationMeetingTemplate);
        assert.equal(await fs.readFile(customizationMeetingTemplate, 'utf8'),
          '<main><h1>Vorlage {{title}}</h1>{{attendance}}{{points}}{{open_tasks}}</main>');
        await fs.writeFile(templateFile, '<main><p>Ungültige Vorlage</p></main>');
        await window.webContents.executeJavaScript(`(async () => {
          document.querySelector('[data-action="choose-meeting-template"]').click();
          for (let i = 0; i < 200; i++) {
            if (document.querySelector('.notice.error')?.textContent.includes('Platzhalter')) return;
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          throw new Error('Invalid template import was not reported');
        })()`);
        assert.equal(await fs.readFile(customizationMeetingTemplate, 'utf8'),
          '<main><h1>Vorlage {{title}}</h1>{{attendance}}{{points}}{{open_tasks}}</main>');
        await fs.writeFile(templateFile, '<main><h1>Aktualisiert {{title}}</h1>{{points}}</main>');
        await window.webContents.executeJavaScript(`(async () => {
          document.querySelector('[data-action="choose-meeting-template"]').click();
          for (let i = 0; i < 200; i++) {
            if (!document.body.inert && document.querySelector('.notice')?.textContent.includes('importiert')) return;
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          throw new Error('Updated template import timed out');
        })()`);
        assert.equal(await fs.readFile(customizationMeetingTemplate, 'utf8'),
          '<main><h1>Aktualisiert {{title}}</h1>{{points}}</main>');
        await fs.writeFile(cssFile, 'body { color: rgb(10, 20, 30); }');
        await window.webContents.executeJavaScript(`(async () => {
          document.querySelector('[data-settings-tab="general"]').click();
          for (let i = 0; i < 200 && !document.querySelector('[data-action="choose-protocol-css"]'); i++) {
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          document.querySelector('[data-action="choose-protocol-css"]').click();
          for (let i = 0; i < 200; i++) {
            if (document.querySelector('[data-action="reset-protocol-css"]')) return;
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          throw new Error('Shared CSS selection timed out');
        })()`);
        assert.equal(JSON.parse(await fs.readFile(settingsFile, 'utf8')).meetingTemplate, null);
        const reloadTemplate = new Promise(resolve => window.webContents.once('did-finish-load', resolve));
        window.webContents.reload();
        await reloadTemplate;
        await window.webContents.executeJavaScript(`(async () => {
          const waitFor = async test => {
            for (let i = 0; i < 200; i++) {
              const value = test();
              if (value) return value;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Custom template export timed out');
          };
          await waitFor(() => document.querySelector('#app')?.dataset.modulesLoaded === 'true');
          document.querySelector('[data-view="meetings"]').click();
          await waitFor(() => document.querySelector('[data-action="select"]'));
          document.querySelector('[data-action="select"]').click();
          await waitFor(() => document.querySelector('[data-action="export"]'));
          document.querySelector('[data-action="export"]').click();
          await waitFor(() => document.querySelector('.notice')?.textContent.includes('PDF gespeichert'));
        })()`);
        assert.match(pdfTitles.at(-1), /^Aktualisiert Beispiel:/);
        assert.equal(pdfColors.at(-1), 'rgb(10, 20, 30)');
        await fs.unlink(templateFile);
        await window.webContents.executeJavaScript(`(async () => {
          document.querySelector('[data-action="export"]').click();
          for (let i = 0; i < 200; i++) {
            if (!document.body.inert && document.querySelector('.notice')?.textContent.includes('PDF gespeichert')) return;
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          throw new Error('Export should not depend on the imported source file');
        })()`);
        assert.match(pdfTitles.at(-1), /^Aktualisiert Beispiel:/);
        await window.webContents.executeJavaScript(`(async () => {
          const waitFor = async test => {
            for (let i = 0; i < 200; i++) {
              const value = test();
              if (value) return value;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Meeting template reset timed out');
          };
          document.querySelector('[data-view="settings"]').click();
          await waitFor(() => document.querySelector('[data-settings-tab="meetings"]'));
          document.querySelector('[data-settings-tab="meetings"]').click();
          await waitFor(() => document.querySelector('[data-action="reset-meeting-template"]'));
          window.confirmAction = () => true;
          document.querySelector('[data-action="reset-meeting-template"]').click();
          await waitFor(() => document.querySelector('[data-meeting-template]')?.textContent.includes('Standardvorlage'));
          document.querySelector('[data-view="meetings"]').click();
          await waitFor(() => document.querySelector('[data-action="select"]'));
          document.querySelector('[data-action="select"]').click();
          await waitFor(() => document.querySelector('[data-action="export"]'));
          document.querySelector('[data-action="export"]').click();
          await waitFor(() => document.querySelector('.notice')?.textContent.includes('PDF gespeichert'));
        })()`);
        assert.equal(JSON.parse(await fs.readFile(settingsFile, 'utf8')).meetingTemplate, null);
        assert.match(pdfTitles.at(-1), /^Beispiel:/);
        for (const module of ['members', 'letters', 'invoices']) {
          assert.ok((await fs.stat(path.join(data, module))).isDirectory());
        }
        const { protocolHtml } = require('../src/main/protocol');
        const defaultCss = await fs.readFile(path.join(__dirname, '../src/shared/document.css'), 'utf8');
        const layoutMeeting = {
          title: 'Layouttest', date: '', attendance: [
            ...['Alex', 'Sam', 'Kim', 'Jo', 'Max', 'Mia'].map(name => ({ name, status: 'attending' })),
            { name: 'Lisa', status: 'excused' }
          ],
          points: ['discussion', 'decision', 'info'].map((type, i) => ({
            type, headline: 'LangeÜberschrift'.repeat(12), details: 'Details', tasks: [],
            ...(i === 1 ? { vote: { result: 'accepted', yes: 5, no: 1, abstain: 0 } } : {})
          }))
        };
        const layoutWindow = new BrowserWindow({ show: false, width: 650, height: 800, webPreferences: { sandbox: true } });
        try {
          await layoutWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(protocolHtml(layoutMeeting, defaultCss))}`);
          const pills = await layoutWindow.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.point-heading'), heading => {
            const title = heading.querySelector('h3');
            const pill = heading.querySelector('.type');
            const titleRect = title.getBoundingClientRect();
            const pillRect = pill.getBoundingClientRect();
            const headingRect = heading.getBoundingClientRect();
            const style = getComputedStyle(pill);
            return { text: pill.textContent, color: style.backgroundColor, radius: style.borderTopLeftRadius,
              titleRight: titleRect.right, pillLeft: pillRect.left, pillRight: pillRect.right,
              headingRight: headingRect.right, pillTop: pillRect.top, headingTop: headingRect.top };
          })`);
          assert.deepEqual(pills.map(pill => pill.text), ['Diskussion', 'Entscheidung', 'Information']);
          assert.equal(new Set(pills.map(pill => pill.color)).size, 3);
          for (const pill of pills) {
            assert.notEqual(pill.color, 'rgba(0, 0, 0, 0)');
            assert.ok(parseFloat(pill.radius) > 0);
            assert.ok(pill.titleRight <= pill.pillLeft && Math.abs(pill.pillRight - pill.headingRight) < 1);
            assert.ok(Math.abs(pill.pillTop - pill.headingTop) < 1);
          }
          const attendanceLayout = await layoutWindow.webContents.executeJavaScript(`(() => {
            const groups = [...document.querySelectorAll('.attendance-group')];
            const first = groups[0];
            const lineHeight = parseFloat(getComputedStyle(first).lineHeight);
            return { text: groups.map(group => group.textContent), height: first.getBoundingClientRect().height, lineHeight };
          })()`);
          assert.deepEqual(attendanceLayout.text, [
            'Anwesend: Alex, Sam, Kim, Jo, Max, Mia',
            'Entschuldigt abwesend: Lisa'
          ]);
          assert.ok(attendanceLayout.height <= attendanceLayout.lineHeight * 1.1, 'Multiple participants should fit on one line');
          const voteStyles = await layoutWindow.webContents.executeJavaScript(`(() => {
            const badge = document.querySelector('.vote-badge');
            const result = {};
            for (const type of ['accepted', 'unanimous_accepted', 'rejected', 'unanimous_rejected', 'other']) {
              badge.dataset.result = type;
              const style = getComputedStyle(badge);
              result[type] = { background: style.backgroundColor, radius: style.borderTopLeftRadius };
            }
            badge.dataset.result = 'accepted';
            return result;
          })()`);
          assert.equal(voteStyles.unanimous_accepted.background, 'rgb(217, 243, 227)');
          assert.equal(voteStyles.unanimous_rejected.background, 'rgb(253, 225, 225)');
          assert.equal(voteStyles.accepted.background, 'rgb(255, 240, 207)');
          assert.equal(voteStyles.rejected.background, voteStyles.accepted.background);
          assert.equal(voteStyles.other.background, 'rgb(255, 240, 207)');
          assert.ok(parseFloat(voteStyles.accepted.radius) > 0);
          const logo = await layoutWindow.webContents.executeJavaScript(`(async () => {
            const page = [...document.styleSheets].flatMap(sheet => [...sheet.cssRules])
              .find(rule => rule.cssRules && [...rule.cssRules].some(child =>
                child.cssText.startsWith('@top-right') && child.style.backgroundImage !== ''));
            const rule = [...page.cssRules].find(child => child.cssText.startsWith('@top-right'));
            const background = rule.style.backgroundImage;
            const url = background.slice(4, -1).replace(/^["']|["']$/g, '');
            const image = new Image();
            image.src = url;
            await image.decode();
            return { width: image.naturalWidth, height: image.naturalHeight, background };
          })()`);
          assert.ok(logo.width > 0 && logo.height > 0);
          assert.match(logo.background, /data:image\/svg\+xml/);
          const layoutPdf = await layoutWindow.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true });
          assert.equal(layoutPdf.subarray(0, 5).toString(), '%PDF-');
        } finally {
          layoutWindow.destroy();
        }
        await window.webContents.executeJavaScript(`(async () => {
          const waitFor = async test => {
            for (let i = 0; i < 200; i++) {
              const value = test();
              if (value) return value;
              if (document.querySelector('.notice.error')) throw new Error(document.querySelector('.notice.error').textContent);
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Letter settings timed out');
          };
          document.querySelector('[data-view="settings"]').click();
          await waitFor(() => document.querySelector('[data-settings-tab="letters"]'));
          document.querySelector('[data-settings-tab="letters"]').click();
          await waitFor(() => document.querySelector('[data-action="choose-signature"]'));
          document.querySelector('[data-action="choose-signature"]').click();
          await waitFor(() => document.querySelectorAll('[data-action="remove-signature"]').length === 1);
        })()`);
        selectedSignature = signatureSvg;
        await focusSmokeWindow(window);
        await window.webContents.executeJavaScript(`(async () => {
          const waitFor = async test => {
            for (let i = 0; i < 200; i++) {
              if (test()) return;
              if (document.querySelector('.notice.error')) throw new Error(document.querySelector('.notice.error').textContent);
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Letter setup timed out');
          };
          document.querySelector('[data-action="choose-signature"]').click();
          await waitFor(() => document.querySelectorAll('[data-action="remove-signature"]').length === 2);
          document.querySelector('[data-action="add-letter-placeholder"]').click();
          await waitFor(() => document.querySelector('[data-letter-placeholder-key="0"]'));
          const placeholderKey = document.querySelector('[data-letter-placeholder-key="0"]');
          const placeholderValue = document.querySelector('[data-letter-placeholder-value="0"]');
          placeholderKey.value = 'club_name';
          placeholderKey.dispatchEvent(new Event('input', { bubbles: true }));
          placeholderValue.value = 'Verein <Beispiel>';
          placeholderValue.dispatchEvent(new Event('input', { bubbles: true }));
          document.querySelector('[data-action="save-letter-placeholders"]').click();
          await waitFor(() => document.querySelector('.notice')?.textContent === 'Benutzerdefinierte Briefplatzhalter gespeichert.');
          document.querySelector('[data-action="copy-letter-placeholder"]').click();
          await waitFor(() => document.querySelector('.notice')?.textContent === 'Platzhalter {{club_name}} kopiert.');
          document.querySelector('[data-action="choose-letter-template"]').click();
          await waitFor(() => document.querySelector('[data-action="reset-letter-template"]'));
          document.querySelector('[data-view="letters"]').click();
          await waitFor(() => document.querySelector('[data-action="new-letter"]'));
          document.querySelector('[data-action="new-letter"]').click();
          await waitFor(() => document.querySelector('[data-letter-field="title"]'));
          if (!document.querySelector('[data-letter-address]').hidden) throw new Error('Address fields should initially be hidden');
          const title = document.querySelector('[data-letter-field="title"]');
          title.value = 'Testbrief';
          title.dispatchEvent(new Event('input', { bubbles: true }));
          const confirm = window.confirmAction;
          window.confirmAction = () => false;
          try {
            document.querySelector('[data-view="manual"]').click();
            await waitFor(() => !document.body.inert);
            if (document.querySelector('[data-letter-field="title"]')?.value !== 'Testbrief' ||
                !document.querySelector('.status').textContent.includes('Ungespeicherte')) throw new Error('Manual navigation must honor unsaved changes');
          } finally {
            window.confirmAction = confirm;
          }
          const editor = document.querySelector('[data-letter-editor] .cm-content');
          editor.focus();
          document.execCommand('insertText', false, '**Briefinhalt** {{club_name}}');
          await waitFor(() => editor.textContent.includes('Briefinhalt'));
          document.querySelector('[data-action="save-letter"]').click();
          await waitFor(() => document.querySelector('.notice')?.textContent === 'Brief gespeichert.');
          document.querySelector('[data-action="export-letter"]').click();
          await waitFor(() => document.querySelector('.notice')?.textContent.includes('PDF gespeichert'));
          const previewButton = document.querySelector('[data-action="toggle-letter-preview"]');
          if (!previewButton?.querySelector('svg') || previewButton.getAttribute('aria-label') !== 'PDF-Vorschau öffnen') {
            throw new Error('Letter PDF preview should use an accessible icon button');
          }
          if (!document.querySelector('[data-action="open-letter-pdf"]')) {
            throw new Error('The saved PDF open action should remain available');
          }
          previewButton.click();
          await waitFor(() => document.querySelector('.preview-pane iframe'));
          const previewUrl = document.querySelector('.preview-pane iframe').src;
          if (!previewUrl.startsWith('blob:') ||
              document.querySelector('[data-action="toggle-letter-preview"]').getAttribute('aria-pressed') !== 'true') {
            throw new Error('Saved letter PDF preview did not open');
          }
          const updatedEditor = document.querySelector('[data-letter-editor] .cm-content');
          updatedEditor.focus();
          document.execCommand('insertText', false, ' aktualisiert');
          await waitFor(() => document.querySelector('[data-letter-editor] .cm-content').textContent.includes('aktualisiert'));
          document.querySelector('[data-action="save-letter"]').click();
          await waitFor(() => document.querySelector('.notice')?.textContent === 'Brief gespeichert.');
          document.querySelector('[data-action="export-letter"]').click();
          await waitFor(() => document.querySelector('.notice')?.textContent.includes('PDF gespeichert'));
          if (document.querySelector('.preview-pane iframe').src !== previewUrl) {
            throw new Error('An open letter preview should retain its loaded PDF snapshot after re-export');
          }
          document.querySelector('[data-action="close-preview"]').click();
          await waitFor(() => !document.querySelector('.preview-pane'));
        })()`);
        assert.match(pdfDocuments.at(-1), /Briefvorlage Testbrief/);
        assert.match(pdfDocuments.at(-1), /<p>Verein &lt;Beispiel&gt;<\/p>/);
        assert.match(pdfDocuments.at(-1), /<strong>Briefinhalt<\/strong> Verein &lt;Beispiel&gt;/);
        assert.match(pdfDocuments.at(-1), /aktualisiert/);
        assert.doesNotMatch(pdfDocuments.at(-1), /class="letter-address"|class="letter-signature"/);
        const reloadLetters = new Promise(resolve => window.webContents.once('did-finish-load', resolve));
        window.webContents.reload();
        await reloadLetters;
        await window.webContents.executeJavaScript(`(async () => {
          const waitFor = async test => {
            for (let i = 0; i < 200; i++) {
              if (test()) return;
              if (document.querySelector('.notice.error')) throw new Error(document.querySelector('.notice.error').textContent);
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Letter reload timed out');
          };
          await waitFor(() => document.querySelector('#app')?.dataset.modulesLoaded === 'true');
          document.querySelector('[data-view="letters"]').click();
          await waitFor(() => document.querySelector('[data-action="select-letter"]'));
          document.querySelector('[data-action="select-letter"]').click();
          await waitFor(() => document.querySelector('[data-letter-field="title"]')?.value === 'Testbrief');
          const addressToggle = document.querySelector('[data-letter-field="includeAddress"]');
          addressToggle.click();
          const addressFields = document.querySelector('[data-letter-address]');
          if (addressFields.hidden) throw new Error('Address fields did not open');
          for (const [field, value] of Object.entries({ company: 'Beispielfirma', name: 'Alex Beispiel', street: 'Hauptstraße 1', postalCode: '01234', city: 'Musterstadt' })) {
            const input = document.querySelector('[data-letter-address-field="' + field + '"]');
            input.value = value;
            input.dispatchEvent(new Event('input', { bubbles: true }));
          }
          addressToggle.click();
          if (!addressFields.hidden) throw new Error('Address fields did not hide');
          addressToggle.click();
          if (addressFields.hidden || document.querySelector('[data-letter-address-field="postalCode"]').value !== '01234') throw new Error('Address fields were not restored');
          const letterSearch = document.querySelector('[data-list-search="letters"]');
          const searchLetters = value => {
            letterSearch.value = value;
            letterSearch.dispatchEvent(new Event('input', { bubbles: true }));
          };
          searchLetters('TESTBRIEF');
          if (document.querySelectorAll('[data-list-results] [data-action="select-letter"]').length !== 1) throw new Error('Letter title search failed');
          searchLetters('nicht vorhanden');
          if (!document.querySelector('[data-list-results]').textContent.includes('Keine Briefe entsprechen der Suche.')) throw new Error('Letter no-results message missing');
          if (document.querySelector('[data-letter-address]') !== addressFields ||
              document.querySelector('[data-letter-address-field="postalCode"]').value !== '01234' ||
              !document.querySelector('.status').textContent.includes('Ungespeicherte')) throw new Error('Letter search changed the dirty editor');
          const letterDate = document.querySelector('[data-letter-field="date"]').value.split('-').reverse().join('.');
          searchLetters(letterDate);
          if (!document.querySelector('[data-list-results] [data-action="select-letter"]')) throw new Error('Letter formatted date search failed');
          searchLetters('');
          if (!document.querySelector('[data-list-results] .selected')) throw new Error('Letter selection lost after clearing search');
          for (const checkbox of document.querySelectorAll('[data-letter-signature]')) checkbox.click();
          if (document.querySelectorAll('[data-letter-signature]:checked').length !== 2) throw new Error('Multiple signatures not selected');
          document.querySelector('[data-action="save-letter"]').click();
          await waitFor(() => document.querySelector('.notice')?.textContent === 'Brief gespeichert.');
          document.querySelector('[data-action="export-letter"]').click();
          await waitFor(() => document.querySelector('.notice')?.textContent.includes('PDF gespeichert'));
        })()`);
        assert.match(pdfDocuments.at(-1), /Beispielfirma<br>Alex Beispiel<br>Hauptstraße 1<br>01234 Musterstadt/);
        assert.equal((pdfDocuments.at(-1).match(/class="letter-signature"/g) || []).length, 2);
        const letterFiles = (await fs.readdir(path.join(data, 'letters'))).filter(name => name.endsWith('.json'));
        assert.equal(letterFiles.length, 1);
        const savedLetter = JSON.parse(await fs.readFile(path.join(data, 'letters', letterFiles[0]), 'utf8')).letter;
        assert.deepEqual(savedLetter.address, { company: 'Beispielfirma', name: 'Alex Beispiel', street: 'Hauptstraße 1', postalCode: '01234', city: 'Musterstadt' });
        assert.equal(savedLetter.signatures.length, 2);
        assert.equal((await fs.readFile(path.join(data, 'letters', 'pdf', `${savedLetter.id}.pdf`))).subarray(0, 5).toString(), '%PDF-');
        const localLetterSettings = await window.webContents.executeJavaScript('window.club.getLetterSettings()');
        assert.equal(localLetterSettings.template, customizationLetterTemplate);
        assert.equal(await fs.readFile(customizationLetterTemplate, 'utf8'),
          '<main class="letter"><h1>Briefvorlage {{title}}</h1><p>{{club_name}}</p>{{date}}{{address}}{{content}}{{signatures}}</main>');
        assert.deepEqual(localLetterSettings.placeholders, [{ key: 'club_name', value: 'Verein <Beispiel>' }]);
        assert.equal(localLetterSettings.signatures.length, 2);
        assert.ok(localLetterSettings.signatures.every(item => item.path.startsWith(path.join(data, 'customizations', 'signatures'))));
        const localSvgSignature = localLetterSettings.signatures.find(item => item.path.endsWith('.svg'));
        assert.ok(localSvgSignature);
        await fs.unlink(signatureSvg);
        await window.webContents.executeJavaScript(`(async () => {
          document.querySelector('[data-action="export-letter"]').click();
          for (let i = 0; i < 200; i++) {
            if (!document.body.inert && document.querySelector('.notice')?.textContent.includes('PDF gespeichert')) return;
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          throw new Error('Imported signature must not depend on its source path');
        })()`);
        await fs.unlink(localSvgSignature.path);
        await window.webContents.executeJavaScript(`(async () => {
          document.querySelector('[data-action="export-letter"]').click();
          for (let i = 0; i < 200; i++) {
            if (document.querySelector('.notice.error')?.textContent.includes('Unterschrift')) return;
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          throw new Error('Missing signature error not shown');
        })()`);
        openError = '';
        await window.webContents.executeJavaScript(`(async () => {
          const waitFor = async test => {
            for (let i = 0; i < 200; i++) {
              if (test()) return;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Letter reset and shared CSS timed out');
          };
          const signatures = [...document.querySelectorAll('[data-letter-signature]')];
          signatures[1].click();
          document.querySelector('[data-action="save-letter"]').click();
          await waitFor(() => document.querySelector('.notice')?.textContent === 'Brief gespeichert.');
          document.querySelector('[data-action="open-letter-pdf"]').click();
          await waitFor(() => !document.body.inert);
          document.querySelector('[data-view="settings"]').click();
          await waitFor(() => document.querySelector('[data-settings-tab="letters"]'));
          document.querySelector('[data-settings-tab="letters"]').click();
          await waitFor(() => document.querySelector('[data-action="reset-letter-template"]'));
          window.confirmAction = () => true;
          document.querySelector('[data-action="reset-letter-template"]').click();
          await waitFor(() => document.querySelector('[data-letter-template]')?.textContent.includes('Standardvorlage'));
          document.querySelector('[data-settings-tab="general"]').click();
          await waitFor(() => document.querySelector('[data-action="choose-protocol-css"]'));
          document.querySelector('[data-action="choose-protocol-css"]').click();
          await waitFor(() => document.querySelector('[data-action="reset-protocol-css"]'));
          document.querySelector('[data-view="letters"]').click();
          await waitFor(() => document.querySelector('[data-action="select-letter"]'));
          document.querySelector('[data-action="select-letter"]').click();
          await waitFor(() => document.querySelector('[data-action="export-letter"]'));
          for (const [field, value] of Object.entries({ company: 'Beispielfirma', name: 'Alex Beispiel', street: 'Hauptstraße 1', postalCode: '01234', city: 'Musterstadt' })) {
            if (document.querySelector('[data-letter-address-field="' + field + '"]')?.value !== value) throw new Error('Address field not restored: ' + field);
          }
          document.querySelector('[data-action="export-letter"]').click();
          await waitFor(() => document.querySelector('.notice')?.textContent.includes('PDF gespeichert'));
        })()`);
        assert.match(openedPaths.at(-1), new RegExp(`${savedLetter.id}\\.pdf$`));
        assert.match(pdfDocuments.at(-1), /<h1>Testbrief<\/h1>/);
        assert.match(pdfDocuments.at(-1), /Alex Beispiel/);
        assert.equal((pdfDocuments.at(-1).match(/class="letter-signature"/g) || []).length, 1);
        assert.equal(pdfColors.at(-1), 'rgb(10, 20, 30)');
        const finalSettings = JSON.parse(await fs.readFile(settingsFile, 'utf8'));
        assert.equal(finalSettings.letterTemplate, null);
        assert.equal(finalSettings.signatures, undefined);
        const signatureManifest = JSON.parse(await fs.readFile(path.join(customizationDirectory, 'signatures', 'manifest.json'), 'utf8'));
        assert.equal(signatureManifest.signatures.length, 2);
        selectedDataFolder = secondData;
        selectedCssFile = secondCssFile;
        await fs.writeFile(secondCssFile, 'body { color: rgb(1, 2, 3); }');
        const secondFolderMeeting = {
          id: randomUUID(), title: 'Verein B', date: '', attendance: [], points: []
        };
        await window.webContents.executeJavaScript(`(async () => {
          const waitFor = async test => {
            for (let i = 0; i < 200; i++) {
              const value = await test();
              if (value) return value;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Timed out waiting for data-folder UI');
          };
          const waitForActiveFolder = folderPath => waitFor(async () =>
            await window.club.getFolder() === folderPath &&
            document.querySelector('[data-folder-switcher]')?.value === folderPath &&
            !document.querySelector('.folder-switch-dialog'));
          const click = async selector => {
            const element = await waitFor(() => !document.body.inert && document.querySelector(selector));
            element.click();
          };
          await click('[data-view="settings"]');
          await click('[data-action="choose-folder"]');
          const secondPath = ${JSON.stringify(secondData)};
          await waitFor(() => document.querySelector('[data-folder-switcher]')?.value === secondPath);
          const switcher = document.querySelector('[data-folder-switcher]');
          const folders = await window.club.getFolders();
          if (folders.dataFolders.length !== 2 || folders.activeFolder !== secondPath) {
            throw new Error('The second folder was not registered and activated');
          }
          const option = [...switcher.options].find(item => item.value === secondPath);
          if (!option || option.textContent !== 'second-club' || option.title !== secondPath) {
            throw new Error('The switcher should show the folder name and full path');
          }
          if (JSON.stringify(await window.club.getModules()) !== JSON.stringify({ meetings: true, members: false, invoices: false, letters: false })) {
            throw new Error('A new folder must start with Meetings only');
          }
          const nameInput = await waitFor(() => document.querySelector('[data-folder-name]'));
          nameInput.value = 'Verein B';
          nameInput.dispatchEvent(new Event('input', { bubbles: true }));
          await click('[data-action="rename-folder"]');
          await waitFor(() => [...document.querySelector('[data-folder-switcher]').options]
            .some(item => item.value === secondPath && item.textContent === 'Verein B'));
          if ((await window.club.listMeetings()).length || (await window.club.listLetters()).length) {
            throw new Error('The new data folder should not show another folder\\'s records');
          }
          document.querySelector('[data-settings-tab="general"]').click();
          await click('[data-action="choose-protocol-css"]');
          await waitFor(async () => await window.club.getProtocolCss() === ${JSON.stringify(path.join(secondData, 'customizations', 'pdf.css'))});
          if (await window.club.getMeetingTemplate() !== null ||
              (await window.club.getLetterSettings()).template !== null) {
            throw new Error('The second folder must keep its own missing-template defaults');
          }
          const secondMeeting = ${JSON.stringify(secondFolderMeeting)};
          const secondRevision = await window.club.saveMeeting(secondMeeting, null);
          await window.club.exportMeeting(secondMeeting, secondRevision, false);
          await click('[data-settings-tab="members"]');
          await waitFor(() => document.querySelector('[data-module-toggle="members"]'));
          if (!document.querySelector('main').textContent.includes('Verein B')) throw new Error('The module controls must identify the active folder');
          let toggle = document.querySelector('[data-module-toggle="members"]');
          toggle.checked = true;
          toggle.dispatchEvent(new Event('change', { bubbles: true }));
          await waitFor(async () => !document.body.inert && (await window.club.getModules()).members);
          await click('[data-settings-tab="meetings"]');
          await waitFor(() => document.querySelector('[data-module-toggle="meetings"]'));
          toggle = document.querySelector('[data-module-toggle="meetings"]');
          toggle.checked = false;
          toggle.dispatchEvent(new Event('change', { bubbles: true }));
          await waitFor(async () => !document.body.inert && !(await window.club.getModules()).meetings);
          const firstPath = ${JSON.stringify(data)};
          const currentSwitcher = document.querySelector('[data-folder-switcher]');
          currentSwitcher.value = firstPath;
          currentSwitcher.dispatchEvent(new Event('change', { bubbles: true }));
          for (let i = 0; i < 200; i++) {
            if (await window.club.getFolder() === firstPath && !document.body.inert) break;
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          if (await window.club.getFolder() !== firstPath ||
              !(await window.club.listMeetings()).length || !(await window.club.listLetters()).length) {
            throw new Error('Switching back should restore the first folder and its records');
          }
          if (await window.club.getProtocolCss() !== ${JSON.stringify(customizationCss)}) {
            throw new Error('Switching folders should restore the first folder\\'s PDF stylesheet');
          }
          const firstRecord = (await window.club.listMeetings())[0];
          await window.club.exportMeeting(firstRecord.meeting, firstRecord.revision, false);
          const firstOption = [...document.querySelector('[data-folder-switcher]').options]
            .find(item => item.value === firstPath);
          if (firstOption.textContent !== 'data') throw new Error('The first folder display name changed unexpectedly');
          if (!(await window.club.getModules()).letters || !(await window.club.getModules()).meetings) {
            throw new Error('First folder selection must remain independent');
          }
          await click('[data-view="meetings"]');
          await waitFor(() => document.querySelector('[data-view="meetings"].active'));
          let selector = document.querySelector('[data-folder-switcher]');
          selector.value = secondPath;
          selector.dispatchEvent(new Event('change', { bubbles: true }));
          await waitFor(() => document.querySelector('[data-view="members"].active'));
          if (!document.querySelector('[data-module-nav="meetings"]').hidden) throw new Error('Destination selection must control navigation');
          await click('[data-view="tasks"]');
          await waitFor(() => document.querySelector('.notice.error'));
          if (!document.querySelector('[data-view="members"].active')) throw new Error('Disabled meeting subviews must reject navigation');
          selector = document.querySelector('[data-folder-switcher]');
          selector.value = firstPath;
          selector.dispatchEvent(new Event('change', { bubbles: true }));
          await waitFor(() => document.querySelector('[data-view="members"].active') &&
            !document.querySelector('[data-module-nav="meetings"]').hidden &&
            document.querySelector('[data-folder-switcher]')?.value === firstPath);
          const firstMeeting = (await window.club.listMeetings())[0]?.meeting;
          if (!firstMeeting) throw new Error('The first folder should contain a saved meeting for switch confirmation tests');
          const selectMeeting = async () => {
            await click('[data-view="meetings"]');
            const button = await waitFor(() => [...document.querySelectorAll('[data-action="select"]')]
              .find(item => item.dataset.id === firstMeeting.id));
            button.click();
            return waitFor(() => document.querySelector('[data-field="title"]'));
          };
          const chooseFolder = async (folderPath, choice) => {
            const selector = document.querySelector('[data-folder-switcher]');
            selector.value = folderPath;
            selector.dispatchEvent(new Event('change', { bubbles: true }));
            const dialog = await waitFor(() => document.querySelector('.folder-switch-dialog'));
            dialog.querySelector('[value="' + choice + '"]').click();
          };
          const titleInput = await selectMeeting();
          const originalTitle = titleInput.value;
          const unsavedTitle = originalTitle + ' – ungespeichert';
          titleInput.value = unsavedTitle;
          titleInput.dispatchEvent(new Event('input', { bubbles: true }));
          await chooseFolder(secondPath, 'cancel');
          await waitFor(() => !document.querySelector('.folder-switch-dialog') &&
            document.querySelector('[data-folder-switcher]')?.value === firstPath);
          if (await window.club.getFolder() !== firstPath ||
              document.querySelector('[data-field="title"]')?.value !== unsavedTitle) {
            throw new Error('Canceling a folder switch must preserve the current folder and draft');
          }
          document.querySelector('[data-field="title"]').value = '';
          document.querySelector('[data-field="title"]').dispatchEvent(new Event('input', { bubbles: true }));
          await chooseFolder(secondPath, 'save');
          await waitFor(() => !document.querySelector('.folder-switch-dialog') && document.querySelector('.notice.error'));
          if (await window.club.getFolder() !== firstPath ||
              document.querySelector('[data-field="title"]')?.value !== '' ||
              !document.querySelector('.status')?.textContent.includes('Ungespeicherte Änderungen')) {
            throw new Error('A failed save must leave the active folder and draft unchanged');
          }
          const discardedTitle = originalTitle + ' – verworfen';
          const invalidTitle = document.querySelector('[data-field="title"]');
          invalidTitle.value = discardedTitle;
          invalidTitle.dispatchEvent(new Event('input', { bubbles: true }));
          await chooseFolder(secondPath, 'discard');
          await waitForActiveFolder(secondPath);
          const secondSwitcher = document.querySelector('[data-folder-switcher]');
          secondSwitcher.value = firstPath;
          secondSwitcher.dispatchEvent(new Event('change', { bubbles: true }));
          await waitForActiveFolder(firstPath);
          const unchangedMeeting = (await window.club.listMeetings()).find(item => item.meeting.id === firstMeeting.id);
          if (unchangedMeeting.meeting.title !== originalTitle) throw new Error('Discarding a draft must not save it');
          const editableMeeting = await selectMeeting();
          const savedTitle = originalTitle + ' – gespeichert';
          editableMeeting.value = savedTitle;
          editableMeeting.dispatchEvent(new Event('input', { bubbles: true }));
          await chooseFolder(secondPath, 'save');
          await waitForActiveFolder(secondPath);
          const returnSwitcher = document.querySelector('[data-folder-switcher]');
          returnSwitcher.value = firstPath;
          returnSwitcher.dispatchEvent(new Event('change', { bubbles: true }));
          await waitForActiveFolder(firstPath);
          const savedMeeting = (await window.club.listMeetings()).find(item => item.meeting.id === firstMeeting.id);
          if (savedMeeting.meeting.title !== savedTitle) throw new Error('Saving a draft must complete before switching folders');
          await waitFor(() => !document.querySelector('[data-module-nav="meetings"]').hidden);
          await click('[data-view="meetings"]');
          await waitFor(() => document.querySelector('[data-view="meetings"].active'));
          selector = document.querySelector('[data-folder-switcher]');
          selector.value = secondPath;
          selector.dispatchEvent(new Event('change', { bubbles: true }));
          await waitFor(() => document.querySelector('[data-view="members"].active'));
          await click('[data-view="settings"]');
          await click('[data-settings-tab="members"]');
          toggle = await waitFor(() => document.querySelector('[data-module-toggle="members"]'));
          toggle.checked = false;
          toggle.dispatchEvent(new Event('change', { bubbles: true }));
          await waitFor(async () => !document.body.inert && !(await window.club.getModules()).members);
          selector = document.querySelector('[data-folder-switcher]');
          selector.value = firstPath;
          selector.dispatchEvent(new Event('change', { bubbles: true }));
          await waitFor(() => !document.querySelector('[data-module-nav="meetings"]').hidden);
          await click('[data-view="meetings"]');
          await waitFor(() => document.querySelector('[data-view="meetings"].active'));
          selector = document.querySelector('[data-folder-switcher]');
          selector.value = secondPath;
          selector.dispatchEvent(new Event('change', { bubbles: true }));
          await waitFor(() => document.querySelector('[data-view="settings"].active') &&
            document.querySelector('[data-module-nav="meetings"]').hidden);
          if (!document.querySelector('[data-view="manual"]') || !document.querySelector('[data-view="changelog"]')) {
            throw new Error('General navigation must remain available with an empty selection');
          }
          await click('[data-settings-tab="meetings"]');
          toggle = await waitFor(() => document.querySelector('[data-module-toggle="meetings"]'));
          toggle.checked = true;
          toggle.dispatchEvent(new Event('change', { bubbles: true }));
          await waitFor(async () => !document.body.inert && (await window.club.getModules()).meetings);
          await click('[data-view="meetings"]');
          await waitFor(() => [...document.querySelectorAll('[data-action="select"]')].some(item => item.dataset.id === secondMeeting.id));
          selector = document.querySelector('[data-folder-switcher]');
          selector.value = firstPath;
          selector.dispatchEvent(new Event('change', { bubbles: true }));
          await waitFor(() => !document.querySelector('[data-module-nav="meetings"]').hidden);
        })()`);
        const selectionBeforeDecision = await fs.readFile(path.join(data, 'clubmanager-modules.json'), 'utf8');
        await window.webContents.executeJavaScript(`(async () => {
          const waitFor = async test => {
            for (let i = 0; i < 200; i++) {
              const value = await test();
              if (value) return value;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Timed out in module draft protection');
          };
          const click = async selector => (await waitFor(() => !document.body.inert && document.querySelector(selector))).click();
          await click('[data-view="meetings"]');
          await click('[data-action="select"]');
          const title = await waitFor(() => document.querySelector('[data-field="title"]'));
          title.value = 'Entwurf bei Modulauswahl';
          title.dispatchEvent(new Event('input', { bubbles: true }));
          const confirm = window.confirmAction;
          window.confirmAction = () => false;
          await click('[data-view="settings"]');
          window.confirmAction = confirm;
          await click('[data-settings-tab="meetings"]');
          const toggle = await waitFor(() => document.querySelector('[data-module-toggle="meetings"]'));
          toggle.click();
          const dialog = await waitFor(() => document.querySelector('.folder-switch-dialog'));
          if (!document.querySelector('[data-module-toggle="meetings"]').checked ||
              !(await window.club.getModules()).meetings) throw new Error('Proposed selection must not be committed before the decision');
        })()`);
        assert.equal(await fs.readFile(path.join(data, 'clubmanager-modules.json'), 'utf8'), selectionBeforeDecision,
          'Opening the draft decision must not persist the proposed selection');
        await window.webContents.executeJavaScript(`(async () => {
          const waitFor = async test => {
            for (let i = 0; i < 200; i++) {
              const value = await test();
              if (value) return value;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Timed out cancelling the module change');
          };
          document.querySelector('.folder-switch-dialog [value="cancel"]').click();
          await waitFor(() => !document.querySelector('.folder-switch-dialog') && !document.body.inert);
          if (!document.querySelector('[data-module-toggle="meetings"]').checked ||
              !(await window.club.getModules()).meetings) throw new Error('Cancel must retain the selection');
          document.querySelector('[data-view="meetings"]').click();
          await waitFor(() => document.querySelector('[data-field="title"]')?.value === 'Entwurf bei Modulauswahl');
        })()`);
        assert.equal(await fs.readFile(path.join(data, 'clubmanager-modules.json'), 'utf8'), selectionBeforeDecision,
          'Cancel must leave the persisted selection untouched');
        await window.webContents.executeJavaScript(`(async () => {
          const waitFor = async test => {
            for (let i = 0; i < 200; i++) {
              const value = await test();
              if (value) return value;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Timed out in module draft protection');
          };
          const click = async selector => (await waitFor(() => !document.body.inert && document.querySelector(selector))).click();
          const firstFolder = ${JSON.stringify(data)};
          const originalMeeting = (await window.club.listMeetings())[0].meeting;
          const titleInput = document.querySelector('[data-field="title"]');
          titleInput.value = '';
          titleInput.dispatchEvent(new Event('input', { bubbles: true }));
          await click('[data-view="settings"]');
          await click('[data-settings-tab="meetings"]');
          document.querySelector('[data-module-toggle="meetings"]').click();
          (await waitFor(() => document.querySelector('.folder-switch-dialog'))).querySelector('[value="save"]').click();
          await waitFor(() => !document.body.inert && document.querySelector('.notice.error'));
          if (!document.querySelector('[data-module-toggle="meetings"]').checked ||
              !(await window.club.getModules()).meetings || await window.club.getFolder() !== firstFolder) {
            throw new Error('Failed meeting save must block the selection');
          }
          await click('[data-view="meetings"]');
          await waitFor(() => document.querySelector('[data-field="title"]'));
          if (document.querySelector('[data-field="title"]').value !== '' ||
              !document.querySelector('.status').textContent.includes('Ungespeicherte')) {
            throw new Error('Failed meeting save must retain the dirty editor');
          }
          const draft = document.querySelector('[data-field="title"]');
          draft.value = 'Nicht gespeicherter Sitzungsentwurf';
          draft.dispatchEvent(new Event('input', { bubbles: true }));
          await click('[data-view="settings"]');
          await click('[data-settings-tab="general"]');
          const confirmRemoval = window.confirmAction;
          window.confirmAction = () => true;
          const unregister = [...document.querySelectorAll('[data-action="unregister-folder"]')]
            .find(item => item.dataset.path === firstFolder);
          unregister.click();
          (await waitFor(() => document.querySelector('.folder-switch-dialog'))).querySelector('[value="cancel"]').click();
          await waitFor(() => !document.body.inert && !document.querySelector('.folder-switch-dialog'));
          window.confirmAction = confirmRemoval;
          if (await window.club.getFolder() !== firstFolder) throw new Error('Cancel must prevent unregistering the active draft folder');
          await click('[data-settings-tab="members"]');
          const membersBefore = (await window.club.getModules()).members;
          document.querySelector('[data-module-toggle="members"]').click();
          await waitFor(async () => !document.body.inert && (await window.club.getModules()).members !== membersBefore);
          if (document.querySelector('.folder-switch-dialog')) throw new Error('Unrelated module change must not prompt');
          document.querySelector('[data-module-toggle="members"]').click();
          await waitFor(async () => !document.body.inert && (await window.club.getModules()).members === membersBefore);
          await click('[data-view="meetings"]');
          await waitFor(() => document.querySelector('[data-field="title"]'));
          if (document.querySelector('[data-field="title"]')?.value !== 'Nicht gespeicherter Sitzungsentwurf') {
            throw new Error('Unrelated module change must preserve the draft');
          }
          await click('[data-view="settings"]');
          await click('[data-settings-tab="meetings"]');
          document.querySelector('[data-module-toggle="meetings"]').click();
          (await waitFor(() => document.querySelector('.folder-switch-dialog'))).querySelector('[value="discard"]').click();
          await waitFor(async () => !document.body.inert && !(await window.club.getModules()).meetings);
          if (!document.querySelector('[data-module-nav="meetings"]').hidden ||
              !document.querySelector('[data-view="settings"].active') ||
              (await window.club.listMeetings()).find(item => item.meeting.id === originalMeeting.id).meeting.title !== originalMeeting.title) {
            throw new Error('Discard must hide the module without saving the draft');
          }
          document.querySelector('[data-module-toggle="meetings"]').click();
          await waitFor(async () => !document.body.inert && (await window.club.getModules()).meetings);
          await click('[data-view="letters"]');
          await click('[data-action="select-letter"]');
          const letterTitle = await waitFor(() => document.querySelector('[data-letter-field="title"]'));
          letterTitle.value = 'Briefentwurf mit Konflikt';
          letterTitle.dispatchEvent(new Event('input', { bubbles: true }));
          const externalLetter = (await window.club.listLetters())[0];
          externalLetter.letter.title = 'Extern geänderter Brief';
          await window.club.saveLetter(externalLetter.letter, externalLetter.revision);
          await click('[data-view="settings"]');
          await click('[data-settings-tab="letters"]');
          document.querySelector('[data-module-toggle="letters"]').click();
          (await waitFor(() => document.querySelector('.folder-switch-dialog'))).querySelector('[value="save"]').click();
          await waitFor(() => !document.body.inert && document.querySelector('.notice.error'));
          if (!document.querySelector('[data-module-toggle="letters"]').checked ||
              !(await window.club.getModules()).letters) throw new Error('Conflicting letter save must retain selection');
          await click('[data-view="letters"]');
          await waitFor(() => document.querySelector('[data-letter-field="title"]'));
          if (document.querySelector('[data-letter-field="title"]').value !== 'Briefentwurf mit Konflikt' ||
              !document.querySelector('.status').textContent.includes('Ungespeicherte')) {
            throw new Error('Conflicting letter save must preserve the draft');
          }
          await click('[data-view="settings"]');
          await click('[data-settings-tab="letters"]');
          document.querySelector('[data-module-toggle="letters"]').click();
          (await waitFor(() => document.querySelector('.folder-switch-dialog'))).querySelector('[value="discard"]').click();
          await waitFor(async () => !document.body.inert && !(await window.club.getModules()).letters);
          if (!(await window.club.listLetters()).some(item => item.letter.title === 'Extern geänderter Brief')) {
            throw new Error('Discard must not overwrite the conflicting letter');
          }
          document.querySelector('[data-module-toggle="letters"]').click();
          await waitFor(async () => !document.body.inert && (await window.club.getModules()).letters);
          await click('[data-view="letters"]');
          await click('[data-action="select-letter"]');
          const freshLetterTitle = await waitFor(() => document.querySelector('[data-letter-field="title"]'));
          freshLetterTitle.value = 'Gespeicherter Brief trotz Modulfehler';
          freshLetterTitle.dispatchEvent(new Event('input', { bubbles: true }));
          await click('[data-view="settings"]');
          await click('[data-settings-tab="letters"]');
        })()`);
        const moduleFile = path.join(data, 'clubmanager-modules.json');
        const savedModuleFile = `${moduleFile}.fixture`;
        await fs.rename(moduleFile, savedModuleFile);
        try {
          await fs.mkdir(moduleFile);
          await window.webContents.executeJavaScript(`(async () => {
            const waitFor = async test => {
              for (let i = 0; i < 200; i++) {
                const value = await test();
                if (value) return value;
                await new Promise(resolve => setTimeout(resolve, 25));
              }
              throw new Error('Timed out waiting for module write failure');
            };
            document.querySelector('[data-module-toggle="letters"]').click();
            const dialog = await waitFor(() => document.querySelector('.folder-switch-dialog'));
            if (!document.querySelector('[data-module-toggle="letters"]').checked) throw new Error('Toggle changed before decision');
            dialog.querySelector('[value="save"]').click();
            await waitFor(() => !document.body.inert && document.querySelector('.notice.error'));
            if (!document.querySelector('[data-module-toggle="letters"]').checked ||
                !(await window.club.getModules()).letters ||
                await window.club.getFolder() !== ${JSON.stringify(data)} ||
                document.querySelector('[data-module-view="letters"]').hidden ||
                !document.querySelector('[data-view="settings"].active')) {
              throw new Error('Failed module write must retain selection and navigation');
            }
            if (!(await window.club.listLetters()).some(item => item.letter.title === 'Gespeicherter Brief trotz Modulfehler')) {
              throw new Error('Letter save must complete in the original folder before module write');
            }
            document.querySelector('[data-view="letters"]').click();
            await waitFor(() => document.querySelector('[data-letter-field="title"]'));
            if (document.querySelector('[data-letter-field="title"]').value !== 'Gespeicherter Brief trotz Modulfehler' ||
                document.querySelector('.status').textContent !== 'Gespeichert') {
              throw new Error('Successfully saved letter remains open and clean after module write failure');
            }
          })()`);
        } finally {
          await fs.rmdir(moduleFile);
          await fs.rename(savedModuleFile, moduleFile);
        }
        await window.webContents.executeJavaScript(`(async () => {
          const waitFor = async test => {
            for (let i = 0; i < 200; i++) {
              const value = await test();
              if (value) return value;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Timed out waiting for clean letter transition');
          };
          document.querySelector('[data-view="settings"]').click();
          await waitFor(() => !document.body.inert && document.querySelector('[data-module-toggle="letters"]'));
          document.querySelector('[data-module-toggle="letters"]').click();
          await waitFor(async () => !document.body.inert && !(await window.club.getModules()).letters);
          if (document.querySelector('.folder-switch-dialog') ||
              !document.querySelector('[data-module-view="letters"]').hidden ||
              !document.querySelector('[data-view="settings"].active')) throw new Error('Clean editor should transition without a prompt');
          document.querySelector('[data-module-toggle="letters"]').click();
          await waitFor(async () => !document.body.inert && (await window.club.getModules()).letters);
          document.querySelector('[data-view="meetings"]').click();
          await waitFor(() => !document.body.inert && document.querySelector('[data-action="select"]'));
          document.querySelector('[data-action="select"]').click();
          const title = await waitFor(() => document.querySelector('[data-field="title"]'));
          title.value = 'Sitzung vor Modulwechsel gespeichert';
          title.dispatchEvent(new Event('input', { bubbles: true }));
          document.querySelector('[data-view="settings"]').click();
          await waitFor(() => !document.body.inert && document.querySelector('[data-settings-tab="meetings"]'));
          document.querySelector('[data-settings-tab="meetings"]').click();
          await waitFor(() => !document.body.inert && document.querySelector('[data-module-toggle="meetings"]'));
          document.querySelector('[data-module-toggle="meetings"]').click();
          (await waitFor(() => document.querySelector('.folder-switch-dialog'))).querySelector('[value="save"]').click();
          await waitFor(async () => !document.body.inert && !(await window.club.getModules()).meetings);
          if (await window.club.getFolder() !== ${JSON.stringify(data)} ||
              !(await window.club.listMeetings()).some(item => item.meeting.title === 'Sitzung vor Modulwechsel gespeichert') ||
              !document.querySelector('[data-module-nav="meetings"]').hidden ||
              !document.querySelector('[data-view="settings"].active')) {
            throw new Error('Save must complete in the original folder before hiding Meetings');
          }
          document.querySelector('[data-module-toggle="meetings"]').click();
          await waitFor(async () => !document.body.inert && (await window.club.getModules()).meetings);
        })()`);
        assert.match(pdfDocuments.at(-2), /<h1>Verein B<\/h1>/);
        assert.equal(pdfColors.at(-2), 'rgb(1, 2, 3)');
        assert.match(pdfDocuments.at(-1), /<h1>Beispiel:/);
        assert.equal(pdfColors.at(-1), 'rgb(10, 20, 30)');
        const folderReloadFinished = new Promise(resolve => window.webContents.once('did-finish-load', resolve));
        window.webContents.reload();
        await folderReloadFinished;
        await window.webContents.executeJavaScript(`(async () => {
          for (let i = 0; i < 200 && document.querySelector('#app')?.dataset.modulesLoaded !== 'true'; i++) {
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          const folders = await window.club.getFolders();
          if (await window.club.getFolder() !== ${JSON.stringify(data)} ||
              document.querySelector('[data-folder-switcher]')?.value !== ${JSON.stringify(data)} ||
              folders.dataFolders.length !== 2 ||
              !folders.dataFolders.some(item => item.path === ${JSON.stringify(secondData)} && item.name === 'Verein B')) {
            throw new Error('The active folder and folder names must survive app reload');
          }
        })()`);
        const folderSettings = JSON.parse(await fs.readFile(settingsFile, 'utf8'));
        const secondFolderName = JSON.parse(await fs.readFile(path.join(secondData, 'clubmanager-folder.json'), 'utf8'));
        assert.equal(secondFolderName.name, 'Verein B', 'Renaming must update the name stored in the data folder');
        assert.deepEqual(folderSettings.dataFolders, [
          { path: data, name: 'data', available: true, moduleSettingsKnown: true },
          { path: secondData, name: 'Verein B', available: true, moduleSettingsKnown: true }
        ]);
        assert.equal(folderSettings.activeFolder, data);
        await calendarSmoke(window, calendarPort);
        const invoiceDownload = await invoiceDraftSmoke(window, calendarPort, feed => { invoiceCalendarFeed = feed; });
        assert.deepEqual(await fs.readFile(invoiceDownloadPath), invoiceDownload.pdf);
        assert.equal(invoiceSaveDialogOptions.defaultPath, `${invoiceDownload.number}.pdf`);
        await runFolderRecoverySmoke(window, 'invoice-restart-check', invoiceDownload.id, invoiceDownload.calendarInvoiceId);
        await calendarCacheSmoke(window, calendarPort, available => { calendarAvailable = available; });
        await calendarRetentionSmoke(window, calendarPort, mode => { retentionFeed = mode; });
        await previewSelectionSmoke(window);
        await runFolderRecoverySmoke(window);
        await runFolderRecoverySmoke(window, 'configuration');
        await runFolderRecoverySmoke(window, 'restart-setup');
        await runFolderRecoverySmoke(window, 'restart-check');
        await runFolderRecoverySmoke(window, 'restart-external');
        await runFolderRecoverySmoke(window, 'restart-missing');
        const deletionTestMeeting = {
          id: randomUUID(), title: 'Löschtest', date: '', attendance: [], points: []
        };
        await window.webContents.executeJavaScript(`(async () => {
          const meeting = ${JSON.stringify(deletionTestMeeting)};
          const waitFor = async test => {
            for (let i = 0; i < 200; i++) {
              const value = await test();
              if (value) return value;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Timed out waiting for meeting deletion');
          };
          await window.club.saveMeeting(meeting, null);
          const revision = (await window.club.listMeetings()).find(item => item.meeting.id === meeting.id).revision;
          await window.club.exportMeeting(meeting, revision, false);
          document.querySelector('[data-view="tasks"]').click();
          await waitFor(() => !document.body.inert && document.querySelector('main h1')?.textContent === 'Offene Aufgaben');
          document.querySelector('[data-view="meetings"]').click();
          const savedButton = await waitFor(() => document.querySelector('[data-action="select"][data-id="${deletionTestMeeting.id}"]'));
          savedButton.click();
          await waitFor(() => !document.body.inert && document.querySelector('[data-action="delete-meeting"]'));
          const originalConfirm = window.confirmAction;
          let confirmation = '';
          try {
            window.confirmAction = message => { confirmation = message; return false; };
            document.querySelector('[data-action="delete-meeting"]').click();
            await waitFor(() => !document.body.inert);
            if (!confirmation.includes('endgültig löschen') ||
                !(await window.club.listMeetings()).some(item => item.meeting.id === meeting.id)) {
              throw new Error('Canceling meeting deletion must preserve the saved meeting');
            }
            window.confirmAction = message => { confirmation = message; return true; };
            document.querySelector('[data-action="delete-meeting"]').click();
            await waitFor(() => !document.body.inert &&
              document.querySelector('[role="status"]')?.textContent.includes('Sitzung und gespeichertes PDF wurden gelöscht.'));
          } finally {
            window.confirmAction = originalConfirm;
          }
          if ((await window.club.listMeetings()).some(item => item.meeting.id === meeting.id)) {
            throw new Error('Confirmed meeting deletion must remove the saved meeting');
          }
        })()`);
        await assert.rejects(fs.access(path.join(data, 'meetings', `${deletionTestMeeting.id}.json`)), { code: 'ENOENT' });
        await assert.rejects(fs.access(path.join(data, 'meetings', 'protocols', `${deletionTestMeeting.id}.pdf`)), { code: 'ENOENT' });
        const preventQuit = event => event.preventDefault();
        app.on('before-quit', preventQuit);
        try {
          await window.webContents.executeJavaScript(`(async () => {
            const waitFor = async test => {
              for (let i = 0; i < 200; i++) {
                const value = await test();
                if (value) return value;
                await new Promise(resolve => setTimeout(resolve, 25));
              }
              throw new Error('Timed out preparing window-close smoke test');
            };
            document.querySelector('[data-action="new"]').click();
            await waitFor(() => !document.body.inert &&
              document.querySelector('.status')?.textContent.includes('Ungespeicherte Änderungen'));
          })()`);
          const waitForCloseConfirmation = async () => {
            for (let attempt = 0; attempt < 200; attempt++) {
              const details = await window.webContents.executeJavaScript(`(() => {
                const dialog = document.querySelector('[data-confirmation-dialog]');
                if (!dialog) return null;
                return {
                  message: dialog.querySelector('#confirmation-dialog-message')?.textContent,
                  action: dialog.querySelector('[data-confirmation-confirm]')?.textContent,
                  cancel: dialog.querySelector('[data-confirmation-cancel]')?.textContent
                };
              })()`);
              if (details) return details;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Timed out waiting for the localized close confirmation');
          };
          window.close();
          const cancelledClose = await waitForCloseConfirmation();
          assert.deepEqual(cancelledClose, {
            message: 'Ungespeicherte Änderungen verwerfen?',
            action: 'Verwerfen',
            cancel: 'Abbrechen'
          });
          await window.webContents.executeJavaScript(`document.querySelector('[data-confirmation-cancel]').click()`);
          await new Promise(resolve => setTimeout(resolve, 50));
          assert.equal(window.isDestroyed(), false, 'Canceling the close warning must keep the window open');
          assert.match(await window.webContents.executeJavaScript(`document.querySelector('.status')?.textContent || ''`),
            /Ungespeicherte Änderungen/);
          const closed = new Promise(resolve => window.once('closed', resolve));
          window.close();
          await waitForCloseConfirmation();
          await window.webContents.executeJavaScript(`document.querySelector('[data-confirmation-confirm]').click()`);
          await closed;
          assert.equal(window.isDestroyed(), true, 'Confirming the close warning must close the window');
        } finally {
          app.removeListener('before-quit', preventQuit);
        }
        console.log('Electron smoke test passed: folder switching, dirty-draft decisions, task filtering, conflict recovery, and PDF export.');
        clearTimeout(timeout);
        await new Promise(resolve => calendarServer.close(resolve));
        if (!window.isDestroyed()) window.destroy();
        app.exit(0);
      } catch (error) {
        console.error(error);
        clearTimeout(timeout);
        if (!window.isDestroyed()) window.destroy();
        app.exit(1);
      }
    });
  });
  require('../src/main/main');
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch(error => {
    console.error(error);
    app.exit(1);
  });
}

module.exports = { invoiceDraftSmoke, invoicePaymentSmoke };
