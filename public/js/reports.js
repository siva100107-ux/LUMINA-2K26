// LUMINA 2K26 — report builders and PDF / Excel exporters.
// Shared by the Admin Reports module, Final Results (admin) and the public
// Final Results exports. When Final Results are published, reports are built
// from the immutable published snapshot (official); otherwise from live data
// and clearly labelled provisional.

import { t } from './i18n.js';
import {
  buildLiveStandings,
  computeRanks,
  computeEventStandings,
  compareTeams,
  sortTeams,
  round2,
  formatMarks,
} from './lib/scoring.js';
import { esc, formatDateTime, formatDate } from './ui.js';

const BRAND = 'LUMINA 2K26';

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------
function pad(n) {
  return String(n).padStart(2, '0');
}

/** YYYYMMDD in IST for file names. */
export function dateSlugIST(date = new Date()) {
  const d = new Date(date.getTime() + 330 * 60 * 1000);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
}

export function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'report';
}

function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function isOfficial(model) {
  return !!(model && model.official === true);
}

export function statusLabel(model, tFn = t) {
  return isOfficial(model) ? tFn('rep.official', { v: model.version }) : tFn('rep.provisional');
}

function reportTitle(model, tFn = t) {
  if (model.kind === 'team') return tFn('rep.teamSingular', { team: model.team.name });
  if (model.kind === 'event') return tFn('rep.eventSingular', { event: model.event.name });
  return model.finalExport ? tFn('pub.finalTitle') : tFn('rep.completeReport');
}

// ---------------------------------------------------------------------------
// Model builders
// ---------------------------------------------------------------------------
function normalizeSnapshot({ snapshot, version, competitionName, generatedAt, finalExport = false }) {
  const events = (snapshot.events || []).map((e) => ({
    id: e.id,
    name: e.name || '',
    category: e.category || 'Cultural',
    active: e.active !== false,
    maxMarks: isNum(e.maxMarks) ? e.maxMarks : 50,
    minMarks: isNum(e.minMarks) ? e.minMarks : 0,
    order: isNum(e.order) ? e.order : 0,
  }));
  const teams = (snapshot.teams || []).map((row) => {
    const marks = {};
    let pendingEvents = 0;
    let completedEvents = 0;
    for (const ev of events) {
      const m = row.marks ? row.marks[ev.id] : null;
      if (isNum(m)) {
        marks[ev.id] = m;
        completedEvents += 1;
      } else {
        marks[ev.id] = null;
        pendingEvents += 1;
      }
    }
    return {
      id: row.id,
      name: row.name || '',
      color: null,
      marks,
      total: round2(isNum(row.total) ? row.total : 0),
      rank: isNum(row.rank) ? row.rank : null,
      pendingEvents: isNum(row.pendingEvents) ? row.pendingEvents : pendingEvents,
      completedEvents: isNum(row.completedEvents) ? row.completedEvents : completedEvents,
      totalEvents: events.length,
      pending: (isNum(row.pendingEvents) ? row.pendingEvents : pendingEvents) > 0,
    };
  });
  return {
    kind: 'complete',
    finalExport,
    official: true,
    version: version || 1,
    competitionName: competitionName || snapshot.competitionName || BRAND,
    generatedAt,
    snapshotGeneratedAt: snapshot.generatedAt || null,
    events,
    teams,
  };
}

/**
 * Complete competition report. Uses the published Final Results snapshot when
 * available (official) and falls back to real-time standings (provisional).
 */
