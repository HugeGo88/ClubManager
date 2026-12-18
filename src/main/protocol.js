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

function openTasksHtml(meetings) {
  const groups = new Map();
  for (const meeting of meetings) {
    for (const point of meeting.points) {
      for (const task of point.tasks) {
        if (task.done) continue;
        const names = task.responsible.split(/[,;]/).map(name => name.trim()).filter(Boolean);
        const seen = new Set();
        for (const name of names.length ? names : [de.unassigned]) {
          const key = name.toLocaleLowerCase('de');
          if (seen.has(key)) continue;
          seen.add(key);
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
      `${task.dueDate ? ` — Fällig: ${escapeHtml(formatDate(task.dueDate))}` : ''}</li>`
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
      `<li><input type="checkbox" disabled="disabled"${task.done ? ' checked="checked"' : ''} aria-label="${task.done ? 'Erledigt' : 'Offen'}"> ${taskDescriptionHtml(task.description)} — ${escapeHtml(task.responsible || de.unassigned)}${task.dueDate ? ` — Fällig: ${escapeHtml(formatDate(task.dueDate))}` : ''}${task.done && task.completedDate ? ` — Erledigt am: ${escapeHtml(formatDate(task.completedDate))}` : ''}</li>`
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
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"><style>${pageLayout}</style><style>${css.replace(/<\/style/gi, '<\\/style')}</style></head>
    <body>${body}</body></html>`;
}

module.exports = { protocolHtml, validateProtocolTemplate, escapeHtml, markdown, renderTemplate };
