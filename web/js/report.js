// Readable compliance report: the same numbers as the Excel file (gatherCompliance in export.js), laid out as
// A4 pages for people: a cover with the headline and every site at a glance, one page per site, and a method page.
// Honest by design: the headline only claims a reduction when the baseline and the current window no longer overlap,
// every site shows how reliable its measurement is, and the method page says it is self-measured.
import { state, esc, fmt, toast, toastError, pagesToPdf } from './core.js';
import { t, lang } from './i18n.js';
import { gatherCompliance, complianceMeasure, complianceFlags } from './export.js';

const locale = () => (lang() === 'en' ? 'en-GB' : 'nl-NL');
const lbl = (j) => (j ? j[lang()] || j.en || '' : '');
const monthShort = (iso) => new Intl.DateTimeFormat(locale(), { month: 'short' }).format(new Date(`${iso}T12:00:00`));

// The measure in words: "72 g per guest" or "9.6 kg per day"
const val = (m, v) => (m.metric === 'guest' ? `${fmt.num(v, 0)} g` : `${fmt.num(v, 1)} kg`);
const unit = (m) => t(m.metric === 'guest' ? 'rp_unit_guest' : 'rp_unit_day');
const chip = (c) => (c == null ? '' : `<span class="rpt-chip ${c <= -3 ? 'good' : c >= 3 ? 'bad' : ''}">${c > 0 ? '+' : c < 0 ? '−' : ''}${fmt.pct(Math.abs(c), 0)}</span>`);

// Organization level: summed avoidable kg per day over the sites with a full baseline (comparable across sites)
function orgChange(sites) {
  let b = 0; let c = 0; let n = 0;
  for (const s of sites) {
    const m = complianceMeasure(s);
    if (!m || !m.enough) continue;
    b += Number(s.windows.baseline.akg_per_day); c += Number(s.windows.current.akg_per_day); n++;
  }
  return n && b > 0 ? { pct: ((c - b) / b) * 100, n } : null;
}

function totals(sites) {
  const T = { records: 0, kg: 0, akg: 0, est: 0, value: 0, reg: 0, open: 0 };
  for (const s of sites) {
    const p = s.period; if (!p) continue;
    T.records += Number(p.records); T.kg += Number(p.kg); T.akg += Number(p.akg); T.est += Number(p.est_kg);
    T.value += Number(p.avoidable_value); T.reg += Number(p.registered_days); T.open += Number(p.open_days);
  }
  T.weighed = T.kg ? ((T.kg - T.est) * 100) / T.kg : null;
  T.coverage = T.open ? (T.reg * 100) / T.open : null;
  return T;
}

const logo = `<div class="rpt-logo"><img src="img/icon-192.png" alt=""><span>WASTE log</span></div>`;
const foot = (r, i, n) => `<footer class="rpt-foot"><span>${esc(r.organization || '')} · ${fmt.date(r.from)} – ${fmt.date(r.to)}</span><span>${t('rp_page', { i, n })}</span></footer>`;

function cover(d, nPages) {
  const { r, sites } = d;
  const T = totals(sites);
  const oc = orgChange(sites);
  const anyBase = sites.some((s) => (complianceMeasure(s) || {}).enough);
  const lines = oc && oc.pct <= -3 ? [t('rp_h1'), t('rp_h_down', { p: fmt.num(Math.abs(oc.pct), 0) }), t('rp_h3')]
    : anyBase ? [t('rp_h1'), t('rp_h_sites'), t('rp_h_record')] : [t('rp_h1'), t('rp_h_base1'), t('rp_h_base2')];
  const demo = state.meta.organization && state.meta.organization.is_demo;
  const row = (s, i) => {
    const m = complianceMeasure(s); const flags = complianceFlags(s, m); const ok = flags.length === 1 && flags[0] === t('cr_f_ok');
    return `<li><span class="rpt-num">${i + 1}</span><div><h3>${esc(s.name)}</h3>
      <p>${m ? `${val(m, m.base)} → <strong>${val(m, m.cur)}</strong> ${unit(m)} ${m.enough ? chip(m.change) : `<span class="rpt-chip">${t('rp_building')}</span>`}` : t('cr_f_none')}</p>
      <p class="rpt-q ${ok ? 'ok' : 'warn'}">${ok ? `✓ ${t('rp_reliable')}` : `! ${esc(flags[0])}${flags.length > 1 ? ` (+${flags.length - 1})` : ''}`}</p></div></li>`;
  };
  return `<section class="rpt-page">
    <div class="rpt-band rpt-band-big">${logo}
      ${demo ? `<div class="rpt-demo">${t('demo_banner')}</div>` : ''}
      <div class="rpt-kicker">${t('rp_kicker')} · ${esc(r.organization || '')}</div>
      <h1>${lines.map(esc).join('<br>')}</h1>
      <p class="rpt-lede">${t('rp_lede', { n: fmt.num(T.records), d: fmt.num(T.reg), s: sites.length, from: fmt.date(r.from), to: fmt.date(r.to) })}</p></div>
    <div class="rpt-body">
      <div class="rpt-figs">
        <div><strong>${fmt.kg(T.akg, 0)}</strong><span>${t('rp_f_avoidable')}</span></div>
        <div><strong>${fmt.money(T.value)}</strong><span>${t('rp_f_value')}</span></div>
        <div><strong>${fmt.pct(T.coverage, 0)}</strong><span>${t('rp_f_coverage')}</span></div>
        <div><strong>${fmt.pct(T.weighed, 0)}</strong><span>${t('rp_f_weighed')}</span></div>
      </div>
      ${oc ? `<p class="rpt-note">${t('rp_org_note', { n: oc.n })}</p>` : ''}
      <ol class="rpt-steps ${sites.length > 3 ? 'tight' : ''} ${sites.length > 5 ? 'tighter' : ''}">${sites.map(row).join('')}</ol>
    </div>
    ${foot(r, 1, nPages)}</section>`;
}