export function buildCompleteReport({
  teams = [],
  events = [],
  scores = [],
  finalResults = null,
  competitionName = BRAND,
  generatedAt = new Date(),
  finalExport = false,
} = {}) {
  const fr = finalResults;
  if (fr && fr.published === true && fr.snapshot && Array.isArray(fr.snapshot.teams) && Array.isArray(fr.snapshot.events)) {
    return normalizeSnapshot({
      snapshot: fr.snapshot,
      version: fr.version || 1,
      competitionName: competitionName || fr.snapshot.competitionName || BRAND,
      generatedAt,
      finalExport,
    });
  }

  const sortedEvents = [...events]
    .filter((e) => e.active !== false)
    .sort(compareTeams)
    .map((e) => ({
      id: e.id,
      name: e.name || '',
      category: e.category || 'Cultural',
      active: true,
      maxMarks: isNum(e.maxMarks) ? e.maxMarks : 50,
      minMarks: isNum(e.minMarks) ? e.minMarks : 0,
      order: isNum(e.order) ? e.order : 0,
      judgeId: e.judgeId || null,
    }));
  const live = buildLiveStandings({ teams, events, scores });
  const rows = live.rows.map((r) => ({
    id: r.teamId,
    name: r.name || '',
    color: r.color || null,
    marks: r.marks,
    total: round2(r.total),
    rank: r.rank,
    pendingEvents: r.pendingEvents,
    completedEvents: r.completedEvents,
    totalEvents: sortedEvents.length,
    pending: r.pendingEvents > 0,
  }));
  rows.sort((a, b) => (a.rank || 1e9) - (b.rank || 1e9) || String(a.name).localeCompare(String(b.name), 'en', { sensitivity: 'base' }));
  return {
    kind: 'complete',
    finalExport,
    official: false,
    version: fr && fr.version ? fr.version : null,
    competitionName: (fr && fr.snapshot && fr.snapshot.competitionName) || competitionName || BRAND,
    generatedAt,
    snapshotGeneratedAt: null,
    events: sortedEvents,
    teams: rows,
  };
}

/** Team-wise report derived from the complete report (same official source). */
export function buildTeamReport(opts = {}) {
  const { teamId } = opts;
  const base = buildCompleteReport(opts);
  const team = base.teams.find((row) => row.id === teamId) || null;
  if (!team) return null;
  return { ...base, kind: 'team', team };
}

function eventRowsFromMarks(teams, eventId) {
  const rows = teams.map((team) => {
    const m = team.marks ? team.marks[eventId] : null;
    const has = isNum(m);
    return {
      teamId: team.id,
      name: team.name,
      color: team.color || null,
      marks: has ? m : null,
      pending: !has,
      total: has ? m : 0,
    };
  });
  const scored = computeRanks(rows.filter((r) => !r.pending));
  const pending = rows.filter((r) => r.pending).map((r) => ({ ...r, rank: null }));
  return [...scored, ...pending];
}

/**
 * Event-wise report. Official event rankings are computed from the published
 * snapshot marks; provisional rankings come straight from live scores.
 */
export function buildEventReport({
  teams = [],
  events = [],
  scores = [],
  finalResults = null,
  competitionName = BRAND,
  generatedAt = new Date(),
  eventId,
  eventMeta = null,
} = {}) {
  const complete = buildCompleteReport({ teams, events, scores, finalResults, competitionName, generatedAt });
  const official = complete.official;
  const evFromModel = complete.events.find((e) => e.id === eventId) || null;

  let eventInfo;
  let rows;
  if (official) {
    if (!evFromModel) return null;
    const liveEv = (events || []).find((e) => e.id === eventId) || eventMeta || null;
    eventInfo = {
      id: evFromModel.id,
      name: evFromModel.name,
      maxMarks: evFromModel.maxMarks,
      judgeName: (eventMeta && eventMeta.judgeName) || (liveEv && liveEv.judgeName) || '',
    };
    rows = eventRowsFromMarks(complete.teams, eventId);
  } else {
    const liveEvents = sortTeams(events || []);
    const ev = liveEvents.find((e) => e.id === eventId);
    if (!ev) return null;
    const liveTeams = sortTeams(teams || []);
    const colorById = new Map(liveTeams.map((tm) => [tm.id, tm.color || null]));
    const eventScores = (scores || []).filter((s) => s.eventId === eventId);
    rows = computeEventStandings(liveTeams, eventScores).map((r) => ({
      teamId: r.teamId,
      name: r.name,
      color: colorById.get(r.teamId) || null,
      marks: r.marks,
      pending: r.pending,
      rank: r.pending ? null : r.rank,
    }));
    eventInfo = {
      id: ev.id,
      name: ev.name,
      maxMarks: isNum(ev.maxMarks) ? ev.maxMarks : 50,
      judgeName: (eventMeta && eventMeta.judgeName) || '',
    };
  }
  const scoredCount = rows.filter((r) => !r.pending).length;
  const pendingCount = rows.length - scoredCount;
  return {
    kind: 'event',
    finalExport: false,
    official,
    version: complete.version,
    competitionName: complete.competitionName,
    generatedAt,
    events: complete.events,
    teams: complete.teams,
    event: eventInfo,
    eventRows: rows,
    teamCount: rows.length,
    scoredCount,
    pendingCount,
    eventComplete: rows.length > 0 && pendingCount === 0,
  };
}

