# ClubManager architecture

This document describes the **current implementation**, not a specification for
future modules. Use it as a starting point for a new session, then verify the
relevant code before making changes. [PRODUCT_IDEAS.md](PRODUCT_IDEAS.md) tracks
product goals and unfinished ideas; [README.md](README.md) covers user setup,
usage, packaging and release credentials.

## Maintenance

When a change affects architecture, module boundaries, data formats, behavior,
security, build, testing or release workflows, update the affected sections in
this document in the same change. Remove or revise outdated statements rather
than keeping an append-only history. Do not document planned work as implemented.
The project-wide Copilot instruction in
[.github/copilot-instructions.md](.github/copilot-instructions.md) asks future
agents to read and maintain this document; human contributors should follow the
same rule. Instructions guide future work but cannot guarantee compliance by
every tool or contributor.

## Product and module boundaries

ClubManager is a local Electron desktop application with German user-facing
text. Meetings, single-recipient Letters, and invoice drafts with ZUGFeRD issuance
are implemented.
Members is a placeholder; Invoices also includes a read-only calendar and a
statistics view.
Separate data folders exist for each
module, but there is currently no cross-module data-sharing API, plugin system
or separate service. Modularity and intentional data-sharing interfaces are
future design goals, not existing guarantees.

The sidebar's app-icon button toggles an icon-only layout with native title tooltips;
the setting is persisted. Related module icons share a color. Sidebar Material
Icons are provided by a locally packaged font, with no network request.
The sidebar has a collapsible Meetings group with **Offene Aufgaben**,
**Entscheidungen**, **Alle TOPs** and **Statistiken**, and a collapsible Invoices
group with **Kalender** and **Statistiken**, plus Settings. Each module has a
Settings tab and can be disabled; only Meetings is enabled by default. A
disabled module and its navigation entries are hidden, and the renderer rejects
navigation into it. The Meetings and Invoices module buttons open their respective views
without changing subnavigation visibility. Separate chevron buttons toggle
the subnavigation without switching views or disturbing unsaved edits, even
in the icon-only sidebar. Handbuch, Settings and Versionsverlauf remain
available even if all modules are disabled.
The version history opens on first launch of each version, including fresh
installs and legacy settings without a version marker.

## Processes and data flow

```text
Renderer: views, UI state, CodeMirror
    | window.club methods (contextBridge)
Preload: restricted IPC and localized error messages
    | Electron IPC
Main: dialogs, validation, storage, PDF, updates
    |                         |
settings.json in userData    user-selected data folder
```

- [src/main/main.js](src/main/main.js) manages the Electron lifecycle, window,
  dialogs and IPC handlers. It disables the native application menu on all
  platforms. The application window uses context isolation and sandboxing
  with Node integration disabled. The main process validates and performs
  privileged operations on behalf of the renderer. It displays the lightweight
  splash before loading app main-process modules, then runs the startup sequence
  strictly in order: network availability, update check, update installation
  when available, and data-folder loading. The splash remains visible and
  reports startup status through a restricted preload. Fatal errors require user
  acknowledgment before the app exits; non-fatal folder errors allow startup
  to continue. The hidden app window is not shown until the sequence completes,
  then a startup IPC handshake closes the splash only after the renderer reports
  that it is ready. If the data folder is unavailable, the renderer receives a
  null folder and keeps settings and folder selection available while guarding
  folder-backed views and operations. After startup, the main process
  intercepts window-close requests and asks the renderer whether unsaved edits
  should be discarded before allowing the close. Source-mode runs do not perform
  updates.
- [src/main/preload.js](src/main/preload.js) exposes the restricted `window.club`
  API, wrapping `ipcRenderer.invoke` and translating common filesystem errors.
  IPC covers application version, folder selection, registry, activation and
  renaming, module settings, folder-local document customization import, reset
  and directory opening, PDF CSS,
  meeting list/save/delete/export, invoice draft/settings/issuance/PDF
  preview/download, invoice payment recording/editing/deletion, opening exported
  PDFs, folder-local SMTP settings, invoice email preview/send/history, reading existing meeting and letter
  PDFs for their resizable in-app previews and update installation.
  Add new privileged operations through an explicit preload method and
  main-process handler rather than exposing Node or unrestricted IPC.