function sitePage(d, s, i, nPages) {
  const { r, bench, ivs } = d;
  const p = s.period || {};
  const m = complianceMeasure(s);
  const flags = complianceFlags(s, m);
  // Monthly trend in the same measure as the comparison
  // Months with fewer than 5 registered days (a site that just started, a holiday month) would mislead: left out
  const months = (s.months || []).filter((x) => x.reg_days >= 5).slice(-12).map((x) => ({
    m: x.month,
    v: m && m.metric === 'guest' ? (x.ag_per_guest == null ? null : Number(x.ag_per_guest)) : (x.reg_days ? Number(x.akg) / x.reg_days : null),
  }));
  const good = m && m.metric === 'guest' && bench ? Number(bench.good_g) : null;
  const maxV = Math.max(...months.map((x) => x.v || 0), good || 0, 1) * 1.12;
  const bars = months.length ? `<div class="rpt-chart">
      ${good ? `<div class="rpt-goal" style="bottom:${((good / maxV) * 100).toFixed(1)}%"><span>${t('bm_good')} ${fmt.num(good)} g</span></div>` : ''}
      ${months.map((x) => `<div class="rpt-col"><div class="rpt-bar-v" style="height:${x.v == null ? 0 : ((x.v / maxV) * 100).toFixed(1)}%">
        <b>${x.v == null ? '–' : fmt.num(x.v, m && m.metric === 'guest' ? 0 : 1)}</b></div><span>${monthShort(x.m)}</span></div>`).join('')}</div>` : '';
  // Causes: biggest first, inedible trim greyed out
  const causes = (s.causes || []).slice(0, 5);
  const maxC = Math.max(...causes.map((c) => Number(c.kg)), 1);
  // Reliability checks
  const checks = [
    [t('rp_c_base'), m && m.enough, t('rp_c_base_v', { n: s.registered_days_total || 0 })],
    [t('rp_c_cover'), p.coverage_pct != null && p.coverage_pct >= 80, fmt.pct(p.coverage_pct, 0)],
    [t('rp_c_weighed'), p.weighed_pct != null && p.weighed_pct >= 80, fmt.pct(p.weighed_pct, 0)],
    [t('rp_c_guests'), p.guest_coverage_pct != null && p.guest_coverage_pct >= 70, fmt.pct(p.guest_coverage_pct, 0)],
  ];
  const mine = ivs.filter((x) => x.restaurant_id === s.restaurant_id).slice(0, 4);
  const b = s.windows && s.windows.baseline; const c = s.windows && s.windows.current;
  return `<section class="rpt-page">
    <div class="rpt-band">${logo}
      <div class="rpt-kicker">${t('rp_site_kicker', { i, n: d.sites.length })}${s.city ? ` · ${esc(s.city)}` : ''}</div>
      <h1>${esc(s.name)}</h1>
      <p class="rpt-lede">${t('rp_since', { d: fmt.date(s.first_registration), r: fmt.num(p.registered_days || 0), o: fmt.num(p.open_days || 0) })}</p></div>
    <div class="rpt-body">
      ${m ? `<div class="rpt-compare">
        <div><span class="rpt-k">${t('cr_base')}</span><strong>${val(m, m.base)}</strong><span class="rpt-s">${fmt.date(b.from)} – ${fmt.date(b.to)}</span></div>
        <div class="rpt-arrow">→</div>
        <div><span class="rpt-k">${t('cr_now')}</span><strong>${val(m, m.cur)}</strong><span class="rpt-s">${fmt.date(c.from)} – ${fmt.date(c.to)}</span></div>
        <div class="rpt-change">${m.enough ? `${chip(m.change)}<span class="rpt-s">${t('rp_change_of')}</span>` : `<span class="rpt-chip rpt-chip-sm">${t('rp_building')}</span><span class="rpt-s">${t('rp_building_v', { n: s.registered_days_total || 0 })}</span>`}</div>
      </div>
      <p class="rpt-unit">${t('rp_measure', { u: unit(m) })}${good ? ` ${t('rp_vs_good', { g: fmt.num(good), k: esc(lbl(bench.labels).toLowerCase()) })}` : ''}</p>` : `<p>${t('cr_f_none')}</p>`}
      ${bars ? `<h2>${t('rp_trend')}</h2>${bars}` : ''}
      <div class="rpt-cols">
        <div><h2>${t('rp_causes')}</h2>${causes.map((x) => `<div class="rpt-cause ${x.avoidable ? '' : 'trim'}"><div class="rpt-cause-l"><span>${esc(x.reason)}</span><span>${fmt.kg(x.kg, 0)}</span></div>
          <div class="rpt-track"><span style="width:${((Number(x.kg) / maxC) * 100).toFixed(0)}%"></span></div></div>`).join('') || `<p class="rpt-s">${t('no_data')}</p>`}</div>
        <div><h2>${t('rp_reliability')}</h2><ul class="rpt-checks">${checks.map(([k, ok, v]) => `<li class="${ok ? 'ok' : 'warn'}"><span>${ok ? '✓' : '!'}</span><div>${esc(k)}<b>${esc(v)}</b></div></li>`).join('')}</ul>
          ${flags[0] !== t('cr_f_ok') ? `<p class="rpt-s">${flags.map(esc).join('. ')}.</p>` : ''}</div>
      </div>
      <h2>${t('rp_measures')}</h2>
      ${mine.length ? `<ul class="rpt-measures">${mine.map((x) => { const e = x.effect || {}; return `<li><div><strong>${esc(x.title)}</strong>
        <span class="rpt-s">${t('rp_since_short', { d: fmt.date(x.start_date) })} · ${esc(t('iv_st_' + x.status))}</span></div>
        ${e.status === 'ok' ? chip(e.change_pct) : `<span class="rpt-s">${t('cr_effect_open')}</span>`}</li>`; }).join('')}</ul>` : `<p class="rpt-s">${t('rp_no_measures')}</p>`}
    </div>
    ${foot(r, i + 1, nPages)}</section>`;
}