/** Public Final Results export: official snapshot if published, else provisional live. */
export function buildPublicFinalReport({ teams = [], events = [], scores = [], results = null, competitionName = BRAND, generatedAt = new Date() } = {}) {
  if (results && results.published === true && results.snapshot) {
    return normalizeSnapshot({ snapshot: results.snapshot, version: results.version || 1, competitionName, generatedAt, finalExport: true });
  }
  return buildCompleteReport({ teams, events, scores, finalResults: null, competitionName, generatedAt, finalExport: true });
}

function fileStem(model) {
  let stem;
  if (model.finalExport) {
    stem = model.official ? `lumina-2k26-final-results-v${model.version || 1}` : 'lumina-2k26-final-results-provisional';
  } else if (model.kind === 'team') {
    stem = `lumina-2k26-team-report-${slugify(model.team.name)}${model.official ? '-official' : ''}`;
  } else if (model.kind === 'event') {
    stem = `lumina-2k26-event-report-${slugify(model.event.name)}${model.official ? '-official' : ''}`;
  } else {
    stem = `lumina-2k26-complete-report${model.official ? '-official' : ''}`;
  }
  return `${stem}-${dateSlugIST(model.generatedAt)}`;
}

function rankText(rank, tFn = t) {
  if (rank === null || rank === undefined) return tFn('rep.pending');
  return String(rank);
}

// ---------------------------------------------------------------------------
// HTML preview
// ---------------------------------------------------------------------------
function marksHtml(marks, tFn) {
  if (marks === null || marks === undefined) return `<span class="muted">${esc(tFn('rep.pending'))}</span>`;
  return esc(formatMarks(marks));
}

function statusHtml(pending, tFn) {
  return pending ? `<span class="badge badge-pending">${esc(tFn('rep.pending'))}</span>` : `<span class="badge badge-success">${esc(tFn('rep.completed'))}</span>`;
}

