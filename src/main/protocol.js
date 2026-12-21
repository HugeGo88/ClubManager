const { marked } = require('marked');
const sanitizeHtml = require('sanitize-html');
const de = require('../shared/de');
const { formatDate } = require('../shared/dates');

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

function taskDescriptionHtml(description) {
  return escapeHtml(description).replace(/\r\n?|\n/g, '<br>');
}

function markdown(value) {
  return sanitizeHtml(marked.parse(value), {
    allowedTags: ['p', 'br', 'strong', 'em', 'u', 'del', 'ul', 'ol', 'li', 'blockquote', 'code', 'pre', 'h1', 'h2', 'h3', 'h4', 'hr', 'input'],
    allowedAttributes: { input: ['type', 'checked', 'disabled'] },
    transformTags: {
      input: (tagName, attributes) => attributes.type === 'checkbox'
        ? { tagName: 'input', attribs: { type: 'checkbox', disabled: 'disabled', ...(Object.hasOwn(attributes, 'checked') ? { checked: 'checked' } : {}) } }
        : { tagName: 'span', attribs: {} }
    }
  });
}

function cssString(value) {
  return `"${Array.from(value, char => `\\${char.codePointAt(0).toString(16)} `).join('')}"`;
}

function svgIcon(color, shape) {
  return `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E${shape.replaceAll('COLOR', color.replace('#', '%23'))}%3C/svg%3E")`;
}

const PERSON_ICON = "%3Ccircle cx='8' cy='4.8' r='3' fill='COLOR'/%3E%3Cpath d='M2 15c0-3.6 2.7-5.6 6-5.6s6 2 6 5.6z' fill='COLOR'/%3E";
const CALENDAR_ICON = "%3Crect x='1.75' y='2.75' width='12.5' height='11.5' rx='1.75' fill='none' stroke='COLOR' stroke-width='1.5'/%3E%3Cpath d='M1.75 6.5h12.5M5 1v3.5M11 1v3.5' stroke='COLOR' stroke-width='1.5' stroke-linecap='round'/%3E";
const CHECK_ICON = "%3Cpath d='M2.5 8.5l3.5 3.5 7.5-8' fill='none' stroke='COLOR' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'/%3E";

// Always included before the (possibly custom) stylesheet so older custom CSS still shows pills.
const TASK_PILL_CSS = `.task-pill { display: inline-block; max-width: 100%; margin: 0.1em 0 0.1em 0.4em; border-radius: 999px; padding: 0.1em 0.6em; font-size: 9pt; font-weight: bold; line-height: 1.4; overflow-wrap: anywhere; vertical-align: baseline; }
.task-pill::before { content: ""; display: inline-block; width: 1em; height: 1em; margin-right: 0.3em; vertical-align: -0.15em; background: center / contain no-repeat; }
.task-person { color: #174581; background: #dceaff; }
.task-person::before { background-image: ${svgIcon('#174581', PERSON_ICON)}; }
.task-person[data-unassigned="true"] { color: #364152; background: #e7ebf0; }
.task-person[data-unassigned="true"]::before { background-image: ${svgIcon('#364152', PERSON_ICON)}; }
.task-due { color: #724316; background: #fff0cf; }
.task-due::before { background-image: ${svgIcon('#724316', CALENDAR_ICON)}; }
.task-done { color: #125c36; background: #d9f3e3; }
.task-done::before { background-image: ${svgIcon('#125c36', CHECK_ICON)}; }`;