- Online calendar configuration is folder-local in `clubmanager-calendar.json`;
  the last successful response and observed event and occurrence history are
  atomically stored together in `clubmanager-calendar-cache.json`; history is
  separate for each normalized source URL and records its fetch time, while
  only the latest source's response retains its live snapshot. Missing
  events and individual occurrences are retained until two years after their end; active feed
  entries remain visible regardless of age, replace matching history, and
  explicit cancellations and recurrence exclusions remove entries until
  actively reinstated, including every saved occurrence on series cancellation.
  Recurrence identities use the UID and original occurrence instant so moved
  instances replace their previous version. UID-less content matching cannot
  reliably identify changed events; for series the recurrence rule and exclusions
  are excluded from the fingerprint, so identical otherwise-indistinguishable
  series cannot be distinguished. UID-less cancellations cannot reliably identify
  an earlier event. Version 1 and earlier
  version 2 caches are migrated on refresh or offline load. Their generated
  UUID-v4-shaped IDs have ambiguous provenance and their original VEVENT
  contents are unavailable; such cached standalone-looking events are seeded
  with their existing IDs, so a later UID-less feed entry can appear alongside
  its cached predecessor. Occurrence-shaped IDs are not seeded, which can be
  ambiguous for unusual UID values.
  Events absent from that cache cannot be recovered. Each configuration save
  changes its revision even when a URL is restored, and the active-folder epoch
  also rejects in-flight results after a folder switch away and back. A
  folder-local lock serializes configuration and
  cache commits across app processes; completion timestamps ensure that the
  last successful concurrent refresh wins. Failed requests or cache writes
  preserve the previous cache. The restricted preload exposes loading, saving
  and fetching; the main process validates URLs and performs privileged HTTP(S)
  requests, rejects stale folder or source results, and falls back to a
  matching cache with an explicit stale warning. ICS parsing uses `ical.js`
  for VEVENT date, timezone, recurrence and exception handling; timed values
  are stored as UTC ISO timestamps for computer-local display, while all-day
  values keep date-only boundaries and are not shifted across time zones.
  The renderer keeps only parsed text and renders the read-only Monday-first
  month grid with the last successful fetch time. Subscription
  titles, locations and descriptions are escaped text, never HTML. Event buttons
  open read-only native dialogs; crowded days show only a bounded grid selection
  and expose the remaining events through a separate overflow dialog. Multi-day
  events occupy continuous, non-overlapping bars within each week and wrap to
  the next week; a segment without a free row is available in the overflow for
  each day it covers. Enabling
  Rechnungen exposes Kalender and Statistiken as submodules; disabling
  Rechnungen hides both invoice subviews and rejects navigation to either.
- An available calendar event offers an explicit action to create an invoice
  draft. Its service date or period comes from the event's dates. The renderer
  reads explicit German booking labels from the plain-text ICS description at
  draft creation: `Veranstaltungsname` prefills the position description,
  falling back to the event title, and `Vor- und Nachname`, `Straße und Hausnummer`
  and `PLZ und Ort` prefill the editable recipient address. The last label must
  contain a five-digit postal code followed by the city. Empty, repeated or
  malformed fields are reported and skipped. Other description contents,
  including contact information and key handover dates, are not imported.
  Invoice date, prices and tax are not inferred. The optional `calendarSource`
  invoice field stores the source URL, event/occurrence ID, whether the event is
  UID-less and an independent title/time snapshot. Duplicate warnings match the
  same source and event identity. Later feed changes do not update saved drafts.
  Drafts still use normal revision-checked invoice persistence.