/** Renders the report document as HTML for the on-screen preview. */
export function renderReportHtml(model, tFn = t) {
  if (!model) return '';
  const title = reportTitle(model, tFn);
  const gen = tFn('rep.generatedAt');
  const status = statusLabel(model, tFn);
  const pieces = [];

  pieces.push(`<div class="report-doc-head">
    <div>
      <div class="rd-brand">${esc(BRAND)}</div>
      <div class="small muted">${esc(model.competitionName || BRAND)}</div>
      <div class="rd-title" style="margin-top:8px">${esc(title)}</div>
    </div>
    <div class="rd-date">
      <span class="badge ${model.official ? 'badge-success' : 'badge-warn'}">${esc(status)}</span>
      <div style="margin-top:6px">${esc(gen)}</div>
      <div>${esc(formatDateTime(model.generatedAt))}</div>
    </div>
  </div>`);

  if (!model.official) {
    pieces.push(`<div class="pill-note warn" style="margin-bottom:10px">${esc(tFn('rep.notReleasedNote'))}</div>`);
  }

  if (model.kind === 'team') {
    const team = model.team;
    pieces.push(`<div class="report-summary">
      ${summaryChip(tFn('rep.team'), team.name)}
      ${summaryChip(tFn('rep.totals'), formatMarks(team.total))}
      ${summaryChip(tFn('rep.rank'), rankText(team.rank, tFn))}
      ${summaryChip(tFn('rep.totalEvents'), String(model.events.length))}
    </div>`);
    pieces.push(`<h4>${esc(tFn('rep.marksMatrix'))}</h4>`);
    pieces.push(`<table class="report-table"><thead><tr>
      <th>${esc(tFn('rep.event'))}</th><th class="num">${esc(tFn('common.max'))}</th><th class="num">${esc(tFn('rep.marks'))}</th><th>${esc(tFn('rep.status'))}</th>
    </tr></thead><tbody>`);
    for (const ev of model.events) {
      const m = team.marks[ev.id];
      pieces.push(`<tr><td>${esc(ev.name)}</td><td class="num">${esc(String(ev.maxMarks))}</td><td class="num">${marksHtml(m, tFn)}</td><td>${statusHtml(!isNum(m), tFn)}</td></tr>`);
    }
    pieces.push(`<tr><td><strong>${esc(tFn('rep.totals'))}</strong></td><td></td><td class="num"><strong>${esc(formatMarks(team.total))}</strong></td><td>${statusHtml(team.pending, tFn)}</td></tr>`);
    pieces.push('</tbody></table>');
  } else if (model.kind === 'event') {
    const ev = model.event;
    pieces.push(`<div class="report-summary">
      ${summaryChip(tFn('rep.event'), ev.name)}
      ${ev.judgeName ? summaryChip(tFn('rep.assignedJudge'), ev.judgeName) : ''}
      ${summaryChip(tFn('common.max'), String(ev.maxMarks))}
      ${summaryChip(tFn('rep.completed'), `${model.scoredCount} / ${model.teamCount}`)}
      ${summaryChip(tFn('rep.pending'), String(model.pendingCount))}
    </div>`);
    pieces.push(`<table class="report-table"><thead><tr>
      <th>${esc(tFn('rep.rank'))}</th><th>${esc(tFn('rep.team'))}</th><th class="num">${esc(tFn('rep.marks'))}</th><th>${esc(tFn('rep.status'))}</th>
    </tr></thead><tbody>`);
    for (const row of model.eventRows) {
      pieces.push(`<tr><td>${esc(rankText(row.rank, tFn))}</td><td>${esc(row.name)}</td><td class="num">${marksHtml(row.marks, tFn)}</td><td>${statusHtml(row.pending, tFn)}</td></tr>`);
    }
    pieces.push('</tbody></table>');
  } else {
    const scoredTeams = model.teams.filter((tm) => !tm.pending).length;
    pieces.push(`<div class="report-summary">
      ${summaryChip(tFn('rep.totalTeams'), String(model.teams.length))}
      ${summaryChip(tFn('rep.totalEvents'), String(model.events.length))}
      ${summaryChip(tFn('rubric') || tFn('rep.completed'), `${scoredTeams} / ${model.teams.length}`)}
    </div>`);

    pieces.push(`<h4>${esc(tFn('rep.finalStandings'))}</h4>`);
    pieces.push(`<table class="report-table"><thead><tr>
      <th>${esc(tFn('rep.rank'))}</th><th>${esc(tFn('rep.team'))}</th><th class="num">${esc(tFn('rep.totals'))}</th><th>${esc(tFn('rep.status'))}</th>
    </tr></thead><tbody>`);
    for (const tm of model.teams) {
      pieces.push(`<tr><td>${esc(rankText(tm.rank, tFn))}</td><td>${esc(tm.name)}</td><td class="num">${esc(formatMarks(tm.total))}</td><td>${statusHtml(tm.pending, tFn)}</td></tr>`);
    }
    pieces.push('</tbody></table>');

    pieces.push(`<h4>${esc(tFn('rep.marksMatrix'))}</h4>`);
    pieces.push(`<table class="report-table"><thead><tr><th>${esc(tFn('rep.team'))}</th>${model.events.map((ev) => `<th class="num">${esc(ev.name)}</th>`).join('')}<th class="num">${esc(tFn('rep.totals'))}</th></tr></thead><tbody>`);
    for (const tm of model.teams) {
      pieces.push(`<tr><td>${esc(tm.name)}</td>${model.events.map((ev) => `<td class="num">${marksHtml(tm.marks[ev.id], tFn)}</td>`).join('')}<td class="num"><strong>${esc(formatMarks(tm.total))}</strong></td></tr>`);
    }
    pieces.push('</tbody></table>');

    pieces.push(`<h4>${esc(tFn('rep.eventResults'))}</h4>`);
    for (const ev of model.events) {
      const rows = eventRowsFromMarks(model.teams, ev.id);
      const liveEv = (model.eventJudges && model.eventJudges[ev.id]) || '';
      pieces.push(`<div class="small" style="margin:10px 0 4px"><strong>${esc(ev.name)}</strong> · ${esc(tFn('common.max'))} ${esc(String(ev.maxMarks))}${liveEv ? ` · ${esc(tFn('rep.assignedJudge'))}: ${esc(liveEv)}` : ''}</div>`);
      pieces.push(`<table class="report-table"><thead><tr><th>${esc(tFn('rep.rank'))}</th><th>${esc(tFn('rep.team'))}</th><th class="num">${esc(tFn('rep.marks'))}</th><th>${esc(tFn('rep.status'))}</th></tr></thead><tbody>`);
      for (const row of rows) {
        pieces.push(`<tr><td>${esc(rankText(row.rank, tFn))}</td><td>${esc(row.name)}</td><td class="num">${marksHtml(row.marks, tFn)}</td><td>${statusHtml(row.pending, tFn)}</td></tr>`);
      }
      pieces.push('</tbody></table>');
    }
  }

  pieces.push(`<div class="report-foot">
    ${esc(tFn('rep.includePending'))}<br/>
    ${model.official ? esc(tFn('rep.official', { v: model.version })) : esc(tFn('rep.liveNote'))}<br/>
    ${esc(tFn('rep.exportHint'))}
  </div>`);

  return `<div class="report-doc">${pieces.join('')}</div>`;
}

