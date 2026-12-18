const { escapeHtml } = require('./protocol');
const { isDate } = require('../shared/dates');

const CLUB_TEXT_FIELDS = Object.freeze([
  'chair', 'deputyChair', 'treasurer',
  'clubPhone', 'clubFax', 'clubWebsite',
  'secondAccountLabel', 'secondIban',
  'registerEntry', 'taxNumber',
  'contactTitle', 'contactName', 'contactRole',
  'contactPhone', 'contactMobile', 'contactFax', 'contactEmail'
]);

const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

function formatLongDate(value) {
  if (!isDate(value)) return value;
  return `${Number(value.slice(8, 10))}. ${MONTHS[Number(value.slice(5, 7)) - 1]} ${value.slice(0, 4)}`;
}

function clubTextFields(source = {}) {
  return Object.fromEntries(CLUB_TEXT_FIELDS.map(field => [field, String(source[field] ?? '').trim()]));
}

// Combines the issuer identity with the optional club fields; issued invoices pass their frozen snapshot.
function clubDetails(settings = {}, issuer = null, club = null) {
  const details = issuer
    ? {
      name: issuer.name || '',
      street: issuer.address?.street || '',
      postalCode: issuer.address?.postalCode || '',
      city: issuer.address?.city || '',
      bankName: issuer.bankName || '',
      iban: issuer.iban || '',
      bic: issuer.bic || '',
      ...clubTextFields(club || {})
    }
    : {
      name: settings.issuerName || '',
      street: settings.issuerStreet || '',
      postalCode: settings.issuerPostalCode || '',
      city: settings.issuerCity || '',
      bankName: settings.bankName || '',
      iban: settings.iban || '',
      bic: settings.bic || '',
      ...clubTextFields(settings)
    };
  if (!issuer && !details.street && !details.postalCode && !details.city && settings.issuerAddress) {
    const lines = settings.issuerAddress.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    details.street = lines.slice(0, -1).join(', ');
    details.city = lines.at(-1) || '';
  }
  for (const key of Object.keys(details)) details[key] = String(details[key]).trim();
  return details;
}

const lines = items => items.filter(item => item && item.text)
  .map(({ text, className }) => `<div${className ? ` class="${className}"` : ''}>${text}</div>`).join('');
const cityLine = details => `${details.postalCode} ${details.city}`.trim();

function senderLineHtml(details) {
  const parts = [details.name, details.street, cityLine(details)].filter(Boolean);
  return parts.length ? `<div class="club-sender-line">${parts.map(part => `<span>${escapeHtml(part)}</span>`).join('')}</div>` : '';
}

function contactHtml(details) {
  const groups = [
    [
      { text: escapeHtml(details.contactTitle), className: 'club-contact-title' },
      { text: escapeHtml(details.contactName) },
      { text: escapeHtml(details.contactRole) }
    ],
    [
      { text: details.contactPhone && `Telefon: ${escapeHtml(details.contactPhone)}` },
      { text: details.contactMobile && `Mobil: ${escapeHtml(details.contactMobile)}` },
      { text: details.contactFax && `Fax: ${escapeHtml(details.contactFax)}` }
    ],
    [{ text: details.contactEmail && `E-Mail: ${escapeHtml(details.contactEmail)}` }]
  ].map(lines).filter(Boolean);
  return groups.length ? `<div class="club-contact">${groups.join('<div class="club-contact-gap"></div>')}</div>` : '';
}

function footerHtml(details) {
  const label = (name, value) => value && `<span class="club-footer-label">${name}:</span> ${escapeHtml(value)}`;
  const address = lines([
    { text: escapeHtml(details.name) },
    { text: escapeHtml([details.street, cityLine(details)].filter(Boolean).join(', ')) },
    { text: details.clubPhone && `Tel. ${escapeHtml(details.clubPhone)}` },
    { text: details.clubFax && `Fax ${escapeHtml(details.clubFax)}` },
    { text: details.clubWebsite && `<b>${escapeHtml(details.clubWebsite)}</b>` }
  ]);
  const bank = lines([
    { text: escapeHtml([details.bankName, details.bic && `BIC: ${details.bic}`].filter(Boolean).join(', ')) },
    { text: details.iban && `IBAN: ${escapeHtml(details.iban)}` },
    { text: details.secondIban && details.secondAccountLabel && `<b>${escapeHtml(details.secondAccountLabel)}</b>` },
    { text: details.secondIban && `IBAN: ${escapeHtml(details.secondIban)}` }
  ]);
  const people = lines([
    { text: label('1. Vorsitz', details.chair) },
    { text: label('2. Vorsitz', details.deputyChair) },
    { text: label('Kasse', details.treasurer) }
  ]);
  const legal = lines([
    { text: escapeHtml(details.registerEntry) },
    { text: details.taxNumber && `Steuernummer: ${escapeHtml(details.taxNumber)}` }
  ]);
  const columns = [
    address && `<div class="club-footer-column"><div class="club-footer-heading">Anschrift</div>${address}</div>`,
    bank && `<div class="club-footer-column"><div class="club-footer-heading">Bankverbindung</div>${bank}</div>`,
    (people || legal) && `<div class="club-footer-column">${people}${people && legal ? '<div class="club-footer-gap"></div>' : ''}${legal}</div>`
  ].filter(Boolean);
  return columns.length ? `<div class="club-footer">${columns.join('')}</div>` : '';
}

function clubBlocks(details) {
  return { sender_line: senderLineHtml(details), contact: contactHtml(details), club_footer: footerHtml(details) };
}

module.exports = { CLUB_TEXT_FIELDS, clubTextFields, clubDetails, clubBlocks, formatLongDate };