- Invoice drafts are folder-local records below `invoices/`. The existing
  revision-checked settings record in that directory stores issuer and bank
  details, optional club fields (board names, second account, register entry,
  tax number, club phone/fax/website and a contact block), payment terms and
  numbering. The renderer edits club data in General even when Invoices is
  disabled, and edits payment terms and numbering in Invoices. Both forms
  preserve fields from the other form on save.
  [src/main/club-document.js](src/main/club-document.js) turns club data into
  escaped `{{sender_line}}`, `{{contact}}` and `{{club_footer}}` HTML blocks
  for letter and invoice templates; empty values are omitted.
  Issuance reserves a prefix/year/sequence number, freezes the
  invoice, issuer and optional club fields, and stores the initial PDF under `invoices/pdf/`.
  Issued invoice contents cannot be edited, and the invoice cannot be issued
  again. A deliberate layout redesign reuses the frozen snapshot and must
  produce the same invoice XML hash; it appends a PDF revision without changing
  invoice facts or number.
  The invoice list shows the recipient name followed by the optional company.
  Recipient and issuer country codes are not editable in the UI: new values
  default to DE, while existing codes are preserved on edits and issuance.
  The first manually released PDF remains at `<invoice-id>.pdf`; email release
  and layout revisions use `<invoice-id>-<revision-id>.pdf`. The issued record keeps stable revision IDs,
  hashes and creation times, and points to the latest revision. PDF bytes are
  SHA-256 checked when any revision is previewed or downloaded. A failed
  redesign removes only its uncommitted file and leaves the record and earlier
  PDFs intact. The main process serializes writes, and an inter-process invoice
  lock prevents concurrent saves, issuance and redesign of the same invoice.
  Number reservation uses exclusive file creation to avoid duplicate numbers
  across processes sharing the folder.
  A recipient email address from the draft is the initial default for sending.
  The invoice detail can save a dispatch address after issuance as an optional
  top-level `emailRecipient` field. The write uses the invoice lock and checks
  the record revision without changing the frozen invoice, its snapshot or its
  PDFs. Payments and PDF redesigns preserve the separate dispatch address.
  Invoice email configuration (`email-settings.json`) is saved at the data-folder
  root and contains only SMTP host, port, TLS mode, login name and sender identity.
  Passwords are encrypted in the local Electron user-data directory through
  `safeStorage`, keyed by a hash of the data-folder path; they are never written
  to the shared folder, settings file or attempt history. Another computer
  must configure its own local password. On Linux, only the libsecret and
  KWallet secure-storage backends are accepted; unavailable or non-secure
  backends fail closed without a plaintext fallback.
  General settings report unreadable SMTP configuration without displaying
  another folder's settings or preventing use of other modules.
  For a saved draft, the primary E-Mail senden button opens email review;
  its dropdown offers PDF erstellen for manual release without email.
  Email review prepares the exact PDF and a
  proposed number without modifying the saved draft. Confirmation checks the
  draft and issuer snapshot, reserves that number, and persists the reviewed
  PDF and a provisional issued record (`emailReleasePending`) before SMTP.
  A competing edit, new issuance, export or send cannot use the provisional
  record while the invoice lock is held. A proven rejection or pre-acceptance
  failure restores the editable draft and releases the provisional number
  while retaining the attempt history. Its discarded PDF cannot be retried.
  Acceptance or uncertainty keeps the exact issued revision. A crash after
  recording the provisional release conservatively leaves the invoice locked;
  its saved PDF becomes available once the stale invoice lock expires.
  The invoice detail view can preview and send one invoice at a time.
  The main process creates the fixed, escaped German HTML message and its
  plain-text alternative, verifies the chosen saved PDF revision, and issues
  a short-lived, one-use confirmation token bound to the active data folder,
  invoice, selected PDF revision, recipient and SMTP settings revision. The
  renderer displays the recipient, sender, subject, both message forms and the
  selected revision;
  sending also requires an explicit confirmation checkbox. Nodemailer attaches
  the verified stored PDF bytes without recalculating the invoice.
  Attempts live below `invoices/email-attempts/`, protected by an
  inter-process lock. Each records the recipient, sender, subject, text body,
  PDF revision, time, retry relation and outcome. The history shows the time,
  sender, recipient, subject, PDF revision and outcome after restart.
  A successful outcome means SMTP acceptance only, never delivery or reading.
  Explicit SMTP rejections and failures before acceptance are
  distinguished from ambiguous network outcomes; interrupted pending attempts
  are shown as unclear after restart. A retry is manual, requires the same
  confirmation and preserves the original attempt's recipient and PDF revision.
  If history cannot be written after a network operation, the UI reports that
  separately and does not claim durable history. Send operations retain their
  captured folder context when the active folder changes; they do not mutate
  another folder's invoice state. This is a reusable main-process capability, not a
  new sending surface in other modules.
  Prices are entered in euros but stored as integer cents; the shared invoice
  amount helpers calculate editor, list and document totals using exact
  decimal-to-cent rounding. Every position is rounded Half-up independently
  before totals are summed. The HTML renderer escapes all user values.
  Draft writes use SHA-256 revisions and
  atomic replacement; stale or invalid writes are rejected with German errors.
  Issued PDFs and redesigns are generated locally from sanitized HTML, contain
  validated EN-16931 CII XML and an EPC GiroCode QR, and are checked with the
  ZUGFeRD dependency's PDF/A validation subset before storage. This check is not
  a full independent veraPDF conformance report. Invoice tax is currently
  fixed to the EN-16931 outside-scope category; VAT calculation, cancellation
  and correction workflows are not implemented.
- Manual payments are recorded per issued invoice as dated, positive integer-cent
  entries stored in the invoice record; drafts reject payment recording, and
  payments are independent of email sending. Payments never change invoice facts, the issued
  snapshot, the XML or stored PDFs, and their sum may not exceed the invoice
  total — overpayments, zero and negative amounts are rejected on recording,
  editing and when reading stored records. Entries can be edited and deleted
  until the invoice is fully paid; a fully paid invoice permanently locks all
  its payment entries with no unlock, refund or correction history. The lock is
  enforced in the renderer UI and again in the privileged main-process
  operations. List and detail views derive the unpaid/partially paid/paid
  state, the outstanding balance and the overdue flag (issued, outstanding
  balance, past due date) through the shared
  [src/shared/invoice-payments.js](src/shared/invoice-payments.js) helper.
  The list displays the status as a badge. A sidebar badge on **Rechnungen**
  counts overdue invoices of the active folder (issued, not pending email
  release, with the same overdue rule). The renderer loads the invoice list for
  this count on every refresh while the module is enabled, re-evaluates it on
  local day change, and hides the badge instead of failing other views when
  invoices cannot be read. The detail view can record the
  entire outstanding balance for the entered payment date without a manual
  amount, after confirmation of the permanent lock.
  After a partial payment the invoice shows a visible warning that the GiroCode
  in the issued PDF still carries the original total; no remainder QR code is
  generated and the PDF is not silently regenerated. Payment writes use the
  same inter-process invoice lock and SHA-256 revision checks as other invoice
  writes, and a changed active folder is an explicit error.
