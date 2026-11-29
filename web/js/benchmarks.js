// Benchmark card on the dashboard: where do we stand per guest, compared with published reference values.
// The organization's own kind of kitchen (Settings › Organization, `benchmark_segment`) is shown big; the other
// kitchens are shown small underneath.
// Two kinds of number are never mixed:
//   - avoidable waste per guest  ↔ good practice / model (BAFU, United Against Waste, ZHAW 2026)
//   - all waste per guest (incl. inedible trim) ↔ "too high" line (same source) and the published average (EPA Ireland)
// Guests only count on finished days that were registered and have a guest number, otherwise per guest looks too low.
import { api, esc, fmt } from './core.js';
import { t, lang } from './i18n.js';

let cache = null;
export async function loadBenchmarks() {
  if (!cache) cache = api('/benchmarks').then((r) => r.data || []).catch((e) => { cache = null; throw e; });
  return cache;
}

const lbl = (j) => (j ? j[lang()] || j.en || '' : '');
const MIN_DAYS = 5;

// Our waste per guest in the selected period, from the daily series (fallback: the dashboard totals)
export function ourPerGuest(d, daily) {
  if (daily && Array.isArray(daily.days)) {
    const days = daily.days.filter((x) => x.n > 0 && Number(x.guests) > 0 && x.d < daily.today && x.d >= daily.from && x.d <= daily.to);
    const guests = days.reduce((s, x) => s + Number(x.guests), 0);
    if (!guests) return { days: 0 };
    const kg = days.reduce((s, x) => s + Number(x.kg), 0);
    const akg = days.reduce((s, x) => s + Number(x.akg), 0);
    return { days: days.length, guests, total: (kg * 1000) / guests, avoidable: (akg * 1000) / guests };
  }
  const T = d.totals;
  if (T.g_per_guest == null || !(Number(T.kg) > 0)) return { days: 0 };
  const share = (Number(T.kg) - (Number(T.unavoidable_kg) || 0)) / Number(T.kg);
  return { days: MIN_DAYS, guests: Number(T.guests), total: Number(T.g_per_guest), avoidable: Number(T.g_per_guest) * share };
}

function avoidStatus(v, b) {
  if (b.model_g != null && v <= b.model_g) return { cls: 'top', txt: t('bm_st_model', { g: fmt.num(b.model_g) }) };
  if (b.good_g != null && v <= b.good_g) return { cls: 'good', txt: t('bm_st_good', { g: fmt.num(b.good_g) }) };
  return { cls: 'warn', txt: t('bm_st_above', { x: fmt.num(v - b.good_g), g: fmt.num(b.good_g) }) };
}
function totalStatus(v, b) {
  if (b.too_high_g != null && v > b.too_high_g) return { cls: 'bad', txt: t('bm_st_high', { g: fmt.num(b.too_high_g) }) };
  if (b.typical_g != null && v < b.typical_g) return { cls: 'good', txt: t('bm_st_below_avg', { g: fmt.num(b.typical_g), h: fmt.num(b.too_high_g) }) };
  return { cls: 'ok', txt: t('bm_st_under_high', { g: fmt.num(b.too_high_g) }) };
}

// One horizontal scale: coloured zones, tick marks for the reference values, a pin for us
function scale(v, zones, ticks, max) {
  const pct = (x) => `${Math.max(0, Math.min(100, (x / max) * 100)).toFixed(1)}%`;
  let from = 0;
  const z = zones.map((zn) => { const w = Math.min(zn.to, max) - from; const h = `<span class="bm-zone ${zn.cls}" style="left:${pct(from)};width:${pct(w)}"></span>`; from = Math.min(zn.to, max); return h; }).join('');
  const tk = ticks.filter((x) => x.g != null && x.g <= max).map((x) => `<span class="bm-tick" style="left:${pct(x.g)}"><i></i><b>${esc(x.label)}<br>${fmt.num(x.g)} g</b></span>`).join('');
  return `<div class="bm-scale" role="img" aria-label="${esc(t('bm_us'))}: ${fmt.num(v)} g">
    <div class="bm-track">${z}</div>${tk}
    <span class="bm-pin" style="left:${pct(v)}"><b>${t('bm_us')} ${fmt.num(v)} g</b></span></div>`;
}

