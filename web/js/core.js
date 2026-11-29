// Shared helpers: API client, app state, formatting, DOM, toast, modal, forms.
import { t, lang, setLang, LANGS } from './i18n.js';

export const state = { user: null, meta: null, orgId: Number(localStorage.getItem('fw_org')) || null };

// ------------------------------------------------------------------ API
// All calls go through backend.js (Supabase). Same shape as before: { ok, data, meta }.
import { request, setContext, ApiError as BackendError } from './backend.js';
export const ApiError = BackendError;

export async function api(path, opts = {}) {
  setContext({ orgId: state.orgId, lang: lang() });
  try {
    return await request(path, opts);
  } catch (e) {
    if (e.status === 401 && !path.startsWith('/auth/')) { state.user = null; location.hash = '#/login'; }
    throw e;
  }
}

export async function loadMeta() {
  state.meta = (await api('/meta')).data;
  if (state.meta.organization) state.orgId = state.meta.organization.id;
  setContext({ orgId: state.orgId });
  return state.meta;
}

// ------------------------------------------------------------------ formatting
const locale = () => (lang() === 'en' ? 'en-GB' : 'nl-NL');
// Accepts ISO strings from Postgres/Supabase ('2026-10-07T19:26:03+00:00', '2026-10-07 19:26:03+00'),
// plain dates and Date objects. Returns null for anything unreadable instead of throwing.
function toDate(s) {
  if (!s) return null;
  if (s instanceof Date) return Number.isNaN(s.getTime()) ? null : s;
  let str = String(s).trim().replace(' ', 'T');
  if (/T\d{2}:\d{2}.*[+-]\d{2}$/.test(str)) str += ':00';
  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? null : d;
}
export const fmt = {
  kg(n, d = 1) {
    if (n == null) return '–';
    if (Math.abs(n) < 1) return `${new Intl.NumberFormat(locale(), { maximumFractionDigits: 0 }).format(n * 1000)} g`;
    return `${new Intl.NumberFormat(locale(), { maximumFractionDigits: d, minimumFractionDigits: 0 }).format(n)} kg`;
  },
  num(n, d = 0) { return n == null ? '–' : new Intl.NumberFormat(locale(), { maximumFractionDigits: d }).format(n); },
  money(n, d = 0) {
    if (n == null) return '–';
    const cur = (state.meta && state.meta.organization && state.meta.organization.currency) || 'EUR';
    return new Intl.NumberFormat(locale(), { style: 'currency', currency: cur, maximumFractionDigits: d, minimumFractionDigits: d }).format(n);
  },
  pct(n, d = 0) { return n == null ? '–' : `${new Intl.NumberFormat(locale(), { maximumFractionDigits: d }).format(n)}%`; },
  date(s) { const d = toDate(s); return d ? new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', year: 'numeric' }).format(d) : '–'; },
  dateTime(s) { const d = toDate(s); return d ? new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(d) : '–'; },
  time(s) { const d = toDate(s); return d ? new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit' }).format(d) : ''; },
};
export const todayIso = () => new Date().toLocaleDateString('sv-SE');
export const addDaysIso = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv-SE'); };

// ------------------------------------------------------------------ DOM
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
export const app = () => document.getElementById('app');

let toastTimer;
export function toast(msg, type = '', ms) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = `toast show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, ms || (type === 'error' ? 4500 : 2600));
}
export function toastError(e) {
  const details = e.body && e.body.error && e.body.error.details;
  const extra = Array.isArray(details) && details.length ? `: ${details.map((d) => `${d.field} ${d.message}`).join(', ')}` : '';
  toast(`${e.message || t('error')}${extra}`, 'error');
}

// ------------------------------------------------------------------ modal
export function openModal(html, onMount) {
  const m = document.getElementById('modal');
  const card = m.querySelector('.modal-card');
  card.innerHTML = html;
  m.hidden = false;
  const close = () => { m.hidden = true; card.innerHTML = ''; document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  m.onclick = (e) => { if (e.target === m) close(); };
  card.querySelectorAll('[data-close]').forEach((b) => (b.onclick = close));
  if (onMount) onMount(card, close);
  const first = card.querySelector('input, select, textarea');
  if (first) first.focus();
  return close;
}

export function confirmDialog(message, okLabel, danger = true) {
  return new Promise((resolve) => {
    openModal(`<p>${esc(message)}</p><div class="modal-actions">
      <button data-close>${t('cancel')}</button><button class="btn-primary ${danger ? 'btn-danger' : ''}" id="cf-ok">${esc(okLabel || t('delete'))}</button></div>`,
    (card, close) => { card.querySelector('#cf-ok').onclick = () => { close(); resolve(true); };
      card.querySelectorAll('[data-close]').forEach((b) => (b.onclick = () => { close(); resolve(false); })); });
  });
}

// ------------------------------------------------------------------ forms
// fields: [{ name, label, type: text|number|email|password|date|select|multiselect|checkbox|textarea, options:[{value,label}], step, required }]
export function formHtml(fields, values = {}) {
  return fields.map((f) => {
    const v = values[f.name];
    const req = f.required ? 'required' : '';
    if (f.type === 'help') return `<div class="note" style="margin:0 0 14px">${esc(f.label)}</div>`;
    if (f.type === 'checkbox') {
      return `<div class="field"><label class="check"><input type="checkbox" name="${f.name}" ${v ? 'checked' : ''}> ${esc(f.label)}</label></div>`;
    }
    if (f.type === 'select') {
      const opts = (f.blank !== false ? `<option value="">${esc(f.blankLabel || t('none'))}</option>` : '') +
        f.options.map((o) => `<option value="${esc(o.value)}" ${String(o.value) === String(v ?? '') ? 'selected' : ''}>${esc(o.label)}</option>`).join('');
      return `<div class="field"><label>${esc(f.label)}</label><select name="${f.name}" ${req}>${opts}</select></div>`;
    }
    if (f.type === 'multiselect') {
      const set = new Set((v || []).map(String));
      return `<div class="field"><label>${esc(f.label)}</label>${f.options.map((o) =>
        `<label class="check"><input type="checkbox" name="${f.name}" value="${esc(o.value)}" ${set.has(String(o.value)) ? 'checked' : ''}> ${esc(o.label)}</label>`).join('')}</div>`;
    }
    if (f.type === 'place') {
      // Place search: type a city or village, pick it from the list; fills the coordinates for the weather
      const lat = values.latitude; const lon = values.longitude;
      return `<div class="field place-field"><label>${esc(f.label)}</label>
        <div class="place-row"><input name="${f.name}" value="${esc(v ?? '')}" placeholder="${esc(f.placeholder || '')}" autocomplete="off">
          <button type="button" class="btn-sm" data-place-search>${esc(t('place_search'))}</button></div>
        <div class="place-results"></div>
        <div class="small muted place-coords">${lat != null && lon != null ? `&#128205; ${esc(t('place_set', { c: v || '' }))}` : esc(t('place_none'))}</div>
        <input type="hidden" name="latitude" value="${esc(lat ?? '')}"><input type="hidden" name="longitude" value="${esc(lon ?? '')}"></div>`;
    }
    if (f.type === 'textarea') {
      return `<div class="field"><label>${esc(f.label)}</label><textarea name="${f.name}" rows="3" ${req}>${esc(v ?? '')}</textarea></div>`;
    }
    return `<div class="field"><label>${esc(f.label)}</label><input type="${f.type || 'text'}" name="${f.name}" value="${esc(v ?? '')}"
      ${f.step ? `step="${f.step}"` : ''} ${f.type === 'number' ? 'inputmode="decimal"' : ''} ${f.placeholder ? `placeholder="${esc(f.placeholder)}"` : ''} ${req}></div>`;
  }).join('');
}

export function readForm(root, fields) {
  const out = {};
  for (const f of fields) {
    if (f.type === 'multiselect') { out[f.name] = $$(`input[name="${f.name}"]:checked`, root).map((i) => Number(i.value)); continue; }
    if (f.type === 'place') {
      const num = (n) => { const x = root.querySelector(`[name="${n}"]`); return x && x.value !== '' ? Number(x.value) : null; };
      out[f.name] = (root.querySelector(`[name="${f.name}"]`)?.value || '').trim() || null;
      out.latitude = num('latitude'); out.longitude = num('longitude');
      continue;
    }
    const el = root.querySelector(`[name="${f.name}"]`);
    if (!el) continue;
    if (f.type === 'checkbox') { out[f.name] = el.checked; continue; }
    const raw = el.value.trim();
    if (f.type === 'number' || f.numeric) out[f.name] = raw === '' ? null : Number(raw.replace(',', '.'));
    else if (f.type === 'select' && f.numericValue !== false && raw !== '' && /^\d+$/.test(raw)) out[f.name] = Number(raw);
    else out[f.name] = raw === '' ? (f.emptyAsUndefined ? undefined : null) : raw;
    if (f.emptyAsUndefined && out[f.name] == null) delete out[f.name];
  }
  return out;
}

export const labelOf = (list, id) => { const x = (list || []).find((i) => i.id === id); return x ? (x.label || x.name) : ''; };

// ------------------------------------------------------------------ language switch
// EN | NL switch. Saved to the user's profile when signed in, otherwise only in this browser.
export function renderLangToggle(el) {
  el.innerHTML = Object.keys(LANGS).map((l) =>
    `<button type="button" data-lang="${l}" class="${l === lang() ? 'on' : ''}" aria-pressed="${l === lang()}" title="${esc(LANGS[l])}">${l.toUpperCase()}</button>`).join('');
  el.querySelectorAll('[data-lang]').forEach((b) => (b.onclick = async () => {
    const l = b.dataset.lang;
    if (l === lang()) return;
    setLang(l);
    if (state.user) {
      try { const res = await api('/auth/me', { method: 'PATCH', body: { language: l } }); state.user = res.data.user || { ...state.user, language: l }; }
      catch (e) { toastError(e); }
    }
    window.dispatchEvent(new Event('fw:lang'));
  }));
}


// ------------------------------------------------------------------ print
// A header that only appears on paper: organization, page title, selection and print date.
export function printHeader(title, selection) {
  const org = (state.meta && state.meta.organization && state.meta.organization.name) || '';
  return `<div class="print-only print-head"><div><strong>WASTE log</strong> · ${esc(org)}</div>
    <div class="print-title">${esc(title)}</div>${selection ? `<div>${esc(selection)}</div>` : ''}
    <div class="small">${t('printed')}: ${fmt.dateTime(new Date().toISOString())}</div></div>`;
}
// Print: opens the browser's print window. Some browsers and installed apps silently ignore window.print();
// the browser always announces a real print window with 'beforeprint', so when that does not come,
// say so and offer the PDF button, which does not depend on the print window.
export function printPage() {
  let opened = false;
  const on = () => { opened = true; };
  window.addEventListener('beforeprint', on, { once: true });
  try { window.print(); } catch { /* treated as not opened */ }
  setTimeout(() => {
    window.removeEventListener('beforeprint', on);
    if (!opened) toast(t('print_blocked'), 'error', 9000);
  }, 1500);
}

// ------------------------------------------------------------------ save as PDF (without the print window)
// Builds the PDF in the app: the page is laid out at paper width with the print header, each card is
// photographed (html2canvas) and placed on A4 pages (jsPDF) without cutting a card in half where possible.
// The two libraries are only loaded on the first use.
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src; el.onload = resolve; el.onerror = () => reject(new Error(`Could not load ${src}`));
    document.head.appendChild(el);
  });
}
let pdfLibs = null;
const pdfReady = () => (pdfLibs = pdfLibs || Promise.all([
  window.html2canvas ? null : loadScript('vendor/html2canvas.min.js'),
  window.jspdf ? null : loadScript('vendor/jspdf.umd.min.js'),
]).catch((e) => { pdfLibs = null; throw e; }));

const PDF_BLOCKS = '.print-head, .page-head, .card, .grid, .insight, .bp-grid, .iv-card, .gal-grid, .lb-podium, .table-wrap';
function pdfBlocks(root) {
  const out = [];
  const walk = (el) => {
    [...el.children].forEach((c) => {
      if (c.matches('.no-print, .filters, .pa-menu, script, style') || c.offsetParent === null && !c.matches('.print-only')) return;
      if (c.matches(PDF_BLOCKS)) out.push(c);
      else if (c.children.length) walk(c);
    });
  };
  walk(root);
  return out;
}

export async function savePdf() {
  const root = document.getElementById('app');
  if (!root) return;
  const title = (root.querySelector('.page-head h1') || {}).textContent || document.title;
  toast(t('pdf_making'), '', 20000);
  const body = document.body;
  try {
    await pdfReady();
    body.classList.add('pdf-mode');
    resizeCharts();
    await new Promise((r) => setTimeout(r, 400));
    await Promise.all([...root.querySelectorAll('img')].map((i) => (i.complete ? null : new Promise((r) => { i.onload = r; i.onerror = r; }))));
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
    const M = 12; const W = 210 - 2 * M; const H = 297 - 2 * M; const GAP = 4;
    let y = M; let first = true;
    for (const el of pdfBlocks(root)) {
      const canvas = await window.html2canvas(el, { scale: 2, backgroundColor: '#ffffff', useCORS: true, logging: false });
      if (!canvas.width || !canvas.height) continue;
      const h = (canvas.height / canvas.width) * W;
      if (h <= H) {
        if (!first && y + h > M + H) { doc.addPage(); y = M; }
        doc.addImage(canvas, 'JPEG', M, y, W, h, undefined, 'FAST');
        y += h + GAP;
      } else {
        // taller than a page (a long table): cut it into page-high slices
        const slicePx = Math.floor((H / W) * canvas.width);
        for (let top = 0; top < canvas.height; top += slicePx) {
          if (!first || top > 0) { doc.addPage(); y = M; }
          const part = document.createElement('canvas');
          part.width = canvas.width; part.height = Math.min(slicePx, canvas.height - top);
          part.getContext('2d').drawImage(canvas, 0, top, canvas.width, part.height, 0, 0, canvas.width, part.height);
          const ph = (part.height / part.width) * W;
          doc.addImage(part, 'JPEG', M, y, W, ph, undefined, 'FAST');
          y += ph + GAP; first = false;
        }
      }
      first = false;
    }
    const name = `WASTE log - ${title.trim()} - ${todayIso()}.pdf`.replace(/[\\/:*?"<>|]/g, '');
    const blob = doc.output('blob');
    const file = new File([blob], name, { type: 'application/pdf' });
    // Phones and tablets: the share sheet (Save to Files, Mail, WhatsApp). Computers: a normal download.
    const touch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    if (touch && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); } catch { /* closed the share sheet */ }
    } else {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    toast(t('pdf_done'));
  } catch (e) {
    toastError(e);
  } finally {
    body.classList.remove('pdf-mode');
    resizeCharts();
  }
}
// Save ready-made A4 pages (210 x 297 mm elements, e.g. the readable compliance report) as a PDF: one element, one page
export async function pagesToPdf(pages, name) {
  toast(t('pdf_making'), '', 20000);
  try {
    await pdfReady();
    await Promise.all(pages.flatMap((p) => [...p.querySelectorAll('img')]).map((i) => (i.complete ? null : new Promise((r) => { i.onload = r; i.onerror = r; }))));
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
    for (let i = 0; i < pages.length; i++) {
      const canvas = await window.html2canvas(pages[i], { scale: 2, backgroundColor: '#ffffff', useCORS: true, logging: false });
      if (i) doc.addPage();
      doc.addImage(canvas, 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
    }
    const file = `${name}.pdf`.replace(/[\\/:*?"<>|]/g, '');
    const blob = doc.output('blob');
    const touch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    const f = new File([blob], file, { type: 'application/pdf' });
    if (touch && navigator.canShare && navigator.canShare({ files: [f] })) {
      try { await navigator.share({ files: [f], title: file }); } catch { /* closed the share sheet */ }
    } else {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = file; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    toast(t('pdf_done'));
  } catch (e) { toastError(e); }
}
// Any button marked data-pdf saves the current page as PDF
document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('[data-pdf]')) savePdf(); });

// Charts are drawn on canvas at screen size; redraw them at paper size before printing and back after.
function resizeCharts() {
  if (!window.Chart) return;
  Object.values(window.Chart.instances || {}).forEach((c) => { try { c.resize(); } catch { /* chart gone */ } });
}
window.addEventListener('beforeprint', resizeCharts);
window.addEventListener('afterprint', resizeCharts);

// Place search for forms with a 'place' field (Open-Meteo geocoding: free, no key, place names worldwide)
export function bindPlaceFields(root) {
  root.querySelectorAll('.place-field').forEach((box) => {
    const input = box.querySelector('input[type="text"], input:not([type])');
    const results = box.querySelector('.place-results');
    const coords = box.querySelector('.place-coords');
    const set = (lat, lon, label) => {
      box.querySelector('[name="latitude"]').value = lat ?? '';
      box.querySelector('[name="longitude"]').value = lon ?? '';
      coords.innerHTML = lat != null ? `&#128205; ${esc(t('place_set', { c: label }))}` : esc(t('place_none'));
    };
    const search = async () => {
      const q = input.value.trim();
      if (q.length < 2) return;
      results.innerHTML = '<span class="spinner"></span>';
      try {
        const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=${lang() === 'en' ? 'en' : 'nl'}&format=json`);
        const list = ((await res.json()).results || []);
        if (!list.length) { results.innerHTML = `<div class="small muted">${esc(t('place_nothing'))}</div>`; return; }
        results.innerHTML = list.map((p, i) => `<button type="button" class="place-hit" data-i="${i}"><strong>${esc(p.name)}</strong>
          <span class="small muted">${esc([p.admin1, p.country].filter(Boolean).join(', '))}</span></button>`).join('');
        results.querySelectorAll('.place-hit').forEach((b) => (b.onclick = () => {
          const p = list[Number(b.dataset.i)];
          input.value = p.name;
          set(Math.round(p.latitude * 10000) / 10000, Math.round(p.longitude * 10000) / 10000, p.name);
          results.innerHTML = '';
        }));
      } catch { results.innerHTML = `<div class="small muted">${esc(t('place_error'))}</div>`; }
    };
    box.querySelector('[data-place-search]').onclick = search;
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } });
    // Typing a different name clears the old coordinates until a new place is picked
    input.addEventListener('input', () => set(null, null));
  });
}

// ------------------------------------------------------------------ filters on a phone
// On a phone a filter card pushes the content (photos, records, charts) below the fold. This puts a small
// "Filters" bar in its place that lists what is changed from the start, and opens the same form as a panel
// from the bottom. The form and its change handler stay untouched, so results update live behind the panel.
// Desktop sees the normal card (the bar and panel styles only apply at phone width).
export function mobileFilters(form) {
  if (!form) return;
  const fields = () => [...form.querySelectorAll('select, input')].filter((x) => x.name && !x.closest('.hidden'));
  const start = new Map(fields().map((x) => [x.name, x.value]));
  const bar = document.createElement('button');
  bar.type = 'button';
  bar.className = 'filter-bar no-print';
  bar.setAttribute('aria-expanded', 'false');
  form.before(bar);
  form.classList.add('filters-sheetable');
  const head = document.createElement('div');
  head.className = 'fsheet-head';
  head.innerHTML = `<strong>${t('flt_title')}</strong><button type="button" class="btn-sm btn-ghost" data-reset>${t('flt_reset')}</button><button type="button" class="btn-sm btn-primary" data-done>${t('flt_done')}</button>`;
  form.prepend(head);
  const backdrop = document.createElement('div');
  backdrop.className = 'fsheet-backdrop';
  backdrop.hidden = true;
  form.after(backdrop);

  const label = (x) => (x.tagName === 'SELECT' ? x.options[x.selectedIndex]?.text : fmt.date(x.value));
  const draw = () => {
    const changed = fields().filter((x) => start.has(x.name) && x.value !== start.get(x.name));
    bar.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4"/></svg>
      <span class="fb-label">${t('flt_title')}</span>${changed.length ? `<span class="fb-count">${changed.length}</span>` : ''}
      <span class="fb-chips">${changed.map((x) => `<span class="fb-chip">${esc(label(x))}</span>`).join('')}</span>`;
  };
  const open = (on) => {
    form.classList.toggle('sheet-open', on); backdrop.hidden = !on; bar.setAttribute('aria-expanded', String(on));
    document.body.classList.toggle('fsheet-on', on);
  };
  bar.onclick = () => open(true);
  backdrop.onclick = () => open(false);
  head.querySelector('[data-done]').onclick = () => open(false);
  head.querySelector('[data-reset]').onclick = () => {
    fields().forEach((x) => { if (start.has(x.name) && x.value !== start.get(x.name)) {
      x.value = start.get(x.name); x.dispatchEvent(new Event('change', { bubbles: true }));
    } });
    draw();
  };
  form.addEventListener('change', () => setTimeout(draw, 0));
  // leaving the page while the panel is open must not leave the body locked
  window.addEventListener('hashchange', () => document.body.classList.remove('fsheet-on'), { once: true });
  draw();
}

// ------------------------------------------------------------------ page buttons on a phone
// Print, export, slideshow, kitchen screen and the like are rarely used on a phone but push the content down.
// At phone width they fold into one "more" button next to the page title; a button marked data-keep stays visible.
// The original buttons stay in place (hidden), so their own click handlers and links keep working.
export function compactActions(root) {
  root.querySelectorAll('.page-head > .page-actions:not([data-compact])').forEach((box) => {
    box.dataset.compact = '1';
    const folded = [...box.children].filter((b) => (b.matches('button, a')) && !b.hasAttribute('data-keep'));
    if (!folded.length) return;
    folded.forEach((b) => b.classList.add('pa-folded'));
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'btn-sm pa-more';
    more.setAttribute('aria-label', t('nav_more'));
    more.setAttribute('aria-haspopup', 'true');
    more.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>';
    box.append(more);
    const menu = document.createElement('div');
    menu.className = 'pa-menu';
    menu.hidden = true;
    menu.innerHTML = folded.map((b, i) => `<button type="button" data-i="${i}">${esc(b.textContent.trim())}</button>`).join('');
    box.append(menu);
    const close = (e) => { if (!e || !box.contains(e.target)) { menu.hidden = true; document.removeEventListener('click', close); } };
    more.onclick = (e) => {
      e.stopPropagation();
      menu.hidden = !menu.hidden;
      if (!menu.hidden) setTimeout(() => document.addEventListener('click', close), 0);
    };
    menu.onclick = (e) => {
      const b = e.target.closest('[data-i]');
      if (!b) return;
      close();
      folded[Number(b.dataset.i)].click();
    };
  });
}