function summaryChip(label, value) {
  return `<span class="pill-note"><span class="muted">${esc(label)}:</span> <strong>${esc(value)}</strong></span>`;
}

// ---------------------------------------------------------------------------
// Dynamic vendor loading
// ---------------------------------------------------------------------------
const scriptPromises = new Map();
function loadScript(src) {
  if (scriptPromises.has(src)) return scriptPromises.get(src);
  const p = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(s);
  });
  scriptPromises.set(src, p);
  return p;
}

let pdfLibsPromise = null;
export function ensurePdfLibs() {
  const jspdf = window.jspdf && window.jspdf.jsPDF;
  if (jspdf && jspdf.API && jspdf.API.autoTable) return Promise.resolve();
  if (!pdfLibsPromise) {
    pdfLibsPromise = loadScript('/vendor/jspdf.umd.min.js')
      .then(() => loadScript('/vendor/jspdf.plugin.autotable.min.js'))
      .catch((err) => {
        pdfLibsPromise = null;
        throw err;
      });
  }
  return pdfLibsPromise;
}

let xlsxPromise = null;
export function ensureXlsxLib() {
  if (window.XLSX && window.XLSX.utils) return Promise.resolve();
  if (!xlsxPromise) {
    xlsxPromise = loadScript('/vendor/xlsx.full.min.js').catch((err) => {
      xlsxPromise = null;
      throw err;
    });
  }
  return xlsxPromise;
}

// ---------------------------------------------------------------------------
// PDF export
// ---------------------------------------------------------------------------
function pdfHeader(doc, model, tFn) {
  const margin = 40;
  const pageW = doc.internal.pageSize.getWidth();
  const dateStr = formatDateTime(model.generatedAt);
  const status = statusLabel(model, tFn);
  const title = reportTitle(model, tFn);

  doc.setFillColor(18, 16, 34);
  doc.rect(0, 0, pageW, 108, 'F');
  doc.setFillColor(212, 168, 60);
  doc.rect(0, 106, pageW, 2.5, 'F');

  doc.setTextColor(240, 200, 96);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(21);
  doc.text(BRAND, margin, 40);

  doc.setTextColor(225, 225, 235);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.text(String(model.competitionName || BRAND), margin, 58);

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text(title, margin, 84, { maxWidth: pageW - margin * 2 - 180 });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(205, 205, 220);
  doc.text(status, pageW - margin, 40, { align: 'right' });
  doc.text(`${tFn('rep.generatedAt')}: ${dateStr}`, pageW - margin, 54, { align: 'right' });
  return 122;
}

function pdfFooter(doc, model, tFn) {
  const pageCount = doc.internal.getNumberOfPages();
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  for (let i = 1; i <= pageCount; i += 1) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(130, 130, 145);
    doc.text(`${BRAND} · ${tFn('rep.generatedAt')} ${formatDateTime(model.generatedAt)}`, 40, pageH - 20);
    doc.text(`${i} / ${pageCount}`, pageW - 40, pageH - 20, { align: 'right' });
    if (!model.official) {
      doc.setTextColor(170, 120, 20);
      doc.text(tFn('rep.liveNote'), pageW / 2, pageH - 20, { align: 'center' });
    }
  }
}

const HEAD_STYLES = { fillColor: [30, 27, 58], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8.5, halign: 'left' };
const BASE_STYLES = { fontSize: 8.5, cellPadding: 5, textColor: [40, 40, 52], overflow: 'linebreak' };
const ALT_STYLES = { fillColor: [248, 246, 240] };

function pdfTable(doc, tFn, opts) {
  const auto = typeof doc.autoTable === 'function' ? doc.autoTable.bind(doc) : null;
  if (!auto) throw new Error('PDF table plugin unavailable');
  auto({
    theme: 'grid',
    styles: BASE_STYLES,
    headStyles: HEAD_STYLES,
    alternateRowStyles: ALT_STYLES,
    margin: { left: 40, right: 40, top: 44, bottom: 44 },
    ...opts,
  });
  return doc.lastAutoTable ? doc.lastAutoTable.finalY : opts.startY || 120;
}

function pdfHeadings(doc, tFn, rows) {
  return rows.map(([label, value]) => [label, value]);
}

/**
 * Generates and downloads the PDF for a report model. Returns the file name.
 */