- Invoice statistics are available in one **Rechnungen → Statistiken** view.
  A year filter and optional month filter select the period; an empty month
  means all months in that year. Counts of drafts, issued invoices, invoices
  with at least one accepted SMTP attempt, partially-paid invoices, fully-paid
  invoices and overdue invoices are based on invoice date.
  There is no separate unpaid count. Issued invoice totals are also grouped by
  invoice date. Payment totals instead use each payment's date independently,
  including payments for invoices outside the selected invoice-date period.
  The current outstanding sum is the balance now on issued invoices in the
  invoice-date period, not a historical period-end balance. Overdue is
  evaluated against today's date and the due date and requires a positive
  current balance; the overdue sum is the current balances of those overdue
  invoices. Sent counts an invoice once if any SMTP attempt was accepted by the
  outgoing server; it does not mean delivery or reading. Retries do not
  double-count invoices, and unclear outcomes, explicit failures and
  pre-acceptance failures do not count as accepted. Sent may overlap any
  payment state; overdue may overlap a partially-paid state but not fully paid.
  The statistics use only the
  active data folder. Loading and aggregation failures are reported rather than
  hidden behind partial or stale numbers.
  [src/main/invoice-statistics.js](src/main/invoice-statistics.js) loads invoice
  records and their SMTP attempt histories for the active folder;
  [src/shared/invoice-statistics.js](src/shared/invoice-statistics.js)
  aggregates the selected period and, via `monthly`, the issued totals and
  payments for each month of the selected year. The renderer provides the
  filters, refresh action, summary cards and a monthly SVG bar chart (all 12
  months, selected month highlighted, per-bar tooltips and a value table).
  Summary cards in both statistics views use a 200px minimum width,
  viewport-scaled numbers and wrapping titles so long amounts and labels stay
  inside the cards.

  | Issue evidence | Named evidence |
  | --- | --- |
  | Scenario 14 | `invoice statistics aggregation: periods, overlapping states, payments and due boundaries` in [test/invoice-statistics.test.js](test/invoice-statistics.test.js) covers period aggregation and due boundaries; `invoiceStatisticsSmoke` in [scripts/electron-invoice-smoke.cjs](scripts/electron-invoice-smoke.cjs) covers the single view, filters, displayed counts and sums, accepted-attempt deduplication, payment refresh and rendered behavior. |
  | Monthly chart | `invoice statistics monthly series groups issued totals by invoice date and payments by payment date` in [test/invoice-statistics.test.js](test/invoice-statistics.test.js) covers the monthly series; `invoiceStatisticsSmoke` checks the 12 bars, the selected-month highlight, a bar tooltip and that card text does not overflow. |
  | Statistics part 15 | `invoice statistics reads only the requested folder and reports missing or corrupt data` in [test/invoice-statistics.test.js](test/invoice-statistics.test.js) covers active-folder isolation and missing/corrupt data errors. |
  | Statistics part 16 | Reproducible documentation review, not a rendered-statistics test: verify the issue #46 behavior and evidence mapping in this section of `ARCHITECTURE.md`, the checked #46 invoice item under **Invoices** in `PRODUCT_IDEAS.md`, and **Rechnungsstatistiken** in `src/shared/manual.md`, including that unpaid counts are not displayed. |
- In Letters and Meetings, the renderer keeps the PDF preview open and at the
  same width when selecting another saved item from the list. It replaces the
  PDF with that item's export or shows a missing/unreadable message. Selection
  holds the existing interaction lock until the editor and preview can update
  together. Re-exporting the selected item does not replace the open snapshot.
- Main-process write operations are serialized. User-visible errors are
  surfaced rather than silently replaced by defaults.
- [src/shared/de.js](src/shared/de.js) supplies German labels and vote
  descriptions; [src/shared/dates.js](src/shared/dates.js) shares date
  validation, local dates, formatting and overdue logic;
  [src/shared/invoice-payments.js](src/shared/invoice-payments.js) shares
  invoice payment-state and status-label logic. Reuse these helpers in
  renderer and main-process output where applicable.

## Settings and persistence

- Electron's `userData/settings.json`, outside the club data folders, stores the
  registered folder paths and display names plus the active folder path,
  legacy app-wide customization paths until they are migrated, the legacy
  module-selection migration source, sidebar width preference and the
  last version whose changelog was displayed.
  [src/main/settings.js](src/main/settings.js) validates and persists them.
  Signatures are stored only within each folder's customization directory (never
  app-wide), so each folder maintains an independent signature library.
  Current document customizations live inside each data folder:
  `customizations/pdf.css`, `customizations/meeting.html`,
  `customizations/invoice.html`, `customizations/letter.html`,
  `customizations/letter-placeholders.json` and
  `customizations/signatures/`. The signatures directory includes a versioned
  manifest and copied image files. The letter-placeholder file is a versioned,
  folder-local list of unique lowercase keys and single-line text values shared
  by all letters in that folder; a missing file means no custom placeholders.
  Built-in letter keys are reserved.
  Settings values are HTML-escaped and can be used in the Markdown letter body
  and in text content of a letter template, not template attributes. Unknown
  keys fail template validation and export rather than being silently omitted.
  Saves compare the loaded revision before atomic replacement; conflicts require
  reloading the values. Missing CSS and template files are independent; each
  uses its packaged default.
  Imports copy validated files into these standard locations, so exports do
  not depend on the source path. CSS syntax and HTML template placeholders are
  validated before import. Users can open the customization directory
  and reset each template or stylesheet after confirmation.
  Legacy app-wide templates, CSS and signatures migrate into the active folder,
  or the first selected folder when there is no active folder. Existing
  destination files are preserved and reported as conflicts. Unreadable legacy
  files and filesystem failures are surfaced and do not silently fall back.
  A legacy single `folder` setting loads as one registered folder named after
  its final path component. Existing settings without module selections use the
  Meetings-only defaults. The sidebar preference remains app-wide.