function mainHtml(b, us) {
  const a = avoidStatus(us.avoidable, b);
  const tt = totalStatus(us.total, b);
  const maxA = Math.max((b.good_g || 45) * 2.4, us.avoidable * 1.15);
  const maxT = Math.max((b.too_high_g || 120) * 1.35, us.total * 1.12, (b.typical_g || 0) * 1.08);
  return `<div class="bm-main">
    <div class="bm-row">
      <div class="bm-row-top"><div><div class="bm-k">${t('bm_avoidable')}</div><div class="bm-v">${fmt.num(us.avoidable)} g</div></div>
        <div class="bm-status ${a.cls}">${a.txt}</div></div>
      ${scale(us.avoidable, [{ to: b.model_g, cls: 'top' }, { to: b.good_g, cls: 'good' }, { to: Infinity, cls: 'warn' }],
        [{ g: b.model_g, label: t('bm_model') }, { g: b.good_g, label: t('bm_good') }], maxA)}
    </div>
    <div class="bm-row">
      <div class="bm-row-top"><div><div class="bm-k">${t('bm_total')}</div><div class="bm-v">${fmt.num(us.total)} g</div></div>
        <div class="bm-status ${tt.cls}">${tt.txt}</div></div>
      ${scale(us.total, [{ to: b.too_high_g, cls: 'ok' }, { to: Infinity, cls: 'bad' }],
        [{ g: b.typical_g, label: t('bm_typical') }, { g: b.too_high_g, label: t('bm_too_high') }], maxT)}
    </div>
    ${b.note ? `<p class="small muted" style="margin:6px 0 0">${esc(lbl(b.note))}</p>` : ''}
  </div>`;
}

function othersHtml(list, us) {
  if (!list.length) return '';
  const cell = (g) => (g == null ? '<span class="muted">–</span>' : `${fmt.num(g)} g`);
  const mark = (b) => {
    if (!us) return '';
    const s = avoidStatus(us.avoidable, b);
    return `<span class="bm-dot ${s.cls}" title="${esc(s.txt)}"></span>`;
  };
  return `<div class="bm-others"><h3>${t('bm_others')}</h3><div class="table-wrap"><table class="bm-table"><thead><tr>
      <th>${t('bm_kitchen')}</th><th class="right">${t('bm_good')}<div class="bm-th-sub">${t('bm_avoidable_short')}</div></th>
      <th class="right bm-opt">${t('bm_model')}<div class="bm-th-sub">${t('bm_avoidable_short')}</div></th>
      <th class="right bm-opt">${t('bm_typical')}<div class="bm-th-sub">${t('bm_total_short')}</div></th>
      <th class="right">${t('bm_too_high')}<div class="bm-th-sub">${t('bm_total_short')}</div></th></tr></thead>
    <tbody>${list.map((b) => `<tr><td class="bm-name">${mark(b)}${esc(lbl(b.labels))}</td><td class="right num">${cell(b.good_g)}</td><td class="right num bm-opt">${cell(b.model_g)}</td>
      <td class="right num bm-opt">${cell(b.typical_g)}</td><td class="right num">${cell(b.too_high_g)}</td></tr>`).join('')}</tbody></table></div></div>`;
}

function sourcesHtml(main, all) {
  const typ = [...new Map(all.filter((b) => b.typical_url).map((b) => [b.typical_source, b])).values()];
  return `<div class="note">${t('bm_method')}
    ${t('bm_sources')}: <a href="${esc(main.ref_url)}" target="_blank" rel="noopener">${esc(main.ref_source)}</a>${main.ref_group ? ` (${esc(lbl(main.ref_group))})` : ''}${typ.length ? `; ${t('bm_typical').toLowerCase()}: ${typ.map((b) => `<a href="${esc(b.typical_url)}" target="_blank" rel="noopener">${esc(b.typical_source)}</a>`).join(', ')}` : ''}.</div>`;
}

// The whole card. `segment` is the organization's main benchmark; `canChange` adds a link to the setting.
export function benchmarkCardHtml(all, segment, us, canChange) {
  if (!all || !all.length) return '';
  const main = all.find((b) => b.segment === segment) || all[0];
  const others = all.filter((b) => b !== main);
  const enough = us && us.days >= MIN_DAYS;
  const change = canChange ? ` <a class="small no-print" href="#/settings/organization">${t('bm_change')}</a>` : '';
  return `<div class="card bm-card">
    <div class="bm-head"><div><div class="bm-eyebrow">${t('bm_title')}</div><h2>${esc(lbl(main.labels))}${change}</h2></div>
      ${enough ? `<div class="small muted">${t('bm_basis', { d: us.days, g: fmt.num(us.guests) })}</div>` : ''}</div>
    ${enough ? mainHtml(main, us) : `<div class="bm-main"><p class="muted" style="margin:0">${t(us && us.days ? 'bm_few_days' : 'bm_no_guests', { n: MIN_DAYS })}
      <a href="#/settings/covers">${t('set_covers')}</a></p>
      <div class="bm-refs"><span>${t('bm_good')}: <strong>${fmt.num(main.good_g)} g</strong> ${t('bm_avoidable_short')}</span>
        <span>${t('bm_model')}: <strong>${fmt.num(main.model_g)} g</strong></span>
        <span>${t('bm_too_high')}: <strong>${fmt.num(main.too_high_g)} g</strong> ${t('bm_total_short')}</span></div></div>`}
    ${othersHtml(others, enough ? us : null)}
    ${sourcesHtml(main, all)}
  </div>`;
}