function responsibleNames(responsible) {
  const seen = new Set();
  return String(responsible || '').split(/[,;]/).map(name => name.trim()).filter(name => {
    const key = name.toLocaleLowerCase('de');
    if (!name || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function taskPeoplePills(responsible) {
  const names = responsibleNames(responsible);
  return names.length
    ? names.map(name => `<span class="task-pill task-person">${escapeHtml(name)}</span>`).join('')
    : `<span class="task-pill task-person" data-unassigned="true">${escapeHtml(de.unassigned)}</span>`;
}

function taskDuePill(task) {
  return task.dueDate ? `<span class="task-pill task-due" title="Fällig">${escapeHtml(formatDate(task.dueDate))}</span>` : '';
}

function taskDonePill(task) {
  if (!task.done) return '';
  return `<span class="task-pill task-done" title="Erledigt">${task.completedDate ? escapeHtml(formatDate(task.completedDate)) : 'Erledigt'}</span>`;
}

function openTasksHtml(meetings) {
  const groups = new Map();
  for (const meeting of meetings) {
    for (const point of meeting.points) {
      for (const task of point.tasks) {
        if (task.done) continue;
        const names = responsibleNames(task.responsible);
        for (const name of names.length ? names : [de.unassigned]) {
          const key = name.toLocaleLowerCase('de');
          if (!groups.has(key)) groups.set(key, { name, tasks: [] });
          groups.get(key).tasks.push({ meeting, point, task });
        }
      }
    }
  }
  const sorted = [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, 'de', { sensitivity: 'base' }));
  return `<h2>Offene Aufgaben</h2>${sorted.length ? sorted.map(({ name, tasks }) =>
    `<div class="open-task-group"><h3>${escapeHtml(name)}</h3><ul class="protocol-tasks">${tasks.map(({ meeting, point, task }) =>
      `<li><input type="checkbox" disabled="disabled" aria-label="Offen"> ${taskDescriptionHtml(task.description || 'Aufgabe ohne Titel')}` +
      ` — ${escapeHtml(point.headline || 'TOP ohne Titel')} (${escapeHtml(meeting.title || 'Sitzung ohne Titel')}${meeting.date ? `, ${escapeHtml(formatDate(meeting.date))}` : ''})` +
      `${task.dueDate ? ` ${taskDuePill(task)}` : ''}</li>`
    ).join('')}</ul></div>`).join('') : '<p>Keine offenen Aufgaben.</p>'}`;
}

function renderTemplate(template, values) {
  if (typeof template !== 'string' || !template.trim()) throw new Error('Die HTML-Vorlage ist leer.');
  const placeholders = [...template.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)];
  if (!placeholders.length) throw new Error('Die HTML-Vorlage muss mindestens einen Platzhalter enthalten.');
  for (const match of placeholders) {
    if (!Object.hasOwn(values, match[1])) throw new Error(`Unbekannter Platzhalter in der HTML-Vorlage: ${match[1]}`);
  }
  let inserted = 0;
  const html = sanitizeHtml(template, {
    allowedTags: [...sanitizeHtml.defaults.allowedTags, 'main', 'header', 'footer', 'section', 'article', 'img'],
    allowedAttributes: { '*': ['class', 'id'], img: ['src', 'alt', 'width', 'height'] },
    allowedSchemes: ['data'],
    disallowedTagsMode: 'escape',
    textFilter(text) {
      return text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (match, name) => {
        if (!Object.hasOwn(values, name)) return match;
        inserted++;
        return values[name];
      });
    }
  });
  if (inserted !== placeholders.length) {
    throw new Error('Platzhalter müssen im Text der HTML-Vorlage stehen, nicht in Attributen oder nicht unterstützten Elementen.');
  }
  return html;
}

function validateProtocolTemplate(template) {
  renderTemplate(template, { title: '', date: '', chair: '', recorder: '', attendance: '', points: '', open_tasks: '' });
}

function protocolHtml(meeting, css, earlierMeetings = [], template = null) {
  const attendance = Object.entries(de.attendance).map(([status, label]) => {
    const names = meeting.attendance.filter(person => person.status === status).map(person => escapeHtml(person.name));
    return names.length ? `<p class="attendance-group"><strong>${escapeHtml(label)}:</strong> ${names.join(', ')}</p>` : '';
  }).join('');
  const points = meeting.points.map((point, index) => {
    let vote = '';
    if (point.type === 'decision' && point.vote?.result) {
      const result = point.vote.result;
      const description = de.voteDescription(point.vote);
      vote = `<p class="vote-result"><span class="vote-badge" data-result="${escapeHtml(result)}">Abstimmung: ${escapeHtml(description)}</span></p>`;
    }
    return `
    <section><div class="point-heading"><h3>${index + 1}. ${escapeHtml(point.headline)}${point.responsible?.trim() ? ` (${escapeHtml(point.responsible.trim())})` : ''}</h3>
    <span class="type" data-type="${escapeHtml(point.type)}">${escapeHtml(de.pointType[point.type])}</span></div>${markdown(point.details)}${vote}
    ${point.tasks.length ? `<h4>Aufgaben</h4><ul class="protocol-tasks">${point.tasks.map(task =>
      `<li><input type="checkbox" disabled="disabled"${task.done ? ' checked="checked"' : ''} aria-label="${task.done ? 'Erledigt' : 'Offen'}"> ${taskDescriptionHtml(task.description)} ${taskPeoplePills(task.responsible)}${taskDuePill(task)}${taskDonePill(task)}</li>`
    ).join('')}</ul>` : ''}</section>`;
  }).join('');
  const date = formatDate(meeting.date);
  const chair = meeting.chair?.trim() ? escapeHtml(meeting.chair.trim()) : '';
  const recorder = meeting.recorder?.trim() ? escapeHtml(meeting.recorder.trim()) : '';
  const attendanceContent = attendance || '<p>Keine Anwesenheit erfasst.</p>';
  const pointsContent = points || '<p>Keine TOPs vorhanden.</p>';
  const openTasks = openTasksHtml([meeting, ...earlierMeetings]);
  const body = template === null
    ? `<main><h1>${escapeHtml(meeting.title)}${date ? ` — ${escapeHtml(date)}` : ''}</h1>
    ${chair ? `<p class="chair">Sitzungsleitung: ${chair}</p>` : ''}
    ${recorder ? `<p class="recorder">Protokollführer/in: ${recorder}</p>` : ''}
    <h2>Anwesenheit</h2>${attendanceContent}
    <h2>TOPs</h2>${pointsContent}
    ${openTasks}</main>`
    : renderTemplate(template, {
      title: escapeHtml(meeting.title), date: escapeHtml(date), chair, recorder,
      attendance: attendanceContent, points: pointsContent, open_tasks: openTasks
    });
  const pageLayout = `@page {
    size: A4;
    margin: 20mm;
    @top-left { content: ${cssString(meeting.title)}; font: 9pt sans-serif; }
    @bottom-left { content: ${cssString(date)}; font: 9pt sans-serif; }
    @bottom-right { content: "Seite " counter(page) " von " counter(pages); font: 9pt sans-serif; }
  }`;
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"><style>${pageLayout}</style><style>${TASK_PILL_CSS}</style><style>${css.replace(/<\/style/gi, '<\\/style')}</style></head>
    <body>${body}</body></html>`;
}

module.exports = { protocolHtml, validateProtocolTemplate, escapeHtml, markdown, renderTemplate };