function methodPage(d, nPages) {
  const { r, bench } = d;
  const keys = ['baseline', 'measure', 'days', 'guests', 'weighed', 'avoidable', 'value', 'co2'];
  const rules = [['now', 'eu_wfd'], ['coming', 'nl_impl'], ['coming', 'iso']];
  return `<section class="rpt-page">
    <div class="rpt-band">${logo}<div class="rpt-kicker">${t('rp_method_kicker')}</div><h1>${t('rp_method_title')}</h1>
      <p class="rpt-lede">${t('cr_t_self')}</p></div>
    <div class="rpt-body">
      <ol class="rpt-method">${keys.map((k, i) => `<li><span class="rpt-num sm">${i + 1}</span><div><h3>${t('cr_h_' + k)}</h3><p>${t('cr_t_' + k, { g: 70, c: 80, e: 20 })}</p></div></li>`).join('')}</ol>
      ${bench ? `<div class="rpt-box"><h2>${t('bm_title')}: ${esc(lbl(bench.labels))}</h2>
        <p>${t('bm_good')} ${fmt.num(bench.good_g)} g · ${t('bm_model')} ${fmt.num(bench.model_g)} g (${t('bm_avoidable_short')}) · ${t('bm_too_high')} ${fmt.num(bench.too_high_g)} g (${t('bm_total_short')}).
        ${esc(bench.ref_source)}.</p></div>` : ''}
      <div class="rpt-box"><h2>${t('rl_title')}</h2>${rules.map(([w, k]) => `<p><span class="rl-when ${w}">${t('rl_' + w)}</span> ${t('rl_' + k)}</p>`).join('')}</div>
    </div>
    ${foot(r, nPages, nPages)}</section>`;
}

export function renderReport(d) {
  const n = d.sites.length + 2;
  return cover(d, n) + d.sites.map((s, i) => sitePage(d, s, i + 1, n)).join('') + methodPage(d, n);
}

export async function openReport({ from, to }) {
  const el = document.createElement('div');
  el.className = 'report'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', t('cr_title'));
  el.innerHTML = `<div class="pst-bar-top no-print">
      <button type="button" class="btn-primary" id="rpt-pdf">&#11015; ${t('rp_pdf')}</button>
      <button type="button" id="rpt-print">&#128424; ${t('print')}</button>
      <button type="button" id="rpt-close">${t('close')}</button></div>
    <div class="rpt-wrap"><div class="pst-empty" style="margin:40px auto;text-align:center"><span class="spinner"></span></div></div>`;
  document.body.appendChild(el); document.body.classList.add('report-on');
  const close = () => { document.removeEventListener('keydown', onKey); el.remove(); document.body.classList.remove('report-on'); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  el.querySelector('#rpt-close').onclick = close;
  let d;
  try { d = await gatherCompliance({ from, to }); } catch (e) { toastError(e); close(); return; }
  if (!d.sites.length) { toast(t('no_data')); close(); return; }
  el.querySelector('.rpt-wrap').innerHTML = renderReport(d);
  el.querySelector('#rpt-print').onclick = () => window.print();
  el.querySelector('#rpt-pdf').onclick = async () => {
    el.classList.add('rpt-flat');
    try { await pagesToPdf([...el.querySelectorAll('.rpt-page')], `WASTE log - ${t('cr_title')} - ${d.r.from} - ${d.r.to}`); } finally { el.classList.remove('rpt-flat'); }
  };
}