- Each data folder owns `clubmanager-modules.json`, a version 1 record containing
  a complete validated Boolean selection. Before creating module directories,
  a folder with existing module or customization structure inherits the
  preserved legacy app-wide selection if its selection is missing; a folder
  without that structure starts with Meetings only. Exclusive initialization
  loads and validates the winning file. The registration remembers whether a
  valid selection was seen, so a missing file in a known folder is an error
  even on restart. The marker is not a copy or override of the selection.
  Invalid, unreadable or unwritable settings are reported rather than silently
  replaced. Module and display-name settings use separate files.
  Folder activation validates the selection and records before committing the
  active context; failure retains the prior context. At startup with unusable
  settings, folder-backed navigation is disabled and Settings remains usable.
  Module controls display the active folder name and are disabled without a
  usable folder. The current module remains selected on a switch if enabled,
  otherwise navigation falls back to the first enabled module or Settings.
  Hiding a module does not delete records and is not an authorization boundary.
  Opening or switching folders, entering Settings and explicitly reloading
  read the selection from disk. There is no watcher. The renderer keeps the
  revision of the selection it actually applied, even when it declines a
  refresh. Saves compare that revision with the file's contents and identity,
  including a final check before renaming the staged file. A change observed
  by that check rejects the save and requires a reload. A write after that
  check but before the rename can still be overwritten. This is optimistic
  conflict detection, not a cross-computer lock or atomic compare-and-swap.
- [src/shared/changelog.json](src/shared/changelog.json) is the packaged source
  of release notes displayed by the renderer through restricted IPC. New entries
  include the release date as an ISO `YYYY-MM-DD` value, displayed in German
  date format, and group changes in named module or Allgemein sections; legacy
  flat entries remain supported. Historical entries without dates remain
  supported. Add a dated version entry for each release. The main process
  serializes marking the current version as seen only after the history is
  rendered; a failure is reported and will be retried on the next launch.
- [src/shared/manual.md](src/shared/manual.md) is the maintained German user
  guide. `npm run build:manual` packages its text together with the version in
  `package.json` as `src/shared/generated/manual.json`. On navigation, the main
  process checks that version against the running app and renders sanitized
  Markdown through restricted IPC; missing, invalid or mismatched manuals
  produce an error. Each build generates the current version's manual, not an
  archive or automatically authored content.
- Registered data folders are stored in `settings.json` with a path, last known
  display name, and availability flag. Each folder owns its display name in
  `clubmanager-folder.json` (`{ "version": 1, "name": "…" }`). ClubManager reads
  it at startup and when listing, activating, registering, or relinking folders.
  If the file is absent, ClubManager saves the last known name for a registered
  or relinked folder, or uses the directory name for a new registration. A name
  file error is reported without blocking access to otherwise readable records:
  the last known name or directory name is displayed, and invalid metadata is
  not automatically overwritten. Renaming requires a successful write to the
  data folder. Availability is rechecked from the filesystem. Choosing a data
  folder registers it and creates `meetings/`, `members/`, `invoices/` and `letters/`.
  The header selector shows available registered folders; unavailable folders are marked
  and disabled in the selector. The Settings page lists all registered folders with
  their status, allowing users to rename the active folder when available,
  relink an unavailable folder (reconnect to a new path while preserving the
  registration), or unregister a folder (remove the registration without changing
  folder contents). Changing folders opens the new location without moving
  existing data. When there are unsaved edits, the renderer offers save, discard or cancel;
  a failed save prevents switching and preserves the current draft. Settings can be
  opened without abandoning a meeting or letter editor. A module selection that
  would hide that editor uses the same guard before writing or applying the selection;
  unrelated changes do not prompt. Cancel or save failure keeps the draft and
  previous selection. If the selection write fails after a successful draft save,
  the saved editor and previous selection remain available. An external refresh
  uses the same guard and never writes the module selection, even if the user
  saves a draft before applying it. If the active folder
  becomes unavailable at startup, it is cleared, no folder-backed data loads, the app does
  not silently recreate it, and the user is guided to choose or relink a folder. An
  unavailable folder cannot be activated until it is successfully relinked to an available
  path. Unregistering a folder removes only its registration and never deletes or modifies
  folder contents.   Unregistering the active folder also guards an open draft, clears the active selection and guides
  the user to select another folder without implicitly switching.
- [src/main/storage.js](src/main/storage.js) stores each meeting in
  `meetings/<UUID>.json` as `{ "version": 1, "meeting": { ... } }` and its last
  exported PDF in `meetings/protocols/<UUID>.pdf`. The meeting ID must match the
  filename. Unsupported file versions, invalid records and corrupt JSON are
  reported rather than silently skipped; startup reads meeting records in
  batches of at most eight files to reduce serial I/O without unbounded
  concurrency. Deleting a saved meeting checks its loaded revision and removes
  its JSON record and exported PDF; a changed or missing record is rejected.
  There is no version migration for unsupported meeting formats.
