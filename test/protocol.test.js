const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { protocolHtml, validateProtocolTemplate } = require('../src/main/protocol');
const de = require('../src/shared/de');

test('renders custom protocol templates with escaped data and reusable sections', () => {
  const meeting = { title: '<script>unsafe</script> {{points}}', date: '2026-11-10', attendance: [{ name: 'Alex & Sam', status: 'attending' }], points: [
    { headline: 'Budget', type: 'info', details: '**Text**', tasks: [{ description: 'Prüfen', responsible: 'Alex', done: false }] }
  ] };
  const template = '<main class="custom"><h1>{{title}}</h1><p>{{date}}</p><p>{{recorder}}</p><div>{{attendance}}</div><div>{{points}}</div><div>{{open_tasks}}</div></main>';
  const html = protocolHtml(meeting, 'body { color: red }', [], template);
  assert.match(html, /<main class="custom"><h1>&lt;script&gt;unsafe&lt;\/script&gt; \{\{points\}\}<\/h1>/);
  assert.match(html, /<p>10\.11\.2026<\/p>/);
  assert.match(html, /Alex &amp; Sam/);
  assert.match(html, /<h3>1\. Budget<\/h3>/);
  assert.match(html, /<strong>Text<\/strong>/);
  assert.match(html, /<h2>Offene Aufgaben<\/h2>/);
  assert.match(html, /body \{ color: red \}/);
  assert.doesNotMatch(html, /<script>/);
});

