// Compliance report (0049): baseline and current window per site, coverage, weighed vs estimated, permissions.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, as, userId } from './harness.mjs';

let db; const U = {};
const report = (uid, from = null, to = null) => as(db, uid, ({ one }) => one(`select compliance_report(null, $1, $2, 'en') r`, [from, to])).then((x) => x.r);

before(async () => {
  db = await createDb();
  U.admin = await userId(db, 'orgadmin@hth.demo');
  U.mgr = await userId(db, 'manager.denhaag@hth.demo');
  U.student = await userId(db, 'student@hth.demo');
});

test('compliance: employees and anonymous visitors are refused', async () => {
  await assert.rejects(report(U.student), /Not allowed/);
  await assert.rejects(report(null));
});

test('compliance: a manager only gets their own sites, the org admin all of them', async () => {
  const a = await report(U.admin); const m = await report(U.mgr);
  assert.ok(a.sites.length > m.sites.length && m.sites.length >= 1);
  const ids = new Set(a.sites.map((s) => s.restaurant_id));
  assert.ok(m.sites.every((s) => ids.has(s.restaurant_id)));
});

test('compliance: numbers add up per site', async () => {
  const r = await report(U.admin);
  const site = r.sites.find((s) => s.period && s.period.records > 0);
  assert.ok(site, 'a site with data');
  const p = site.period;
  assert.ok(p.weighed_pct >= 0 && p.weighed_pct <= 100);
  assert.ok(p.registered_days <= p.open_days && p.coverage_pct <= 100);
  const monthKg = site.months.reduce((s, x) => s + Number(x.kg), 0);
  assert.ok(Math.abs(monthKg - Number(p.kg)) < 0.05, `${monthKg} vs ${p.kg}`);
  const causeKg = site.causes.reduce((s, x) => s + Number(x.kg), 0);
  assert.ok(Math.abs(causeKg - Number(p.kg)) < 0.05);
  assert.ok(Math.abs(Number(p.akg) + Number(p.inedible_kg) - Number(p.kg)) < 0.05);
  assert.ok(site.windows.baseline.days <= 30 && site.windows.current.days <= 30);
  assert.ok(site.windows.baseline.from <= site.windows.current.from);
  assert.ok(r.to < new Date().toLocaleDateString('sv-SE'), 'today is never included');
});

test('compliance: a start date after the end date is refused', async () => {
  await assert.rejects(report(U.admin, '2026-06-01', '2026-01-01'), /after the end date/);
});