export async function exportReportPdf(model, tFn = t) {
  if (!model) throw new Error('No report data');
  await ensurePdfLibs();
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  let y = pdfHeader(doc, model, tFn);

  const pendingText = tFn('rep.pending');
  const marksText = (m) => (isNum(m) ? formatMarks(m) : pendingText);
  const statusText = (pending) => (pending ? tFn('rep.pending') : tFn('rep.completed'));

  if (model.kind === 'team') {
    const team = model.team;
    y = pdfTable(doc, tFn, {
      startY: y,
      head: [[tFn('rep.summary'), '']],
      body: pdfHeadings(doc, tFn, [
        [tFn('rep.team'), team.name],
        [tFn('rep.totals'), formatMarks(team.total)],
        [tFn('rep.rank'), rankText(team.rank, tFn)],
        [tFn('rep.totalEvents'), String(model.events.length)],
        [tFn('rep.status'), statusText(team.pending)],
      ]),
      columnStyles: { 0: { fontStyle: 'bold', cellWidth: 150 } },
    });
    y = pdfTable(doc, tFn, {
      startY: y + 16,
      head: [[tFn('rep.event'), tFn('common.max'), tFn('rep.marks'), tFn('rep.status')]],
      body: [
        ...model.events.map((ev) => [ev.name, String(ev.maxMarks), marksText(team.marks[ev.id]), statusText(!isNum(team.marks[ev.id]))]),
        [tFn('rep.totals'), '', formatMarks(team.total), statusText(team.pending)],
      ],
      columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right', fontStyle: 'bold' } },
    });
  } else if (model.kind === 'event') {
    const ev = model.event;
    y = pdfTable(doc, tFn, {
      startY: y,
      head: [[tFn('rep.summary'), '']],
      body: pdfHeadings(doc, tFn, [
        [tFn('rep.event'), ev.name],
        ...(ev.judgeName ? [[tFn('rep.assignedJudge'), ev.judgeName]] : []),
        [tFn('common.max'), String(ev.maxMarks)],
        [tFn('rep.completed'), `${model.scoredCount} / ${model.teamCount}`],
        [tFn('rep.pending'), String(model.pendingCount)],
        [tFn('rep.status'), statusText(model.pendingCount > 0)],
      ]),
      columnStyles: { 0: { fontStyle: 'bold', cellWidth: 150 } },
    });
    y = pdfTable(doc, tFn, {
      startY: y + 16,
      head: [[tFn('rep.rank'), tFn('rep.team'), tFn('rep.marks'), tFn('rep.status')]],
      body: model.eventRows.map((row) => [rankText(row.rank, tFn), row.name, marksText(row.marks), statusText(row.pending)]),
      columnStyles: { 0: { cellWidth: 55, halign: 'center' }, 2: { cellWidth: 70, halign: 'right', fontStyle: 'bold' }, 3: { cellWidth: 85 } },
    });
  } else {
    const scoredTeams = model.teams.filter((tm) => !tm.pending).length;
    y = pdfTable(doc, tFn, {
      startY: y,
      head: [[tFn('rep.summary'), '']],
      body: pdfHeadings(doc, tFn, [
        [tFn('rep.totalTeams'), String(model.teams.length)],
        [tFn('rep.totalEvents'), String(model.events.length)],
        [tFn('rep.completed'), `${scoredTeams} / ${model.teams.length}`],
        [tFn('rep.status'), statusLabel(model, tFn)],
        [tFn('rep.generatedAt'), formatDateTime(model.generatedAt)],
      ]),
      columnStyles: { 0: { fontStyle: 'bold', cellWidth: 150 } },
      tableWidth: 300,
      margin: { left: 40, right: pageW - 340, top: 44, bottom: 44 },
    });

    doc.addPage();
    let sectionY = 104;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(30, 27, 58);
    doc.text(tFn('rep.finalStandings'), 40, sectionY - 10);
    y = pdfTable(doc, tFn, {
      startY: sectionY,
      head: [[tFn('rep.rank'), tFn('rep.team'), tFn('rep.totals'), tFn('rep.status')]],
      body: model.teams.map((tm) => [rankText(tm.rank, tFn), tm.name, formatMarks(tm.total), statusText(tm.pending)]),
      columnStyles: { 0: { cellWidth: 55, halign: 'center' }, 2: { cellWidth: 70, halign: 'right', fontStyle: 'bold' }, 3: { cellWidth: 85 } },
    });

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(30, 27, 58);
    doc.text(tFn('rep.marksMatrix'), 40, y + 26);
    y = pdfTable(doc, tFn, {
      startY: y + 34,
      head: [[tFn('rep.team'), ...model.events.map((ev) => `${ev.name} (${ev.maxMarks})`), tFn('rep.totals')]],
      body: model.teams.map((tm) => [
        tm.name,
        ...model.events.map((ev) => marksText(tm.marks[ev.id])),
        formatMarks(tm.total),
      ]),
      styles: { ...BASE_STYLES, fontSize: model.events.length > 6 ? 7 : 8.5 },
      headStyles: { ...HEAD_STYLES, fontSize: model.events.length > 6 ? 7 : 8.5 },
      columnStyles: { 0: { cellWidth: 105 }, [model.events.length + 1]: { fontStyle: 'bold', halign: 'right' } },
    });

    doc.addPage();
    sectionY = 104;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(30, 27, 58);
    doc.text(tFn('rep.eventResults'), 40, sectionY - 10);
    let cursor = sectionY;
    for (const ev of model.events) {
      const rows = eventRowsFromMarks(model.teams, ev.id);
      const liveEv = (model.eventJudges && model.eventJudges[ev.id]) || '';
      const pageH = doc.internal.pageSize.getHeight();
      if (cursor > pageH - 160) {
        doc.addPage();
        cursor = 64;
      }
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.setTextColor(30, 27, 58);
      doc.text(`${ev.name} · ${tFn('common.max')} ${ev.maxMarks}${liveEv ? ` · ${tFn('rep.assignedJudge')}: ${liveEv}` : ''}`, 40, cursor + 8, { maxWidth: pageW - 80 });
      cursor = pdfTable(doc, tFn, {
        startY: cursor + 16,
        head: [[tFn('rep.rank'), tFn('rep.team'), tFn('rep.marks'), tFn('rep.status')]],
        body: rows.map((row) => [rankText(row.rank, tFn), row.name, marksText(row.marks), statusText(row.pending)]),
        columnStyles: { 0: { cellWidth: 55, halign: 'center' }, 2: { cellWidth: 70, halign: 'right', fontStyle: 'bold' }, 3: { cellWidth: 85 } },
      });
      cursor += 30;
    }
  }

  pdfFooter(doc, model, tFn);
  const fileName = `${fileStem(model)}.pdf`;
  doc.save(fileName);
  return fileName;
}