- Meeting data contains a title, optional date, optional chair and recorder names, an
  optional Boolean `readOnly` flag (absent in legacy records), attendance entries and ordered
  TOPs. A TOP has a headline, `discussion`/`decision`/`info` type, Markdown
  details, optional responsible person and tasks. Tasks include description,
  responsible names, done state and optional due/completion dates. Decision
  TOPs may contain an outcome and optional vote counts. The editor disallows
  adding new tasks to a decision but preserves legacy decision tasks.
  Each task has a full-width description that grows with its text. The
  fields underneath align in columns and stack when the task block is narrow.
  Explicit description line breaks remain in the saved string and are rendered
  in Open Tasks and in both task sections of the protocol PDF.
  The PDF renders task responsibilities as one `.task-person` pill per
  comma- or semicolon-separated name (case-insensitively deduplicated, with an
  unassigned pill when empty), due dates as a `.task-due` pill and done tasks as
  a `.task-done` pill showing the completion date or "Erledigt"; pills carry
  CSS data-URI SVG icons (person, calendar, check). The Open
  Tasks section omits person pills because tasks are already grouped by name.
  Default pill rules are embedded before the active PDF stylesheet, so custom
  `pdf.css` files that predate the pills still render them and can override them.
  On discussion and information TOPs, the add-task button follows the task
  rows. After adding a row, the editor scrolls only as needed to reveal the
  new row and button below the sticky toolbar, prioritizing the button if
  both do not fit.
  Storage validation is the source of truth for accepted fields and dates. The
  saved-meetings list shows a lock icon and accessible read-only label for
  records whose saved `readOnly` value is `true`; an absent legacy value is
  treated as editable.
- [src/main/letters.js](src/main/letters.js) stores individual letters as
  versioned `letters/<UUID>.json` files and their PDFs in `letters/pdf/`.
  Letters have optional manually entered structured addresses (company, name,
  street, postal code and city) and signature IDs. Legacy multiline address
  strings load into the name field without guessing their components and are
  stored in structured form on the next save.
  Each data folder's signature manifest contains local image filenames; imports
  copy images into that folder. Missing images or removed signature entries
  cause an export error. SVG and raster images are decoded
  in an isolated window and rasterized before embedding.
- Writes use a temporary file followed by rename. SHA-256 revisions detect
  changes on disk at the checks before saves and exports; the caller must reload
  after a detected conflict. These checks do not protect against writes racing
  after the last check and before replacement. This is not a synchronization
  service, cross-process locking mechanism or replacement for backups. Club data
  is not encrypted.

[src/main/protocol.js](src/main/protocol.js) builds protocol HTML from saved
meeting data, escapes text and converts Markdown using `marked` followed by
`sanitize-html`. The main process loads it in a hidden isolated Electron window
and uses `printToPDF`; the result replaces the meeting's previous export.
Document CSP blocks external resources; only `data:` images and fonts are
allowed, so the shared CSS can embed `@font-face` fonts. The packaged default stylesheets are
[src/shared/document.css](src/shared/document.css) for Meetings and
[src/shared/letter.css](src/shared/letter.css) for Letters. A data folder's
optional `customizations/pdf.css` is shared by Meetings, Invoices and Letters
and is reread for every generated document; it does not affect the app UI.
Missing local CSS or templates independently use their corresponding packaged
defaults. Present but unreadable or invalid custom files are errors rather
than fallbacks.
The optional meeting-specific HTML body template places escaped title/date,
chair and recorder names and generated attendance, TOP and open-task sections using
documented placeholders, including `{{chair}}` and `{{recorder}}`;
template HTML is sanitized and validated both on import and export. Without a
local template the existing built-in layout is used.
The optional letter-specific HTML body template places the address, date
(`{{date}}` or the written-out `{{date_long}}`), club blocks, title,
content and signatures using their documented placeholders. The sender line
is emitted only with an address field and the contact block only when the
letter's optional `includeContact` flag is set. The packaged letter
stylesheet requests Source Sans Pro with system sans-serif fallbacks.
The packaged invoice template is [src/shared/invoice.html](src/shared/invoice.html);
the optional folder-local `customizations/invoice.html` is imported and reset
through Rechnungseinstellungen. It accepts documented invoice-field tokens
only in visible text nodes; required tokens cannot be supplied by comments,
attributes, scripts or hidden regions. Unknown tokens, scripts, unsupported
elements and unsafe token locations fail import and output. User data is
escaped as text; only the generated positions table, GiroCode and club-block
markup are inserted as HTML. A template containing `{{club_footer}}` may omit
the issuer name/address, bank name and IBAN tokens because the footer prints
them. No template loops, conditions or custom-field registry are
provided. Draft preview uses the selected invoice template and shared PDF CSS.
Re-layout of an issued invoice appends a durable revision; the latest is the
default preview/download while earlier revisions remain selectable.

The PDF contains attendance grouped by status, TOPs, decision results and
tasks, plus the optional chair and recorder names. Its final open-task section groups by responsible person; comma- and
semicolon-separated names place a task under each person. An optional export
checkbox includes open tasks from saved meetings with valid dates strictly
before the current meeting; the current meeting must have a valid date. The
PDF also contains the title and date, page header/footer and page numbers.

## Distribution and updates

