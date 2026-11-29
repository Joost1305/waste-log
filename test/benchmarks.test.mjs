// Benchmarks and KITRO practices (0048): readable by signed-in users only, main benchmark per organization.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, as, userId } from './harness.mjs';

let db; const U = {};

before(async () => {
  db = await createDb();
  U.admin = await userId(db, 'orgadmin@hth.demo');
  U.mgr = await userId(db, 'manager.denhaag@hth.demo');
  U.student = await userId(db, 'student@hth.demo');
});

test('benchmarks: every segment has good practice below too high', async () => {
  const rows = await as(db, U.student, ({ q }) => q('select * from benchmarks order by sort_order'));
  assert.ok(rows.length >= 6);
  for (const b of rows) {
    assert.ok(Number(b.model_g) < Number(b.good_g) && Number(b.good_g) < Number(b.too_high_g), b.segment);
    assert.ok(b.ref_url.startsWith('https://'));
  }
  assert.ok(rows.some((b) => b.segment === 'academic_canteen'));
});

test('benchmarks: anonymous visitors cannot read them', async () => {
  await assert.rejects(as(db, null, ({ q }) => q('select * from benchmarks')), /permission denied/);
});

test('benchmarks: app_meta carries the main benchmark of the organization', async () => {
  const m = await as(db, U.mgr, ({ one }) => one(`select app_meta(null, 'en') m`)).then((r) => r.m);
  const segs = (await db.query('select segment from benchmarks')).rows.map((r) => r.segment);
  assert.ok(segs.includes(m.organization.benchmark_segment));
});

test('benchmarks: an org admin can switch the main benchmark, a manager cannot, nonsense is refused', async () => {
  const org = await as(db, U.admin, ({ one }) => one('select organization_id from users where id = $1', [U.admin])).then((r) => r.organization_id);
  await as(db, U.admin, ({ q }) => q(`update organizations set benchmark_segment = 'restaurant' where id = $1`, [org]));
  let r = await as(db, U.admin, ({ one }) => one('select benchmark_segment from organizations where id = $1', [org]));
  assert.equal(r.benchmark_segment, 'restaurant');
  const rows = await as(db, U.mgr, ({ q }) => q(`update organizations set benchmark_segment = 'hotel' where id = $1 returning id`, [org]));
  assert.equal(rows.length, 0);
  await assert.rejects(as(db, U.admin, ({ q }) => q(`update organizations set benchmark_segment = 'spaceship' where id = $1`, [org])));
  await as(db, U.admin, ({ q }) => q(`update organizations set benchmark_segment = 'academic_canteen' where id = $1`, [org]));
});

test('industry examples: KITRO cases and practices per segment, with a source', async () => {
  const rows = await as(db, U.student, ({ q }) => q('select code, kind, segment, source_url from industry_examples'));
  const acad = rows.filter((r) => r.kind === 'practice' && r.segment === 'academic_canteen');
  assert.ok(acad.length >= 4);
  assert.ok(rows.some((r) => r.code === 'kitro-luc' && r.kind === 'case'));
  assert.ok(rows.every((r) => r.source_url));
});