test('rejects invalid template placeholders and keeps scripts and resources blocked', () => {
  for (const template of ['', '<p>Kein Platzhalter</p>', '<p>{{unknown}}</p>', '<p title="{{title}}">Text</p>']) {
    assert.throws(() => validateProtocolTemplate(template), /HTML-Vorlage|Platzhalter/);
  }
  const html = protocolHtml({ title: 'Sitzung', date: '', attendance: [], points: [] }, '',
    [], '<main><h1>{{title}}</h1><script>alert(1)</script><img src="https://example.com/image.png" onerror="bad()"></main>');
  assert.doesNotMatch(html, /<script>|onerror|src="https:/);
  assert.match(html, /default-src 'none'/);
});

test('example template includes earlier open tasks when provided', () => {
  const template = fs.readFileSync(path.join(__dirname, '../docs/meeting-template-example.html'), 'utf8');
  validateProtocolTemplate(template);
  const meeting = { title: 'Aktuell', date: '', attendance: [], points: [] };
  const earlier = { title: 'Früher', date: '', points: [
    { headline: 'Planung', tasks: [{ description: 'Vorbereiten', responsible: 'Alex', done: false }] }
  ] };
  assert.doesNotMatch(protocolHtml(meeting, '', [], template), /Vorbereiten/);
  assert.match(protocolHtml(meeting, '', [earlier], template), /Vorbereiten/);
});

test('preserves task description line breaks as escaped text in both protocol sections', () => {
  const meeting = { title: 'Sitzung', date: '', attendance: [], points: [
    { headline: 'Planung', type: 'discussion', details: '', tasks: [
      { description: 'Erste Zeile\r\n\r\n<zweite Zeile>\nDritte Zeile', responsible: '', done: false }
    ] }
  ] };
  const html = protocolHtml(meeting, '');
  const [points, openTasks] = html.split('<h2>Offene Aufgaben</h2>');
  for (const section of [points, openTasks]) {
    assert.match(section, /Erste Zeile<br><br>&lt;zweite Zeile&gt;<br>Dritte Zeile/);
  }
});

test('protocol labels and statuses are German and stored values are unchanged', () => {
  const meeting = {
    title: 'Sitzung', date: '2026-11-10',
    attendance: Object.keys(de.attendance).map(status => ({ name: 'Alex', status })),
    points: Object.keys(de.pointType).map(type => ({
      headline: 'Punkt', type, details: '**Text**',
      tasks: [{ description: 'Aufgabe', responsible: '', done: false }, { description: 'Fertig', responsible: 'Sam', done: true, completedDate: '2026-11-11' }, { description: 'Alt', responsible: '', done: true }]
    }))
  };
  const html = protocolHtml(meeting, '');
  assert.match(html, /<html lang="de">/);
  assert.match(html, /10\.11\.2026/);
  assert.match(html, /<main><h1>Sitzung — 10\.11\.2026<\/h1>/);
  assert.match(html, /<h2>TOPs<\/h2>/);
  for (const label of [...Object.values(de.attendance), ...Object.values(de.pointType)]) {
    assert.ok(html.includes(label), `Missing label: ${label}`);
  }
  for (const [type, label] of Object.entries(de.pointType)) {
    assert.ok(html.includes(`<span class="type" data-type="${type}">${label}</span></div>`));
  }
  assert.match(html, /<div class="point-heading"><h3>1\. Punkt<\/h3>/);
  assert.match(html, /<h4>Aufgaben<\/h4>/);
  assert.match(html, /<input type="checkbox" disabled="disabled" aria-label="Offen"> Aufgabe <span class="task-pill task-person" data-unassigned="true">Nicht zugewiesen<\/span>/);
  assert.match(html, /<input type="checkbox" disabled="disabled" checked="checked" aria-label="Erledigt"> Fertig <span class="task-pill task-person">Sam<\/span><span class="task-pill task-done" title="Erledigt">11\.11\.2026<\/span><\/li>/);
  assert.match(html, /checked="checked" aria-label="Erledigt"> Alt <span class="task-pill task-person" data-unassigned="true">Nicht zugewiesen<\/span><span class="task-pill task-done" title="Erledigt">Erledigt<\/span><\/li>/);
  assert.doesNotMatch(html, /\[Offen\]|\[Erledigt\]/);
  assert.match(html, /<strong>Text<\/strong>/);
  assert.equal(meeting.points[0].type, 'discussion');
});

test('omits the heading date separator when no date is provided', () => {
  const html = protocolHtml({ title: 'Sitzung', date: '', attendance: [], points: [] }, '');
  assert.match(html, /<main><h1>Sitzung<\/h1>/);
});

test('renders optional recorder in the default protocol and supports it in custom templates', () => {
  const meeting = { title: 'Sitzung', date: '', recorder: 'Alex & <Sam>', attendance: [], points: [] };
  const html = protocolHtml(meeting, '');
  assert.match(html, /<p class="recorder">Protokollführer\/in: Alex &amp; &lt;Sam&gt;<\/p>/);
  assert.doesNotMatch(protocolHtml({ ...meeting, recorder: '  ' }, ''), /class="recorder"/);
  assert.match(protocolHtml(meeting, '', [], '<main>{{recorder}}</main>'),
    /<main>Alex &amp; &lt;Sam&gt;<\/main>/);
  assert.doesNotThrow(() => validateProtocolTemplate('<main>{{recorder}}</main>'));
});

test('renders optional chair safely in the default protocol and custom templates', () => {
  const meeting = { title: 'Sitzung', date: '', chair: ' Alex & <Sam> ', attendance: [], points: [] };
  assert.match(protocolHtml(meeting, ''), /<p class="chair">Sitzungsleitung: Alex &amp; &lt;Sam&gt;<\/p>/);
  for (const chair of [undefined, '', '  ']) {
    assert.doesNotMatch(protocolHtml({ ...meeting, chair }, ''), /class="chair"/);
    assert.match(protocolHtml({ ...meeting, chair }, '', [], '<main>{{chair}}</main>'), /<main><\/main>/);
  }
  assert.match(protocolHtml(meeting, '', [], '<main>{{chair}}</main>'), /<main>Alex &amp; &lt;Sam&gt;<\/main>/);
  assert.doesNotMatch(protocolHtml(meeting, '', [], '<main>{{title}}</main>'), /Sitzungsleitung|Alex/);
  assert.doesNotThrow(() => validateProtocolTemplate('<main>{{chair}}</main>'));
});

test('includes escaped TOP responsibility only when provided', () => {
  const html = protocolHtml({ title: 'Sitzung', date: '', attendance: [], points: [
    { headline: 'Eins', type: 'info', details: '', tasks: [], responsible: 'Alex & <Sam>' },
    { headline: 'Zwei', type: 'info', details: '', tasks: [] },
    { headline: 'Drei', type: 'info', details: '', tasks: [], responsible: '   ' }
  ] }, '');
  assert.match(html, /<h3>1\. Eins \(Alex &amp; &lt;Sam&gt;\)<\/h3>/);
  assert.match(html, /<h3>2\. Zwei<\/h3>/);
  assert.match(html, /<h3>3\. Drei<\/h3>/);
  assert.doesNotMatch(html, /class="point-responsible"/);
});

test('renders decision results and only provided vote counts', () => {
  const base = { headline: 'Punkt', type: 'decision', details: '', tasks: [] };
  const vote = (result, yes = null, no = null, abstain = null) => ({ result, yes, no, abstain });
  const html = protocolHtml({ title: 'Sitzung', date: '', attendance: [], points: [
    { ...base, vote: vote('unanimous_accepted') },
    { ...base, vote: vote('unanimous_rejected') },
    { ...base, vote: vote('accepted', 5, 1, 0) },
    { ...base, vote: vote('rejected', null, 2, null) },
    { ...base, vote: vote('accepted') },
    { ...base, vote: vote('') },
    { ...base, type: 'info', vote: vote('accepted', 3, 0, 0) },
    base
  ] }, '');
  assert.match(html, /data-result="unanimous_accepted">Abstimmung: Einstimmig angenommen/);
  assert.match(html, /data-result="unanimous_rejected">Abstimmung: Einstimmig abgelehnt/);
  assert.match(html, /data-result="accepted">Abstimmung: Angenommen mit 5 Ja-Stimmen, 1 Gegenstimmen, 0 Enthaltungen/);
  assert.match(html, /data-result="rejected">Abstimmung: Abgelehnt mit 2 Gegenstimmen/);
  assert.match(html, /data-result="accepted">Abstimmung: Angenommen<\/span>/);
  assert.equal((html.match(/class="vote-result"/g) || []).length, 5);
});

test('protocol escapes user content and strips unsafe Markdown', () => {
  const html = protocolHtml({
    title: '<script>bad</script>', date: '', attendance: [],
    points: [{ headline: '<img>', type: 'info', details: '<script>alert(1)</script>', tasks: [
      { description: '<img onerror="bad">', responsible: '<script>bad</script>', done: false }
    ] }]
  }, '');
  assert.match(html, /&lt;script&gt;bad&lt;\/script&gt;/);
  assert.match(html, /&lt;img&gt;/);
  assert.match(html, /&lt;img onerror=&quot;bad&quot;&gt; <span class="task-pill task-person">&lt;script&gt;bad&lt;\/script&gt;<\/span>/);
  assert.doesNotMatch(html, /<script>/);
});

test('groups attendance by status without losing names or rendering empty groups', () => {
  const meeting = {
    title: 'Sitzung', date: '', points: [], attendance: [
      { name: 'Sam & <Alex>', status: 'excused' },
      { name: 'Alex', status: 'attending' },
      { name: 'Kim', status: 'excused' },
      { name: 'Jo', status: 'attending' }
    ]
  };
  const original = structuredClone(meeting);
  const html = protocolHtml(meeting, '');
  assert.match(html, /<p class="attendance-group"><strong>Anwesend:<\/strong> Alex, Jo<\/p>/);
  assert.match(html, /<p class="attendance-group"><strong>Entschuldigt abwesend:<\/strong> Sam &amp; &lt;Alex&gt;, Kim<\/p>/);
  assert.doesNotMatch(html, /Unentschuldigt abwesend/);
  assert.equal((html.match(/class="attendance-group"/g) || []).length, 2);
  assert.deepEqual(meeting, original);
  const empty = protocolHtml({ ...meeting, attendance: [] }, '');
  assert.match(empty, /<p>Keine Anwesenheit erfasst\.<\/p>/);
  assert.doesNotMatch(empty, /class="attendance-group"/);
  const allStatuses = protocolHtml({ ...meeting, attendance: [
    { name: 'Alex', status: 'attending' },
    { name: 'Sam', status: 'excused' },
    { name: 'Kim', status: 'unexcused' }
  ] }, '');
  assert.match(allStatuses, /<strong>Unentschuldigt abwesend:<\/strong> Kim/);
});

test('protocol displays Markdown checklists as disabled checkboxes', () => {
  const html = protocolHtml({
    title: 'Sitzung', date: '', attendance: [],
    points: [{ headline: 'Punkt', type: 'info', details: '- [ ] Offen\n- [x] Fertig', tasks: [] }]
  }, '');
  assert.match(html, /<input type="checkbox" disabled="disabled"\s*\/?> Offen/);
  assert.match(html, /<input type="checkbox" disabled="disabled" checked="checked"\s*\/?> Fertig/);
});

test('renders underlined and struck-through Markdown without unsafe attributes', () => {
  const html = protocolHtml({ title: 'Sitzung', date: '', attendance: [], points: [
    { headline: 'Punkt', type: 'info', details: '<u onclick="bad()">Unterstrichen</u> und ~~Durchgestrichen~~', tasks: [] }
  ] }, '');
  assert.match(html, /<u>Unterstrichen<\/u> und <del>Durchgestrichen<\/del>/);
  assert.doesNotMatch(html, /onclick/);
});

test('protocol includes optional task deadlines', () => {
  const html = protocolHtml({
    title: 'Sitzung', date: '', attendance: [],
    points: [{ headline: 'Punkt', type: 'info', details: '', tasks: [
      { description: 'Mit Frist', responsible: '', done: false, dueDate: '2026-11-10' },
      { description: 'Ohne Frist', responsible: 'Alex; Sam &, alex', done: false }
    ] }]
  }, '');
  assert.match(html, /Mit Frist <span class="task-pill task-person" data-unassigned="true">Nicht zugewiesen<\/span><span class="task-pill task-due" title="Fällig">10\.11\.2026<\/span><\/li>/);
  assert.match(html, /Ohne Frist <span class="task-pill task-person">Alex<\/span><span class="task-pill task-person">Sam &amp;<\/span><\/li>/);
});

test('styles task pills even when a custom stylesheet omits them, while letting it override', () => {
  const html = protocolHtml({ title: 'Sitzung', date: '', attendance: [], points: [] }, '.task-due { color: red; }');
  const base = html.indexOf('.task-pill {');
  assert.ok(base > 0, 'Missing base task pill styles');
  for (const kind of ['person', 'due', 'done']) assert.match(html, new RegExp(`\\.task-${kind}::before \\{[^}]*url\\("data:image/svg\\+xml,`));
  assert.ok(base < html.indexOf('.task-due { color: red; }'), 'Custom stylesheet must come after the base pill styles');
});

test('groups open tasks by responsible person at the end of the protocol', () => {
  const meeting = { title: 'Aktuell & <Sitzung>', date: '2026-11-10', attendance: [], points: [
    { headline: 'Planung', type: 'discussion', details: '', tasks: [
      { description: 'Gemeinsam <testen>', responsible: ' Alex, Sam; alex ; ', done: false, dueDate: '2026-11-20' },
      { description: 'Ohne Person', responsible: ' , ; ', done: false },
      { description: 'Bereits erledigt', responsible: 'Alex', done: true }
    ] }
  ] };
  const earlier = { title: 'Früher', date: '2026-10-01', points: [
    { headline: 'Alt', tasks: [{ description: 'Offen früher', responsible: 'sam', done: false }] }
  ] };
  const html = protocolHtml(meeting, '', [earlier]);
  const summary = html.slice(html.lastIndexOf('<h2>Offene Aufgaben</h2>'));
  assert.ok(html.indexOf('<h2>Offene Aufgaben</h2>') > html.indexOf('<h2>TOPs</h2>'));
  assert.equal((summary.match(/Gemeinsam &lt;testen&gt;/g) || []).length, 2);
  assert.equal((summary.match(/<h3>Alex<\/h3>/g) || []).length, 1);
  assert.equal((summary.match(/<h3>Sam<\/h3>/g) || []).length, 1);
  assert.match(summary, /<h3>Nicht zugewiesen<\/h3>/);
  assert.match(summary, /Offen früher — Alt \(Früher, 01\.10\.2026\)/);
  assert.match(summary, /Planung \(Aktuell &amp; &lt;Sitzung&gt;, 10\.11\.2026\) <span class="task-pill task-due" title="Fällig">20\.11\.2026<\/span>/);
  assert.doesNotMatch(summary, /Bereits erledigt/);
  assert.match(protocolHtml({ ...meeting, points: [] }, ''), /<h2>Offene Aufgaben<\/h2><p>Keine offenen Aufgaben\.<\/p>/);
});

test('keeps CSS inside the stylesheet and blocks external resources', () => {
  const html = protocolHtml({ title: 'Sitzung', date: '', attendance: [], points: [] },
    'body::after { content: "</style><script>bad</script>"; }');
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /default-src 'none'/);
  assert.match(html, /<\\\/style>/);
  assert.doesNotMatch(html, /<\/style><script>/);
});

test('adds safe page headers and numbered footers for every protocol', () => {
  const html = protocolHtml({ title: '</style><script>bad</script>', date: '2026-11-10', attendance: [], points: [] }, '');
  assert.match(html, /@top-left \{ content: /);
  assert.match(html, /@bottom-left \{ content: /);
  assert.match(html, /@bottom-right \{ content: "Seite " counter\(page\) " von " counter\(pages\)/);
  assert.match(html, /\\3c \\2f \\73 \\74 \\79 \\6c \\65 \\3e /);
  assert.doesNotMatch(html, /<\/style><script>/);
  assert.doesNotMatch(html, /<header\b/);
});