[package.json](package.json) defines the Electron entry point, dependencies,
build scripts and electron-builder targets. The app icon combines the filled
Protocol, Members, Invoices and Letters sidebar glyphs in a 2×2 grid, using
their module colors on a dark rounded rectangle. Keep the
[runtime PNG](src/renderer/assets/app-icon.png) for the sidebar, splash screen,
native windows and macOS Dock in sync with the
[packaging PNG](build/icon.png) for Windows and Linux and the
[macOS packaging ICNS](build/icon.icns).
[release workflow](.github/workflows/release.yml) runs manually or when a push
to `main` changes the package version. It checks matching lockfile versions and
a nonempty changelog entry before generating app assets and building macOS ARM64 DMG/ZIP
on macOS, a Windows x64 NSIS installer on Windows and an Ubuntu x64 `.deb`
package on Ubuntu, then publishes a GitHub Release and platform update
metadata after successful builds. Release versioning,
signing/notarization secrets and operational steps are documented in the
[README](README.md); never put credentials in the repository. Local macOS
builds may be unsigned, while the release workflow requires signing and
notarization; Windows signing remains open. Ubuntu package installation and
updates still need verification on a real Ubuntu installation.

[src/main/updates.js](src/main/updates.js) uses `electron-updater` for packaged
macOS, Windows and Ubuntu `.deb` builds. The startup sequence checks network
availability before it checks for updates. On packaged builds, update checks
and installation run sequentially after the network check and before folder
loading. If a new version is available, installation starts automatically, with
status and fatal errors shown on the splash screen. Installation may require
administrator authentication on Ubuntu. The splash and main window remain
coordinated across platforms by the startup IPC handshake. Source-mode runs do
not check for updates, and real-device signing, release and update verification
remain separate operational steps.

## Renderer and interactions

- [src/renderer/index.html](src/renderer/index.html) defines the sidebar,
  application container, local scripts and content security policy.
- [src/renderer/renderer.js](src/renderer/renderer.js) is a vanilla JavaScript
  UI: module-level state, HTML template functions, delegated event handlers and
  an explicit `render()` cycle. Electron starts Chromium with the `de-DE`
  locale so native date controls display German dates and start weeks on Monday.
  The renderer escapes user content inserted into HTML.
  A shared `--control-height` in `style.css` gives single-line inputs, selects
  and buttons in `.row`/`.form-row` toolbars the same height. Field grids and
  mixed `.form-row` rows align controls at their bottom edge and wrap in
  constrained space; `.form-check` checkboxes in mixed rows are field-height
  squares with labels above. Standalone and table checkboxes keep their native
  dimensions.
  Delete and remove buttons share a compact trash icon with action-specific
  tooltips and accessible names. Binary confirmations use a shared in-app
  `<dialog>` with German action-specific buttons; Escape cancels, and clicking
  outside does not dismiss it. The separate save/discard/cancel dialog for
  folder and module transitions remains a three-choice interaction. Window
  close requests use the same confirmation when drafts or letter placeholders
  are unsaved; the renderer reports the decision through restricted preload IPC.
  Async button actions make the body inert, handle failures as visible notices
  and then re-render. Navigation checks for unsaved meeting and letter edits;
  moving between an editor and Settings retains the editor.
- The meeting editor works on a clone of the selected saved record, tracks a
  revision and dirty flag, and requires a save before exporting. A generated PDF
  is a snapshot, not automatically updated when the meeting changes. The
  attendance editor groups the existing draft entries by status in one column.
  Each group shows a semicolon-separated text field only during editing and
  status-colored pills otherwise; a quoted field preserves semicolons within a
  name. Dragging a pill and using its status menu both append the selected entry
  to the destination group. The JSON format and PDF grouping are unchanged;
  read-only meetings display noninteractive pills. A
  TOP's collapsed state is tracked by draft object identity only, independent of
  its position and the saved data. The header remains interactive in read-only
  mode; reordering is disabled. The drag handle shows an insertion marker,
  and dropping uses the same draft reorder operation as the arrow buttons.
  Each saved meeting with TOPs has an independently collapsible contents list
  below its row. Expansion is session-only and resets on a data-folder change.
  The selected row uses the live draft agenda; other rows use saved agendas.
  A contents entry opens the meeting if needed, with normal discard protection,
  and expands, scrolls to and focuses the target TOP without changing other TOPs.
  The contents list does not affect PDF exports.
  A saved read-only flag disables editing protocol content in the UI; disabling it
  requires confirmation. Task completion and reopening remain available in the
  editor and task overview. This is an accidental-edit guard, not file access
  control; toggles and editor task changes follow the normal save workflow.
  Saved meetings can be deleted from the editor after confirmation; unsaved
  changes must be discarded first, and stale revisions cannot delete a newer
  saved record.
- The letter editor similarly tracks unsaved changes and revisions, uses the
  shared Markdown editor, and exports saved content with optional address and
  selected signatures from the active data folder. Letter templates use
  sanitized body fragments with documented placeholders; the folder's shared
  PDF CSS overrides the packaged default.
- Meeting and letter lists filter saved records by title or displayed/ISO date
  as the user types. Each search remains in renderer memory independently and
  updating results leaves the open editor and its unsaved changes untouched.
- Open Tasks aggregates saved meeting tasks, optionally includes completed tasks,
  and filters and sorts an overdue-open table and a separate remaining-tasks table.
  Its sidebar badge counts all overdue open tasks independently of filters and
  updates on saved changes, refresh, local midnight and return to the app.
  The view expands each task's corresponding TOP details across the table and
  completes or reopens tasks via an immediate revision-checked save. A
  local completion date is set on completion and cleared when reopened;
  overdue display uses the local date and refreshes when the day changes.