// ---------------------------------------------------------------------------
// Excel export
// ---------------------------------------------------------------------------
function safeSheetName(name) {
  return String(name).replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31) || 'Sheet';
}

function addSheet(XLSX, wb, name, aoa, widths) {
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  if (widths) ws['!cols'] = widths.map((w) => ({ wch: w }));
  XLSX.utils.book_append_sheet(wb, ws, safeSheetName(name));
}

function summaryRows(model, tFn, extra = []) {
  const rows = [
    [BRAND, String(model.competitionName || BRAND)],
    [tFn('rep.preview').replace(/^.*$/, tFn('rep.title')), reportTitle(model, tFn)],
    [tFn('rep.status'), statusLabel(model, tFn)],
    [tFn('rep.generatedAt'), formatDateTime(model.generatedAt)],
    [],
  ];
  rows.push(...extra);
  rows.push([]);
  rows.push([tFn('rep.includePending')]);
  if (!model.official) rows.push([tFn('rep.liveNote')]);
  return rows;
}

/** Generates and downloads the Excel workbook for a report model. */
export async function exportReportExcel(model, tFn = t) {
  if (!model) throw new Error('No report data');
  await ensureXlsxLib();
  const XLSX = window.XLSX;
  const wb = XLSX.utils.book_new();
  const pendingText = tFn('rep.pending');
  const marksCell = (m) => (isNum(m) ? m : pendingText);
  const statusText = (pending) => (pending ? tFn('rep.pending') : tFn('rep.completed'));

  if (model.kind === 'team') {
    const team = model.team;
    addSheet(
      XLSX,
      wb,
      tFn('rep.summary'),
      summaryRows(model, tFn, [
        [tFn('rep.team'), team.name],
        [tFn('rep.totals'), team.total],
        [tFn('rep.rank'), rankText(team.rank, tFn)],
        [tFn('rep.totalEvents'), model.events.length],
        [tFn('rep.status'), statusText(team.pending)],
      ]),
      [30, 46]
    );
    const rows = [
      [BRAND, tFn('rep.teamReport'), team.name],
      [],
      [tFn('rep.event'), tFn('common.max'), tFn('rep.marks'), tFn('rep.status')],
      ...model.events.map((ev) => [ev.name, ev.maxMarks, marksCell(team.marks[ev.id]), statusText(!isNum(team.marks[ev.id]))]),
      [tFn('rep.totals'), '', team.total, statusText(team.pending)],
    ];
    addSheet(XLSX, wb, tFn('rep.teamReport'), rows, [34, 12, 14, 16]);
  } else if (model.kind === 'event') {
    const ev = model.event;
    addSheet(
      XLSX,
      wb,
      tFn('rep.summary'),
      summaryRows(model, tFn, [
        [tFn('rep.event'), ev.name],
        ...(ev.judgeName ? [[tFn('rep.assignedJudge'), ev.judgeName]] : []),
        [tFn('common.max'), ev.maxMarks],
        [tFn('rep.completed'), `${model.scoredCount} / ${model.teamCount}`],
        [tFn('rep.pending'), model.pendingCount],
        [tFn('rep.status'), statusText(model.pendingCount > 0)],
      ]),
      [30, 46]
    );
    const rows = [
      [BRAND, tFn('rep.eventReport'), ev.name],
      [tFn('rep.assignedJudge'), ev.judgeName || '—'],
      [],
      [tFn('rep.rank'), tFn('rep.team'), tFn('rep.marks'), tFn('rep.status')],
      ...model.eventRows.map((row) => [rankText(row.rank, tFn), row.name, marksCell(row.marks), statusText(row.pending)]),
    ];
    addSheet(XLSX, wb, tFn('rep.eventResults'), rows, [12, 34, 14, 16]);
  } else {
    const scoredTeams = model.teams.filter((tm) => !tm.pending).length;
    addSheet(
      XLSX,
      wb,
      tFn('rep.summary'),
      summaryRows(model, tFn, [
        [tFn('rep.totalTeams'), model.teams.length],
        [tFn('rep.totalEvents'), model.events.length],
        [tFn('rep.completed'), `${scoredTeams} / ${model.teams.length}`],
        ...(model.official ? [[tFn('rep.rank'), ''], [tFn('pub.finalTitle'), statusLabel(model, tFn)]] : []),
      ]),
      [30, 46]
    );

    const standings = [
      [BRAND, tFn('rep.finalStandings'), String(model.competitionName || BRAND)],
      [tFn('rep.status'), statusLabel(model, tFn)],
      [],
      [tFn('rep.rank'), tFn('rep.team'), tFn('rep.totals'), tFn('rep.status')],
      ...model.teams.map((tm) => [rankText(tm.rank, tFn), tm.name, tm.total, statusText(tm.pending)]),
    ];
    addSheet(XLSX, wb, tFn('rep.finalStandings'), standings, [12, 36, 14, 16]);

    const matrix = [
      [BRAND, tFn('rep.marksMatrix')],
      [],
      [tFn('rep.team'), ...model.events.map((ev) => `${ev.name} (${ev.maxMarks})`), tFn('rep.totals')],
      ...model.teams.map((tm) => [tm.name, ...model.events.map((ev) => marksCell(tm.marks[ev.id])), tm.total]),
    ];
    addSheet(XLSX, wb, tFn('rep.marksMatrix'), matrix, [26, ...model.events.map(() => 18), 12]);

    const eventResults = [[BRAND, tFn('rep.eventResults'), String(model.competitionName || BRAND)], []];
    for (const ev of model.events) {
      const rows = eventRowsFromMarks(model.teams, ev.id);
      const liveEv = (model.eventJudges && model.eventJudges[ev.id]) || '';
      eventResults.push([tFn('rep.event'), ev.name, tFn('common.max'), ev.maxMarks]);
      if (liveEv) eventResults.push([tFn('rep.assignedJudge'), liveEv]);
      eventResults.push([tFn('rep.rank'), tFn('rep.team'), tFn('rep.marks'), tFn('rep.status')]);
      for (const row of rows) eventResults.push([rankText(row.rank, tFn), row.name, marksCell(row.marks), statusText(row.pending)]);
      eventResults.push([]);
    }
    addSheet(XLSX, wb, tFn('rep.eventResults'), eventResults, [28, 34, 14, 16]);
  }

  const fileName = `${fileStem(model)}.xlsx`;
  XLSX.writeFile(wb, fileName);
  return fileName;
}

export const _internals = { eventRowsFromMarks, rankText, fileStem, reportTitle };