- Statistics shows current open, completed and overdue task counts across all
  saved meetings, plus an estimated end-of-day open-task trend and a table of
  its points. [src/shared/task-statistics.js](src/shared/task-statistics.js)
  treats the meeting date as the task start and the stored completion date as
  its end. Tasks with invalid, missing, future or inconsistent dates are
  excluded from the trend and counted separately, not from current totals.
  Task creation, deletion and reopening history is not recorded, so this is not
  an exact historical burndown. Changing meetings can change past estimates.
- Decisions aggregates decision TOPs from saved meetings and supports combined
  text and outcome filters, including grouped accepted and rejected outcomes,
  expanding TOP details across the table and opening the source meeting.
  All TOPs aggregates every saved TOP,
  searches title, details, person, type, meeting and date, and combines type and
  meeting filters. Details expand across the table and the source meeting can
  be opened. These views do not depend on the presence of an exported PDF.
- [src/renderer/markdown-editor.js](src/renderer/markdown-editor.js) implements
  a CodeMirror editor with inline Markdown decorations, format controls and
  interactive Markdown checkboxes. Markdown is stored as text; those checkboxes
  are separate from meeting tasks. The renderer destroys and recreates editors
  during full renders. Its generated browser bundle under
  `src/renderer/generated/` is built by `npm run build:editor` and is ignored by
  Git; edit the source, not the bundle.
- [src/renderer/style.css](src/renderer/style.css) styles the application.
  TOP type badges in the overview use the default PDF type colors; changes to
  one should consider the other.

## Repository map

| Path | Responsibility |
| --- | --- |
| [src/main/](src/main/) | Electron main process, persistence, settings, PDF and updates |
| [src/renderer/](src/renderer/) | Navigation, UI state, views, styles and Markdown editor |
| [src/shared/](src/shared/) | Shared labels, dates and default document CSS |
| [test/](test/) | Node tests for dates, settings, storage, protocols and updates |
| [scripts/electron-smoke.cjs](scripts/electron-smoke.cjs) | Graphical end-to-end Electron smoke test |
| [scripts/electron-invoice-smoke.cjs](scripts/electron-invoice-smoke.cjs) | Focused invoice issuance and saved-PDF Electron smoke test |
| [.github/workflows/ci.yml](.github/workflows/ci.yml) | Pull-request tests and Electron smoke check |
| [.github/workflows/release.yml](.github/workflows/release.yml) | Version-triggered or manually dispatched build and release |
| [.vscode/](.vscode/) | Electron main-process launch and debug tasks |
| [docs/screenshots/](docs/screenshots/) | README screenshots using fictional data |

## Development and verification

Use Node.js 22.12.0 from `.nvmrc` and the installation instructions in the
[README](README.md). The CI and release workflows select the same version from
that file. Common commands:

```sh
npm install
npm start
npm test
npm run lint:smoke
npm run test:electron
npm run test:electron:invoices
npm run build:assets
npm run dist:mac
npm run dist:win
npm run dist:linux
```

`npm test` runs Node's test runner. The test scripts check that Node meets the
minimum version in `.nvmrc` before running. Calendar cache-write failure tests
inject an error at the atomic rename rather than relying on platform-specific
directory permissions. The Electron smoke tests exercise the application through Electron, including
meeting and letter draft decisions for folder and module transitions, navigation,
settings, lists, conflicts and PDF export. Startup visibility is checked at the
renderer-ready IPC handshake rather than assuming it follows page load. They
also verify the localized window-close discard/cancel flow, copied customizations,
reset/default behavior, and PDF output when
switching between two folders; separate processes verify unavailable-folder
and configuration recovery, relinking, non-destructive unregister, a
deterministic initialization-write failure and retry, guarded external refresh,
stale-save reload recovery, and a full app restart
using the same settings context.
If invoice issuance times out in the broader Electron smoke suite, the failure
includes the visible notice, invoice status, action visibility and persisted
issuance/PDF revision state to aid diagnosis.
The focused invoice smoke command exercises invoice-template import and reset,
custom CSS, draft HTML rendering, the release dropdown, issuance, redesign,
revision selection, validation of
both actual PDFs, reload, preview/download, fresh-process revision checks and
the payment workflow — partial payment, overpayment rejection, entry editing
and deletion, the GiroCode warning, the permanent full-payment lock and its
survival across an app restart — without the unrelated Electron flows.
It also verifies confirmed invoice sending against a loopback SMTP server,
including the alternative message formats and saved PDF bytes, rejection,
unclear outcomes, manual retries, folder isolation and history after restart.
It also verifies saving a missing dispatch address after issuance, without
changing the invoice or attachment, and reusing it after restart.
Draft email release verifies that preview alone does not send, that SMTP
rejection permits editing, and that SMTP acceptance locks the invoice and
preserves the exact attachment.
The pull-request workflow runs both suites, checks the smoke-test scripts for
unused variables and syntax, and forbids browser-native alert, confirm, prompt
and beforeunload prompts in renderer source. It provides a virtual display for
Electron. It installs Electron before configuring its Linux sandbox helper
with root ownership and setuid permissions.
The `start`, Electron smoke test and distribution scripts build the editor and
versioned manual through npm lifecycle scripts. VS Code's debug configurations
also build these assets first.
