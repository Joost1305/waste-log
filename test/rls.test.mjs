// Security and logic tests against the real migrations on a local Postgres (PGlite).
// Run: npm test
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, as, userId } from './harness.mjs';

let db; const U = {}; const ID = {};

before(async () => {
  db = await createDb();
  for (const e of ['admin@platform.demo', 'orgadmin@hth.demo', 'manager.amsterdam@hth.demo', 'manager.denhaag@hth.demo',
    'student@hth.demo', 'admin@bistro.demo']) U[e.split('@')[0] + '@' + e.split('@')[1].split('.')[0]] = await userId(db, e);
  const one = async (sql, p) => (await db.query(sql, p)).rows[0];
  ID.hth = (await one(`select id from organizations where slug = 'hotelschool-the-hague-demo'`)).id;
  ID.bistro = (await one(`select id from organizations where slug = 'demo-bistro-group'`)).id;
  ID.ams = (await one(`select id from restaurants where name = 'Amsterdam Restaurant'`)).id;
  ID.hague = (await one(`select id from restaurants where name = 'The Hague Restaurant'`)).id;
  ID.bistroRest = (await one(`select id from restaurants where organization_id = $1`, [ID.bistro])).id;
  ID.tomato = (await one(`select id from products where name = 'Tomatoes'`)).id;
  ID.soup = (await one(`select id from products where name = 'Vegetable soup'`)).id;
  ID.prepared = (await one(`select id from waste_categories where code = 'prepared' and organization_id is null`)).id;
  ID.spoilage = (await one(`select id from waste_reasons where code = 'spoilage' and organization_id is null`)).id;
  ID.hthRecord = (await one(`select id from waste_records where organization_id = $1 and restaurant_id = $2 limit 1`, [ID.hth, ID.hague])).id;
});

const insertWaste = (o) => [`insert into waste_records (restaurant_id, product_id, product_name, waste_category_id, reason_id, weight_kg, entered_unit, user_id, photo_path)
  values ($1, $2, $3, $4, $5, $6, 'kg', auth.uid(), $7) returning *`,
[o.restaurant_id, o.product_id ?? null, o.product_name ?? null, o.waste_category_id ?? null, o.reason_id, o.weight_kg, o.photo_path ?? null]];

test('anonymous visitors cannot read anything', async () => {
  await assert.rejects(as(db, null, ({ q }) => q('select * from waste_records limit 1')));
  await assert.rejects(as(db, null, ({ q }) => q('select * from users limit 1')));
});

test('tenant isolation: another organization never sees Hotelschool data', async () => {
  await as(db, U['admin@bistro'], async ({ q, one }) => {
    assert.equal((await q('select id from waste_records where organization_id = $1', [ID.hth])).length, 0);
    assert.equal((await q('select id from restaurants where organization_id = $1', [ID.hth])).length, 0);
    assert.equal((await q('select id from products where organization_id = $1', [ID.hth])).length, 0);
    assert.equal((await q('select id from users where organization_id = $1', [ID.hth])).length, 0);
    assert.equal((await q('select id from organizations where id = $1', [ID.hth])).length, 0);
    const own = await q('select restaurant_id from waste_records');
    assert.ok(own.length > 0 && own.every((r) => r.restaurant_id === ID.bistroRest));
    // update / soft delete of a foreign record touches nothing
    const upd = await q('update waste_records set note = $1 where id = $2 returning id', ['x', ID.hthRecord]);
    assert.equal(upd.length, 0);
    // RPCs ignore a foreign organization id for non-super users
    const meta = (await one('select app_meta($1) m', [ID.hth])).m;
    assert.equal(meta.organization.id, ID.bistro);
    const list = (await one('select list_waste($1) l', [ID.hth])).l;
    assert.ok(list.rows.every((r) => r.restaurant_id === ID.bistroRest));
  });
  // cannot write into a Hotelschool restaurant
  await assert.rejects(as(db, U['admin@bistro'], ({ q }) => q(...insertWaste({ restaurant_id: ID.ams, waste_category_id: ID.prepared, reason_id: ID.spoilage, weight_kg: 1 }))));
  // cannot use a Hotelschool product in its own restaurant
  await assert.rejects(as(db, U['admin@bistro'], ({ q }) => q(...insertWaste({ restaurant_id: ID.bistroRest, product_id: ID.tomato, reason_id: ID.spoilage, weight_kg: 1 }))), /Unknown product/);
});

test('restaurant scope: Amsterdam manager cannot see or write The Hague', async () => {
  await as(db, U['manager.amsterdam@hth'], async ({ q }) => {
    assert.equal((await q('select id from waste_records where restaurant_id = $1', [ID.hague])).length, 0);
  });
  await assert.rejects(as(db, U['manager.amsterdam@hth'], ({ q }) => q(...insertWaste({ restaurant_id: ID.hague, waste_category_id: ID.prepared, reason_id: ID.spoilage, weight_kg: 1 }))));
  await assert.rejects(as(db, U['manager.amsterdam@hth'], ({ one }) => one('select dashboard(null, $1) d', [ID.hague])), /Restaurant not found/);
});

test('roles: employees see only their own records, no dashboard, no catalog writes, no user changes', async () => {
  await as(db, U['student@hth'], async ({ q }) => {
    const rows = await q('select user_id from waste_records');
    assert.ok(rows.length > 0 && rows.every((r) => r.user_id === U['student@hth']));
    assert.equal((await q('select id from users')).length, 1);           // only themselves
    assert.equal((await q('select id from targets')).length, 0);
  });
  await assert.rejects(as(db, U['student@hth'], ({ one }) => one('select dashboard() d')), /Not allowed/);
  await assert.rejects(as(db, U['student@hth'], ({ q }) => q(`insert into products (name, waste_category_id) values ('X', $1)`, [ID.prepared])));
  await assert.rejects(as(db, U['student@hth'], ({ q }) => q(`update users set role = 'org_admin' where id = auth.uid()`)));
  await assert.rejects(as(db, U['manager.amsterdam@hth'], ({ q }) => q(`insert into targets (name, baseline_kg, target_kg, start_date) values ('t', 10, 5, current_date)`)));
});

test('nobody can grant themselves rights or call setup functions', async () => {
  await assert.rejects(as(db, U['orgadmin@hth'], ({ q }) => q(`update users set role = 'super_admin' where id = auth.uid()`)));
  await assert.rejects(as(db, U['orgadmin@hth'], ({ q }) => q(`select app.create_login('x@x.nl','longpassword','X','super_admin',null)`)));
  await assert.rejects(as(db, U['orgadmin@hth'], ({ q }) => q(`select app.seed_demo()`)));
  await assert.rejects(as(db, U['orgadmin@hth'], ({ q }) => q(`insert into audit_log (action, entity) values ('x','y')`)));
  await assert.rejects(as(db, U['orgadmin@hth'], ({ q }) => q(`delete from waste_records where id = $1`, [ID.hthRecord])));
});

test('valuation: invoice price > product price > organization default; grams stored as kg', async () => {
  await as(db, U['student@hth'], async ({ q }) => {
    const [a] = await q(...insertWaste({ restaurant_id: ID.ams, product_id: ID.tomato, reason_id: ID.spoilage, weight_kg: 1.5 }));
    assert.equal(a.valuation_method, 'invoice');
    assert.equal(a.organization_id, ID.hth);
    assert.equal(a.user_id, U['student@hth']);
    const [b] = await q(...insertWaste({ restaurant_id: ID.ams, product_id: ID.soup, reason_id: ID.spoilage, weight_kg: 2 }));
    assert.equal(b.valuation_method, 'product');
    assert.equal(Number(b.purchase_value), 3.6);
    assert.equal(Number(b.potential_sales_value), 18);
    const [c] = await q(...insertWaste({ restaurant_id: ID.ams, product_name: 'Mixed buffet', waste_category_id: ID.prepared, reason_id: ID.spoilage, weight_kg: 2 }));
    assert.equal(c.valuation_method, 'default');
    assert.equal(Number(c.purchase_value), 13);
    assert.equal(Number(c.co2e_kg), 4.5, 'category factor (RIVM median for prepared food: 2.25)');
  });
  // A product with its own RIVM factor uses that factor
  await db.query(`update products set co2e_per_kg = 0.83 where id = $1`, [ID.tomato]);
  await as(db, U['student@hth'], async ({ q }) => {
    const [t] = await q(...insertWaste({ restaurant_id: ID.ams, product_id: ID.tomato, reason_id: ID.spoilage, weight_kg: 2 }));
    assert.equal(Number(t.co2e_kg), 1.66);
  });
  await assert.rejects(as(db, U['student@hth'], ({ q }) => q(...insertWaste({ restaurant_id: ID.ams, reason_id: ID.spoilage, weight_kg: 1 }))), /Choose a product or a category/);
  await assert.rejects(as(db, U['student@hth'], ({ q }) => q(...insertWaste({ restaurant_id: ID.ams, waste_category_id: ID.prepared, reason_id: ID.spoilage, weight_kg: 900 }))));
  await assert.rejects(as(db, U['student@hth'], ({ q }) => q(...insertWaste({ restaurant_id: ID.ams, waste_category_id: ID.prepared, reason_id: ID.spoilage, weight_kg: 1, photo_path: `org-${ID.bistro}/x.jpg` }))), /Invalid photo/);
});

test('employees may correct or soft-delete only their own records of today', async () => {
  const rec = await as(db, U['student@hth'], async ({ q }) => (await q(...insertWaste({ restaurant_id: ID.ams, waste_category_id: ID.prepared, reason_id: ID.spoilage, weight_kg: 1 })))[0]);
  await as(db, U['student@hth'], async ({ q }) => {
    const r = await q('update waste_records set weight_kg = 2 where id = $1 returning purchase_value', [rec.id]);
    assert.equal(Number(r[0].purchase_value), 13);   // valuation recalculated
    const old = await q(`update waste_records set note = 'x' where user_id = auth.uid() and created_at < now() - interval '2 days' returning id`);
    assert.equal(old.length, 0);
    await q('update waste_records set deleted_at = now() where id = $1', [rec.id]);
    const after = (await q('select list_waste(null, null, null, null, null, null, true, 500) l'))[0].l;
    assert.ok(!after.rows.some((r) => r.id === rec.id));
  });
});

test('dashboard totals match the records and respect scope', async () => {
  const d = await as(db, U['orgadmin@hth'], async ({ one }) => (await one(`select dashboard(null, null, current_date - 50, current_date) d`)).d);
  const s = (await db.query(`select sum(weight_kg) kg from waste_records where organization_id = $1 and deleted_at is null
                              and app.local_date(recorded_at) between current_date - 50 and current_date`, [ID.hth])).rows[0];
  assert.ok(Math.abs(d.totals.kg - Number(s.kg)) < 0.05);
  assert.ok(Math.abs(d.by_category.reduce((a, c) => a + c.kg, 0) - Number(s.kg)) < 0.05);
  assert.ok(d.target && d.target.baseline_kg > d.target.target_kg);
  assert.ok(d.trend.length >= 5);
  // Cost explanation: the euros per price source add up to the total waste cost
  assert.ok(d.valuation_mix.every((v) => v.value != null));
  assert.ok(Math.abs(d.valuation_mix.reduce((a, v) => a + Number(v.value), 0) - d.totals.value) < 0.05);
  // A manager who does not see every restaurant gets no organization-wide target
  const m = await as(db, U['manager.amsterdam@hth'], async ({ one }) => (await one('select dashboard() d')).d);
  assert.equal(m.target, null);
  assert.ok(m.by_restaurant.every((r) => ['Amsterdam Restaurant', 'Brasserie ZINQ'].includes(r.name)));
});

test('super admin can switch organization', async () => {
  const meta = await as(db, U['admin@platform'], async ({ one }) => (await one('select app_meta($1) m', [ID.bistro])).m);
  assert.equal(meta.organization.id, ID.bistro);
  assert.equal(meta.restaurants.length, 1);
});

test('audit log records changes and is readable only by org admins', async () => {
  const n = await as(db, U['orgadmin@hth'], async ({ q }) => (await q(`select count(*)::int n from audit_log where entity = 'waste_records'`))[0].n);
  assert.ok(n > 0);
  const m = await as(db, U['manager.amsterdam@hth'], async ({ q }) => (await q('select count(*)::int n from audit_log'))[0].n);
  assert.equal(m, 0);
});

test('weight source: AI estimate is stored, and a later correction makes it manual', async () => {
  const rec = await as(db, U['student@hth'], async ({ q }) => (await q(
    `insert into waste_records (restaurant_id, waste_category_id, reason_id, weight_kg, user_id, weight_source)
     values ($1, $2, $3, 1.5, auth.uid(), 'estimate') returning id, weight_source`, [ID.ams, ID.prepared, ID.spoilage]))[0]);
  assert.equal(rec.weight_source, 'estimate');
  const after = await as(db, U['student@hth'], async ({ q }) => (await q(
    'update waste_records set weight_kg = 1.2 where id = $1 returning weight_source', [rec.id]))[0]);
  assert.equal(after.weight_source, 'manual');
  const d = await as(db, U['orgadmin@hth'], async ({ one }) => (await one('select dashboard() d')).d);
  assert.ok('estimated_kg_pct' in d.data_quality);
});

test('gallery: heaviest photos first, only within scope', async () => {
  for (const kg of [0.4, 3.2, 1.1]) {
    await as(db, U['student@hth'], ({ q }) => q(
      `insert into waste_records (restaurant_id, waste_category_id, reason_id, weight_kg, user_id, photo_path)
       values ($1, $2, $3, $4, auth.uid(), $5)`, [ID.ams, ID.prepared, ID.spoilage, kg, `org-${ID.hth}/2026-10/test-${kg}.jpg`]));
  }
  const g = await as(db, U['orgadmin@hth'], async ({ one }) => (await one('select gallery() g')).g);
  const w = g.rows.map((r) => Number(r.weight_kg));
  assert.deepEqual(w.slice(0, 3), [3.2, 1.1, 0.4]);
  const b = await as(db, U['admin@bistro'], async ({ one }) => (await one('select gallery() g')).g);
  assert.equal(b.total, 0);
});

test('gallery sorting: lightest first, by category, and invalid sort falls back to heaviest', async () => {
  const light = await as(db, U['orgadmin@hth'], async ({ one }) => (await one(`select gallery(p_sort => 'lightest') g`)).g);
  const lw = light.rows.map((r) => Number(r.weight_kg));
  assert.deepEqual(lw, [...lw].sort((a, b) => a - b));
  const cat = await as(db, U['orgadmin@hth'], async ({ one }) => (await one(`select gallery(p_sort => 'category', p_limit => 100) g`)).g);
  const order = cat.rows.map((r) => r.waste_category_id);
  const seen = []; for (const c of order) if (seen[seen.length - 1] !== c) seen.push(c);
  assert.equal(new Set(seen).size, seen.length);            // each category forms one block
  assert.ok(cat.rows[0].user_id && cat.rows[0].created_at);  // needed for delete rights in the app
  const bad = await as(db, U['orgadmin@hth'], async ({ one }) => (await one(`select gallery(p_sort => 'x; drop') g`)).g);
  assert.equal(bad.sort, 'heaviest');
});

test('export: records and guests within scope only', async () => {
  const e = await as(db, U['orgadmin@hth'], async ({ one }) => (await one('select export_data() e')).e);
  const n = (await db.query('select count(*)::int n from waste_records where organization_id = $1 and deleted_at is null', [ID.hth])).rows[0].n;
  assert.equal(e.records.length, n);
  assert.ok(e.records[0].recorded_local && 'co2e_per_kg' in e.records[0]);
  assert.ok(e.covers.length > 0);
  const m = await as(db, U['manager.amsterdam@hth'], async ({ one }) => (await one('select export_data() e')).e);
  assert.ok(m.records.every((r) => ['Amsterdam Restaurant', 'Brasserie ZINQ'].includes(r.restaurant)));
  const s = await as(db, U['student@hth'], async ({ one }) => (await one('select export_data() e')).e);
  assert.ok(s.records.every((r) => r.user === 'Noah Bakker (demo)'));
  const b = await as(db, U['admin@bistro'], async ({ one }) => (await one('select export_data() e')).e);
  assert.ok(!b.records.some((r) => r.restaurant === 'Amsterdam Restaurant'));
});

test('targets: period week/month/year, editable by org admins only, dashboard uses the period window', async () => {
  const tg = (await db.query(`select id from targets where organization_id = $1 and deleted_at is null limit 1`, [ID.hth])).rows[0];
  await as(db, U['orgadmin@hth'], ({ q }) => q(`update targets set period = 'week', baseline_kg = 200, target_kg = 150 where id = $1`, [tg.id]));
  const d = await as(db, U['orgadmin@hth'], async ({ one }) => (await one('select dashboard() d')).d);
  assert.equal(d.target.period, 'week');
  assert.equal(d.target.window.days, 7);
  assert.equal(Number(d.target.baseline_kg), 200);
  await assert.rejects(as(db, U['orgadmin@hth'], ({ q }) => q(`update targets set period = 'decade' where id = $1`, [tg.id])));
  const m = await as(db, U['manager.amsterdam@hth'], async ({ q }) => q(`update targets set baseline_kg = 999 where id = $1 returning id`, [tg.id]));
  assert.equal(m.length, 0);
});

test('bulk delete: managers soft-delete several records, employees only their own of today', async () => {
  const ids = (await db.query(`select id from waste_records where organization_id = $1 and restaurant_id = $2 and deleted_at is null order by id limit 3`, [ID.hth, ID.ams])).rows.map((r) => r.id);
  const del = await as(db, U['manager.amsterdam@hth'], async ({ q }) => q(`update waste_records set deleted_at = now() where id = any($1) returning id`, [ids]));
  assert.equal(del.length, 3);
  const other = (await db.query(`select id from waste_records where organization_id = $1 and deleted_at is null and user_id <> $2 limit 2`, [ID.hth, U['student@hth']])).rows.map((r) => r.id);
  const s = await as(db, U['student@hth'], async ({ q }) => q(`update waste_records set deleted_at = now() where id = any($1) returning id`, [other]));
  assert.equal(s.length, 0);
});

test('CO2 factors carry a source and English is the default language', async () => {
  const c = await as(db, U['student@hth'], async ({ q }) => q(`select co2e_per_kg, co2e_source, co2e_source_url from waste_categories where organization_id is null`));
  assert.ok(c.length > 0 && c.every((r) => r.co2e_source && r.co2e_source_url));
  const lang = (await db.query(`select column_default from information_schema.columns where table_name = 'users' and column_name = 'language'`)).rows[0];
  assert.match(lang.column_default, /'en'/);
});

test('user logins: org admins see last login of their own organization only', async () => {
  await db.query(`update auth.users set last_sign_in_at = now() - interval '1 hour' where email = 'student@hth.demo'`);
  const rows = await as(db, U['orgadmin@hth'], ({ q }) => q('select * from user_logins()'));
  assert.ok(rows.length >= 5);
  assert.ok(rows.find((r) => r.id === U['student@hth']).last_sign_in_at);
  const b = await as(db, U['admin@bistro'], ({ q }) => q('select * from user_logins()'));
  assert.ok(!b.some((r) => r.id === U['student@hth']));
  const m = await as(db, U['manager.amsterdam@hth'], ({ q }) => q('select * from user_logins()'));
  assert.equal(m.length, 0);
});

test('top products: whole kitchen for an employee, only own restaurants', async () => {
  const s = await as(db, U['student@hth'], ({ q }) => q('select * from top_products($1, 60, 12)', [ID.ams]));
  assert.ok(s.length > 0 && s.length <= 12);
  const counts = s.map((r) => Number(r.n));
  assert.deepEqual(counts, [...counts].sort((a, b) => b - a));
  // more than the student's own records: it is the kitchen's list
  const own = (await db.query(`select count(distinct product_id)::int n from waste_records where user_id = $1 and restaurant_id = $2 and product_id is not null`, [U['student@hth'], ID.ams])).rows[0].n;
  assert.ok(s.length >= Math.min(own, 12));
  const other = await as(db, U['student@hth'], ({ q }) => q('select * from top_products($1)', [ID.hague]));
  assert.equal(other.length, 0);
  const bistro = await as(db, U['admin@bistro'], ({ q }) => q('select * from top_products($1)', [ID.ams]));
  assert.equal(bistro.length, 0);
});

test('photo upload: own organization folder only; super admin may use any existing organization', async () => {
  const up = (uid, path) => as(db, uid, ({ q }) => q(`insert into storage.objects (bucket_id, name, owner_id) values ('waste-photos', $1, auth.uid()::text)`, [path]).then(() => [1]));
  assert.equal((await up(U['student@hth'], `org-${ID.hth}/2026-10/a.jpg`)).length, 1);
  await assert.rejects(up(U['student@hth'], `org-${ID.bistro}/2026-10/b.jpg`));
  assert.equal((await up(U['admin@platform'], `org-${ID.hth}/2026-10/c.jpg`)).length, 1);
  assert.equal((await up(U['admin@platform'], `org-${ID.bistro}/2026-10/d.jpg`)).length, 1);
  await assert.rejects(up(U['admin@platform'], `org-99999/2026-10/e.jpg`));
});

test('product names follow the language: English name when set, Dutch otherwise', async () => {
  await db.query(`update products set name_en = 'Tomatoes (EN)' where id = $1`, [ID.tomato]);
  const en = await as(db, U['orgadmin@hth'], async ({ one }) => (await one(`select app_meta(null, 'en') m`)).m);
  const nl = await as(db, U['orgadmin@hth'], async ({ one }) => (await one(`select app_meta(null, 'nl') m`)).m);
  assert.equal(en.products.find((p) => p.id === ID.tomato).name, 'Tomatoes (EN)');
  assert.equal(nl.products.find((p) => p.id === ID.tomato).name, 'Tomatoes');
  assert.equal(en.products.find((p) => p.id === ID.tomato).name_nl, 'Tomatoes');
  const l = await as(db, U['orgadmin@hth'], async ({ one }) => (await one(`select list_waste(null, null, null, null, null, null, false, 500, 0, 'en') l`)).l);
  assert.ok(l.rows.some((r) => r.product_id === ID.tomato && r.product_name === 'Tomatoes (EN)'));
  const d = await as(db, U['orgadmin@hth'], async ({ one }) => (await one(`select dashboard(null, null, current_date - 60, current_date, 'en') d`)).d);
  assert.ok(Array.isArray(d.top_products));
  const e = await as(db, U['orgadmin@hth'], async ({ one }) => (await one(`select export_data(null, null, null, null, null, null, false, 'en') e`)).e);
  assert.ok(e.records.some((r) => r.product === 'Tomatoes (EN)'));
});

test('public impact page: anonymous visitors see only enabled restaurants, no prices or people', async () => {
  const slug = (await db.query(`select slug from organizations where id = $1`, [ID.hth])).rows[0].slug;
  const rs = (await db.query(`select slug, public_impact_enabled from restaurants where organization_id = $1 order by id`, [ID.hth])).rows;
  const on = rs.find((r) => r.public_impact_enabled);
  const page = await as(db, null, async ({ one }) => (await one(`select public_impact($1, $2, 'en') p`, [slug, on.slug])).p);
  assert.ok(page && page.last30 && Array.isArray(page.trend) && page.categories.length > 0);
  const text = JSON.stringify(page);
  assert.ok(!/"(purchase_value|value|potential_sales_value|unit_cost_per_kg|user|user_name|email|photo_path)"\s*:/.test(text), 'no prices, users or photos');
  await db.query(`update restaurants set public_impact_enabled = false where organization_id = $1 and slug = $2`, [ID.hth, on.slug]);
  const hidden = await as(db, null, async ({ one }) => (await one(`select public_impact($1, $2) p`, [slug, on.slug])).p);
  assert.equal(hidden, null);
  await db.query(`update restaurants set public_impact_enabled = true where organization_id = $1 and slug = $2`, [ID.hth, on.slug]);
  const org = await as(db, null, async ({ one }) => (await one(`select public_impact($1) p`, [slug])).p);
  assert.equal(org.scope, 'organization');
  assert.ok(org.restaurants.every((r) => rs.find((x) => x.slug === r.slug).public_impact_enabled));
  const nope = await as(db, null, async ({ one }) => (await one(`select public_impact('does-not-exist') p`)).p);
  assert.equal(nope, null);
  await assert.rejects(as(db, null, ({ q }) => q('select * from waste_records limit 1')));
});

test('interventions: own restaurants only, before/after effect with comparison group', async () => {
  const start = (await db.query(`select (current_date - 21)::text d`)).rows[0].d;
  // Amsterdam manager may add one for Amsterdam, not for The Hague
  const iv = await as(db, U['manager.amsterdam@hth'], ({ one }) => one(
    `insert into interventions (restaurant_id, title, start_date, status, scope_reason_id) values ($1, 'Smaller batches', $2, 'active', $3) returning *`,
    [ID.ams, start, ID.spoilage]));
  assert.equal(iv.organization_id, ID.hth);
  await assert.rejects(as(db, U['manager.amsterdam@hth'], ({ q }) => q(
    `insert into interventions (restaurant_id, title, start_date) values ($1, 'Not mine', current_date)`, [ID.hague])));
  // Effect: same number of days before and after, comparison with the other restaurants
  const e = await as(db, U['manager.amsterdam@hth'], async ({ one }) => (await one('select intervention_effect($1, 28) e', [iv.id])).e);
  assert.equal(e.status, 'ok');
  assert.equal(e.before.days, 28);
  assert.equal(e.after.days, 22);
  assert.ok(e.control_restaurants >= 1);
  assert.ok(Array.isArray(e.weekly) && e.weekly.some((w) => w.phase === 'before') && e.weekly.some((w) => w.phase === 'after'));
  const s = (await db.query(`select coalesce(sum(weight_kg), 0) kg from waste_records where restaurant_id = $1 and reason_id = $2 and deleted_at is null
     and app.local_date(recorded_at) between $3::date - 28 and $3::date - 1`, [ID.ams, ID.spoilage, start])).rows[0];
  assert.ok(Math.abs(e.before.kg - Number(s.kg)) < 0.05);
  // List with effect summary; students read them too (0045), without edit rights
  const l = await as(db, U['orgadmin@hth'], async ({ one }) => (await one(`select interventions_list(null, 'en') l`)).l);
  const mine = l.find((x) => x.id === iv.id);
  assert.ok(mine && mine.effect.status === 'ok' && mine.effect.weekly === null && mine.scope_reason === 'Spoilage');
  const st = await as(db, U['student@hth'], async ({ one }) => (await one(`select interventions_list() l`)).l);
  assert.ok(st.length > 0 && st.every((i) => i.can_edit === false));
  // Other organization sees nothing and gets no effect
  const other = await as(db, U['admin@bistro'], async ({ one }) => (await one('select intervention_effect($1) e', [iv.id])).e);
  assert.equal(other, null);
});

test('best practices: managers publish for their restaurant, everyone in the organization reads published ones', async () => {
  const bp = await as(db, U['manager.amsterdam@hth'], ({ one }) => one(
    `insert into best_practices (restaurant_id, title, problem, solution, status) values ($1, 'Soup in two batches', 'Soup left over', 'Cook half, then top up', 'published') returning *`, [ID.ams]));
  assert.ok(bp.published_at && bp.author_user_id === U['manager.amsterdam@hth']);
  const draft = await as(db, U['manager.amsterdam@hth'], ({ one }) => one(
    `insert into best_practices (restaurant_id, title, status) values ($1, 'Draft idea', 'draft') returning id`, [ID.ams]));
  await assert.rejects(as(db, U['manager.amsterdam@hth'], ({ q }) => q(
    `insert into best_practices (restaurant_id, title) values ($1, 'Not mine')`, [ID.hague])));
  await assert.rejects(as(db, U['student@hth'], ({ q }) => q(
    `insert into best_practices (restaurant_id, title) values ($1, 'Student')`, [ID.ams])));
  const st = await as(db, U['student@hth'], async ({ one }) => (await one(`select best_practices_list() l`)).l);
  assert.ok(st.rows.some((r) => r.id === bp.id && r.author_name && r.can_edit === false));
  assert.ok(!st.rows.some((r) => r.id === draft.id), 'students do not see drafts');
  assert.ok(st.categories.length >= 8);
  const hague = await as(db, U['manager.denhaag@hth'], async ({ one }) => (await one(`select best_practices_list() l`)).l);
  assert.ok(hague.rows.find((r) => r.id === bp.id).can_edit === false, 'other restaurants can read, not edit');
  const other = await as(db, U['admin@bistro'], async ({ one }) => (await one(`select best_practices_list() l`)).l);
  assert.ok(!other.rows.some((r) => r.id === bp.id));
});

test('weekly e-mail: recipients cleaned and checked, own restaurants only, report content', async () => {
  const s = await as(db, U['manager.amsterdam@hth'], ({ one }) => one(
    `insert into report_subscriptions (restaurant_id, recipients, language) values ($1, $2, 'nl') returning *`,
    [ID.ams, [' Chef@HTH.nl ', 'chef@hth.nl', 'souschef@hth.nl', '']]));
  assert.deepEqual(s.recipients, ['chef@hth.nl', 'souschef@hth.nl']);
  assert.equal(s.organization_id, ID.hth);
  await assert.rejects(as(db, U['manager.amsterdam@hth'], ({ q }) => q(
    `update report_subscriptions set recipients = '{not-an-address}' where id = $1`, [s.id])), /Invalid e-mail address/);
  await assert.rejects(as(db, U['manager.amsterdam@hth'], ({ q }) => q(
    `insert into report_subscriptions (restaurant_id, recipients) values ($1, '{a@b.nl}')`, [ID.hague])));
  await assert.rejects(as(db, U['manager.amsterdam@hth'], ({ q }) => q(
    `insert into report_subscriptions (restaurant_id, recipients) values (null, '{a@b.nl}')`)), 'whole organization needs an org admin');
  await assert.rejects(as(db, U['student@hth'], ({ q }) => q(
    `insert into report_subscriptions (restaurant_id, recipients) values ($1, '{a@b.nl}')`, [ID.ams])));
  const org = await as(db, U['orgadmin@hth'], ({ one }) => one(
    `insert into report_subscriptions (restaurant_id, recipients) values (null, '{director@hth.nl}') returning id`));
  // Preview: the 7 days before today, restaurant scope
  const p = await as(db, U['manager.amsterdam@hth'], async ({ one }) => (await one('select weekly_report_preview($1) p', [s.id])).p);
  assert.equal(p.scope, 'restaurant');
  assert.equal(p.restaurant, 'Amsterdam Restaurant');
  const wk = (await db.query(`select (app.local_date(now()) - 7)::text d`)).rows[0].d;
  assert.equal(p.week_from, wk);
  // A Monday still gives the classic week, Monday to Sunday
  const mon = (await db.query(`select (date_trunc('week', current_date)::date - 7)::text d`)).rows[0].d;
  const pm = await as(db, U['manager.amsterdam@hth'], async ({ one }) => (await one('select weekly_report_preview($1, $2::date) p', [s.id, mon])).p);
  assert.equal(pm.week_to, (await db.query(`select ($1::date + 6)::text d`, [mon])).rows[0].d);
  const kg = (await db.query(`select coalesce(sum(weight_kg),0) kg from waste_records where restaurant_id = $1 and deleted_at is null
     and app.local_date(recorded_at) between $2::date and $2::date + 6`, [ID.ams, wk])).rows[0].kg;
  assert.ok(Math.abs(p.this_week.kg - Number(kg)) < 0.05);
  assert.ok(Array.isArray(p.top_products) && p.top_products.length <= 3);
  const po = await as(db, U['orgadmin@hth'], async ({ one }) => (await one('select weekly_report_preview($1) p', [org.id])).p);
  assert.ok(po.by_restaurant.length >= 2);
  // Managers of other restaurants cannot preview this list; the due list is not open to users
  const other = await as(db, U['manager.denhaag@hth'], async ({ one }) => (await one('select weekly_report_preview($1) p', [s.id])).p);
  assert.equal(other, null);
  await assert.rejects(as(db, U['orgadmin@hth'], ({ q }) => q('select weekly_reports_due()')));
  const dueIds = async () => (await db.query('select weekly_reports_due() d')).rows[0].d.map((d) => d.subscription_id);
  const today = (await db.query(`select extract(isodow from now() at time zone 'Europe/Amsterdam')::int d,
    (now() at time zone 'Europe/Amsterdam')::date::text t`)).rows[0];
  const otherDay = today.d === 7 ? 1 : today.d + 1;
  // Schedule: ticked days and an hour (Amsterdam time)
  await as(db, U['manager.amsterdam@hth'], ({ q }) => q(`update report_subscriptions set send_days = $2, send_hour = 0 where id = $1`, [s.id, [otherDay]]));
  assert.ok(!(await dueIds()).includes(s.id), 'not on a day that is not ticked');
  await as(db, U['manager.amsterdam@hth'], ({ q }) => q(`update report_subscriptions set send_days = $2, send_hour = 23 where id = $1`, [s.id, [today.d, otherDay, otherDay, 9]]));
  const days = (await db.query('select send_days from report_subscriptions where id = $1', [s.id])).rows[0].send_days;
  assert.deepEqual(days, [today.d, otherDay].sort((a, b) => a - b), 'days are cleaned: no doubles, only 1 to 7');
  const hourNow = (await db.query(`select extract(hour from now() at time zone 'Europe/Amsterdam')::int h`)).rows[0].h;
  if (hourNow < 23) assert.ok(!(await dueIds()).includes(s.id), 'not before the chosen hour');
  await as(db, U['manager.amsterdam@hth'], ({ q }) => q(`update report_subscriptions set send_hour = 0 where id = $1`, [s.id]));
  const due = (await db.query('select weekly_reports_due() d')).rows[0].d;
  assert.ok(due.some((d) => d.subscription_id === s.id && d.language === 'nl'));
  await assert.rejects(as(db, U['manager.amsterdam@hth'], ({ q }) => q(`update report_subscriptions set send_days = '{}' where id = $1`, [s.id])), /at least one day/);
  await db.query('select weekly_report_mark($1, $2, $3)', [s.id, wk, 'sent']);
  assert.ok(!(await dueIds()).includes(s.id), 'sent once per day');
  // Calendar: only the chosen dates count, the ticked days are ignored
  await db.query(`update report_subscriptions set last_sent_on = null where id = $1`, [s.id]);
  const tomorrow = (await db.query(`select ($1::date + 1)::text d`, [today.t])).rows[0].d;
  await as(db, U['manager.amsterdam@hth'], ({ q }) => q(`update report_subscriptions set schedule_mode = 'dates', send_dates = $2 where id = $1`,
    [s.id, [tomorrow]]));
  assert.ok(!(await dueIds()).includes(s.id), 'calendar without today');
  await as(db, U['manager.amsterdam@hth'], ({ q }) => q(`update report_subscriptions set send_dates = array_append(send_dates, $2::date) where id = $1`, [s.id, today.t]));
  assert.ok((await dueIds()).includes(s.id), 'calendar with today');
});

test('leaderboard: switch, sections, prevention ideas, points and winners', async () => {
  // Off by default: nothing happens
  const off = await as(db, U['student@hth'], async ({ one }) => (await one('select leaderboard() l')).l);
  assert.equal(off.enabled, false);
  const rec0 = await as(db, U['student@hth'], ({ one }) => one(...insertWaste({ restaurant_id: ID.ams, waste_category_id: ID.prepared, reason_id: ID.spoilage, weight_kg: 1 })));
  await assert.rejects(as(db, U['student@hth'], ({ q }) => q(`insert into prevention_ideas (waste_record_id, text) values ($1, 'Smaller pans')`, [rec0.id])), /switched off/);
  // Managers cannot switch it on; the org admin can
  await as(db, U['manager.amsterdam@hth'], ({ q }) => q(`update organizations set leaderboard_enabled = true where id = $1`, [ID.hth]));
  assert.equal((await db.query('select leaderboard_enabled from organizations where id = $1', [ID.hth])).rows[0].leaderboard_enabled, false);
  await as(db, U['orgadmin@hth'], ({ q }) => q(`update organizations set leaderboard_enabled = true, leaderboard_prize = 'Lunch voucher' where id = $1`, [ID.hth]));
  // Sections: managers for their own restaurants
  const bakery = await as(db, U['manager.amsterdam@hth'], ({ one }) => one(`insert into sections (restaurant_id, name) values ($1, 'Bakery') returning *`, [ID.ams]));
  const salad = await as(db, U['manager.amsterdam@hth'], ({ one }) => one(`insert into sections (restaurant_id, name) values ($1, 'Salad bar') returning *`, [ID.ams]));
  assert.equal(bakery.organization_id, ID.hth);
  await assert.rejects(as(db, U['manager.amsterdam@hth'], ({ q }) => q(`insert into sections (restaurant_id, name) values ($1, 'Pizza')`, [ID.hague])));
  await assert.rejects(as(db, U['student@hth'], ({ q }) => q(`insert into sections (restaurant_id, name) values ($1, 'Pizza')`, [ID.ams])));
  const hagueSec = (await db.query(`insert into sections (restaurant_id, name) values ($1, 'Grill') returning id`, [ID.hague])).rows[0].id;
  const meta = await as(db, U['student@hth'], async ({ one }) => (await one(`select app_meta(null, 'en') m`)).m);
  assert.equal(meta.organization.leaderboard_enabled, true);
  assert.deepEqual(meta.sections.map((s) => s.name).sort(), ['Bakery', 'Salad bar'], 'only sections of my restaurants');
  // Register with a section; a section of another restaurant is refused
  const rec = await as(db, U['student@hth'], ({ one }) => one(
    `insert into waste_records (restaurant_id, section_id, waste_category_id, reason_id, weight_kg, entered_unit, user_id, photo_path)
     values ($1, $2, $3, $4, 2, 'kg', auth.uid(), $5) returning *`, [ID.ams, bakery.id, ID.prepared, ID.spoilage, `org-${ID.hth}/x/photo.jpg`]));
  await assert.rejects(as(db, U['student@hth'], ({ q }) => q(
    `insert into waste_records (restaurant_id, section_id, waste_category_id, reason_id, weight_kg, entered_unit, user_id) values ($1, $2, $3, $4, 1, 'kg', auth.uid())`,
    [ID.ams, hagueSec, ID.prepared, ID.spoilage])), /does not belong/);
  // Prevention idea: section and restaurant come from the registration
  await assert.rejects(as(db, U['student@hth'], ({ q }) => q(`insert into prevention_ideas (waste_record_id, text) values ($1, 'x')`, [rec.id])));
  const idea = await as(db, U['student@hth'], ({ one }) => one(
    `insert into prevention_ideas (waste_record_id, text) values ($1, '  Bake the second batch only after 11:00  ') returning *`, [rec.id]));
  assert.equal(idea.section_id, bakery.id);
  assert.equal(idea.text, 'Bake the second batch only after 11:00');
  // Only the org admin adopts
  await as(db, U['manager.amsterdam@hth'], ({ q }) => q(`update prevention_ideas set status = 'adopted' where id = $1`, [idea.id]));
  assert.equal((await db.query('select status from prevention_ideas where id = $1', [idea.id])).rows[0].status, 'new');
  const ad = await as(db, U['orgadmin@hth'], ({ one }) => one(`update prevention_ideas set status = 'adopted', text = 'changed' where id = $1 returning *`, [idea.id]));
  assert.equal(ad.status, 'adopted');
  assert.equal(ad.text, 'Bake the second batch only after 11:00', 'text cannot be changed');
  assert.ok(ad.reviewed_by && ad.reviewed_at);
  // Points
  const lb = await as(db, U['student@hth'], async ({ one }) => (await one(`select leaderboard(null, $1) l`, [ID.ams])).l);
  assert.equal(lb.enabled, true);
  assert.equal(lb.prize, 'Lunch voucher');
  const b = lb.rows.find((r) => r.section_id === bakery.id);
  assert.equal(b.presence, 10);
  assert.equal(b.quality, 3, 'photo + weighed');
  assert.equal(b.ideas, 30, '5 for the idea, 25 because it was adopted');
  assert.equal(lb.rows[0].section_id, bakery.id);
  assert.equal(lb.rows.find((r) => r.section_id === salad.id).points, 0);
  assert.equal(lb.idea_of_period.section, 'Bakery');
  // Idea list: the student sees own and adopted ideas, never names of others
  const list = await as(db, U['student@hth'], async ({ one }) => (await one(`select prevention_ideas_list() l`)).l);
  assert.ok(list.some((i) => i.id === idea.id && i.mine));
  // Winners: org admin only
  await assert.rejects(as(db, U['student@hth'], ({ q }) => q(
    `insert into leaderboard_awards (restaurant_id, section_id, period_from, period_to) values ($1, $2, current_date - 7, current_date - 1)`, [ID.ams, bakery.id])));
  const aw = await as(db, U['orgadmin@hth'], ({ one }) => one(
    `insert into leaderboard_awards (restaurant_id, section_id, period_from, period_to, points, prize) values ($1, $2, current_date - 7, current_date - 1, 43, 'Lunch voucher') returning *`, [ID.ams, bakery.id]));
  assert.equal(aw.organization_id, ID.hth);
  const lb2 = await as(db, U['student@hth'], async ({ one }) => (await one(`select leaderboard(null, $1) l`, [ID.ams])).l);
  assert.equal(lb2.awards[0].section, 'Bakery');
  // Switched off again: no page, no ideas
  await as(db, U['orgadmin@hth'], ({ q }) => q(`update organizations set leaderboard_enabled = false where id = $1`, [ID.hth]));
  assert.equal((await as(db, U['student@hth'], async ({ one }) => (await one('select leaderboard() l')).l)).enabled, false);
  await assert.rejects(as(db, U['student@hth'], ({ q }) => q(`insert into prevention_ideas (waste_record_id, text) values ($1, 'Another idea')`, [rec.id])), /switched off/);
});

test('missing products: typed names show up, can be added and linked to past registrations', async () => {
  for (let i = 0; i < 2; i++) {
    await as(db, U['student@hth'], ({ q }) => q(...insertWaste({ restaurant_id: ID.ams, product_name: 'Spitskool', waste_category_id: ID.prepared, reason_id: ID.spoilage, weight_kg: 1.5 })));
  }
  const m = await as(db, U['manager.amsterdam@hth'], async ({ one }) => (await one('select missing_products() m')).m);
  const row = m.find((x) => x.name === 'Spitskool');
  assert.ok(row && row.records === 2 && Number(row.kg) === 3);
  assert.equal(row.waste_category_id, ID.prepared);
  // Students cannot link; the manager adds the product and links the past registrations
  await assert.rejects(as(db, U['student@hth'], ({ q }) => q('select link_missing_product(1, $1)', ['Spitskool'])), /Not allowed/);
  const p = await as(db, U['manager.amsterdam@hth'], ({ one }) => one(
    `insert into products (name, waste_category_id, purchase_price_per_kg, co2e_per_kg) values ('Spitskool', $1, 2, 0.26) returning id`, [ID.prepared]));
  const n = await as(db, U['manager.amsterdam@hth'], async ({ one }) => (await one('select link_missing_product($1, $2) n', [p.id, 'spitskool'])).n);
  assert.equal(n, 2);
  const r = (await db.query(`select product_id, purchase_value, co2e_kg from waste_records where product_id = $1`, [p.id])).rows;
  assert.equal(r.length, 2);
  assert.equal(Number(r[0].purchase_value), 3);
  assert.equal(Number(r[0].co2e_kg), 0.39);
  const m2 = await as(db, U['manager.amsterdam@hth'], async ({ one }) => (await one('select missing_products() m')).m);
  assert.ok(!m2.some((x) => x.name === 'Spitskool'));
});

test('opening days: per-day figures count only the days a restaurant is open', async () => {
  // 2026-10-05 is a Monday; a full week has 5 weekdays
  const days = async (od) => {
    await db.query(`update restaurants set open_days = $1 where id = $2`, [od, ID.ams]);
    return (await db.query(`select app.open_days_between(array[$1::bigint], '2026-10-05', '2026-10-11') n`, [ID.ams])).rows[0].n;
  };
  assert.equal(await days('{1,2,3,4,5}'), 5);
  assert.equal(await days('{1,2,3,4,5,6,7}'), 7);
  await assert.rejects(db.query(`update restaurants set open_days = '{8}' where id = $1`, [ID.ams]));
  // The dashboard reports the open days used for kg per day
  await db.query(`update restaurants set open_days = '{1,2,3,4,5}' where id = $1`, [ID.ams]);
  const d = await as(db, U['manager.amsterdam@hth'], async ({ one }) =>
    (await one(`select dashboard(null, $1, '2026-10-05', '2026-10-11') d`, [ID.ams])).d);
  assert.equal(d.totals.open_days, 5);
  await db.query(`update restaurants set open_days = '{1,2,3,4,5,6,7}' where id = $1`, [ID.ams]);
});

test('dashboard: waste per section for restaurants with sections', async () => {
  const sec = await db.query(`insert into sections (restaurant_id, name) values ($1, 'Grill test') returning id`, [ID.ams]);
  const rec = await as(db, U['student@hth'], ({ one }) => one(...insertWaste({ restaurant_id: ID.ams, product_name: 'Steak', waste_category_id: ID.prepared, reason_id: ID.spoilage, weight_kg: 2 })));
  await db.query(`update waste_records set section_id = $1 where id = $2`, [sec.rows[0].id, rec.id]);
  const d = await as(db, U['manager.amsterdam@hth'], async ({ one }) =>
    (await one(`select dashboard(null, $1, current_date - 1, current_date) d`, [ID.ams])).d);
  const row = d.by_section.find((x) => x.name === 'Grill test');
  assert.ok(row && Number(row.kg) >= 2 && row.restaurant);
  await db.query(`update sections set deleted_at = now() where id = $1`, [sec.rows[0].id]);
});

test('invoices: manager saves an invoice, waste of that product gets the invoice price, delete undoes it', async () => {
  const U2 = U['manager.amsterdam@hth'];
  // A fresh product without any invoices yet
  const prod = (await as(db, U2, ({ one }) => one(`insert into products (name, waste_category_id, purchase_price_per_kg) values ('Testtomaat', $1, 2) returning id`, [ID.prepared]))).id;
  // A tomato registration today, valued at the product price first
  const rec = await as(db, U['student@hth'], ({ one }) => one(...insertWaste({ restaurant_id: ID.ams, product_id: prod, reason_id: ID.spoilage, weight_kg: 2 })));
  assert.notEqual(rec.valuation_method, 'invoice');
  // Students cannot save invoices
  await assert.rejects(as(db, U['student@hth'], ({ q }) => q(`select save_invoice($1::jsonb)`,
    [JSON.stringify({ invoice_date: new Date().toISOString().slice(0, 10), items: [{ description: 'Tomaten', product_id: prod, quantity_kg: 10, line_total: 30 }] })])), /Not allowed/);
  const res = await as(db, U2, async ({ one }) => (await one(`select save_invoice($1::jsonb) r`, [JSON.stringify({
    restaurant_id: ID.ams, supplier_name: 'Groenteman Test', invoice_number: 'F-1', invoice_date: new Date(Date.now() - 86400000).toISOString().slice(0, 10),
    total_amount: 42, items: [
      { description: 'Tomaten tros 10 kg', product_id: prod, quantity: 1, unit: 'doos', quantity_kg: 10, line_total: 35 },
      { description: 'Statiegeld', line_total: 7 },
    ] })])).r);
  assert.equal(res.lines, 2);
  assert.equal(res.priced, 1);
  assert.ok(res.revalued >= 1);
  const after = (await db.query(`select valuation_method, unit_cost_per_kg, purchase_value from waste_records where id = $1`, [rec.id])).rows[0];
  assert.equal(after.valuation_method, 'invoice');
  assert.equal(Number(after.unit_cost_per_kg), 3.5);
  assert.equal(Number(after.purchase_value), 7);
  // The supplier was created by name and the product price follows the invoice
  assert.equal((await db.query(`select purchase_price_per_kg p from products where id = $1`, [prod])).rows[0].p * 1, 3.5);
  const list = await as(db, U2, async ({ one }) => (await one(`select invoices_list() l`)).l);
  const row = list.find((x) => x.id === res.id);
  assert.equal(row.supplier, 'Groenteman Test');
  assert.equal(row.priced, 1);
  // The Hague manager does not see an Amsterdam invoice
  const other = await as(db, U['manager.denhaag@hth'], async ({ one }) => (await one(`select invoices_list() l`)).l);
  assert.ok(!other.some((x) => x.id === res.id));
  // Another organization cannot read it
  const bistro = await as(db, U['admin@bistro'], async ({ one }) => (await one(`select invoice_get($1) g`, [res.id])).g);
  assert.equal(bistro, null);
  // Delete: the registration goes back to a non-invoice price, audit log not flooded
  const auditBefore = (await db.query(`select count(*)::int n from audit_log where entity = 'waste_records'`)).rows[0].n;
  await as(db, U2, ({ q }) => q(`select delete_invoice($1)`, [res.id]));
  const back = (await db.query(`select valuation_method from waste_records where id = $1`, [rec.id])).rows[0];
  assert.notEqual(back.valuation_method, 'invoice');
  assert.equal((await db.query(`select count(*)::int n from audit_log where entity = 'waste_records'`)).rows[0].n, auditBefore);
});

test('invoices: editing replaces the old version and keeps the file', async () => {
  const U2 = U['manager.amsterdam@hth'];
  const day = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
  const r1 = await as(db, U2, async ({ one }) => (await one(`select save_invoice($1::jsonb) r`, [JSON.stringify({
    restaurant_id: ID.ams, invoice_date: day, file_path: `org-${ID.hth}/x/test.pdf`, items: [{ description: 'Uien 5 kg', quantity_kg: 5, line_total: 6 }] })])).r);
  const r2 = await as(db, U2, async ({ one }) => (await one(`select save_invoice($1::jsonb) r`, [JSON.stringify({
    id: r1.id, restaurant_id: ID.ams, invoice_date: day, items: [{ description: 'Uien 5 kg', quantity_kg: 5, line_total: 7 }] })])).r);
  assert.notEqual(r2.id, r1.id);
  const list = await as(db, U2, async ({ one }) => (await one(`select invoices_list() l`)).l);
  assert.ok(!list.some((x) => x.id === r1.id));
  assert.equal(list.find((x) => x.id === r2.id).file_path, `org-${ID.hth}/x/test.pdf`);
  // A file from another organization's folder is refused
  await assert.rejects(as(db, U2, ({ q }) => q(`select save_invoice($1::jsonb)`, [JSON.stringify({
    restaurant_id: ID.ams, invoice_date: day, file_path: 'org-999/x.pdf', items: [{ description: 'x', line_total: 1 }] })])), /Invalid file/);
});

test('new organization in one step: platform admin only, restaurants, sections and a product copy', async () => {
  const p = { name: 'Culinaire School Test', default_language: 'nl', restaurants: [
    { name: 'Restaurant Eén', city: 'Utrecht', latitude: 52.0908, longitude: 5.1222, open_days: [1, 2, 3, 4, 5], sections: ['Warm', 'Koud'] },
    { name: 'Bistro Twee' } ], copy_products_from: ID.hth, copy_suppliers: true };
  await assert.rejects(as(db, U['orgadmin@hth'], ({ q }) => q(`select create_organization($1::jsonb)`, [JSON.stringify(p)])), /Not allowed/);
  const r = await as(db, U['admin@platform'], async ({ one }) => (await one(`select create_organization($1::jsonb) r`, [JSON.stringify(p)])).r);
  assert.equal(r.restaurants, 2);
  assert.equal(r.sections, 2);
  const src = (await db.query(`select count(*)::int n from products where organization_id = $1 and deleted_at is null and is_active`, [ID.hth])).rows[0].n;
  assert.equal(r.products, src);
  const rest = (await db.query(`select open_days, latitude from restaurants where organization_id = $1 and name = 'Restaurant Eén'`, [r.id])).rows[0];
  assert.equal(Number(rest.latitude), 52.0908);
  assert.deepEqual(rest.open_days.map(Number), [1, 2, 3, 4, 5]);
  const org = (await db.query(`select default_language, is_demo from organizations where id = $1`, [r.id])).rows[0];
  assert.equal(org.default_language, 'nl'); assert.equal(org.is_demo, false);
  // Same name twice is refused
  await assert.rejects(as(db, U['admin@platform'], ({ q }) => q(`select create_organization($1::jsonb)`, [JSON.stringify(p)])), /already exists/);
  // The new organization's data is invisible to Hotelschool users
  const seen = await as(db, U['orgadmin@hth'], async ({ one }) => (await one(`select count(*)::int n from restaurants where organization_id = $1`, [r.id])).n);
  assert.equal(seen, 0);
});

test('system check: change log keeps old and new values, important changes, gaps', async () => {
  const prod = (await db.query(`select id, purchase_price_per_kg from products where organization_id = $1 and deleted_at is null order by id limit 1`, [ID.hth])).rows[0];
  const t0 = (await db.query('select now() - interval \'1 second\' t')).rows[0].t;
  await db.query(`update organizations set is_demo = false where id = $1`, [ID.hth]);
  try {
    await as(db, U['orgadmin@hth'], ({ q }) => q(`update products set purchase_price_per_kg = 99.5 where id = $1`, [prod.id]));
    const log = (await db.query(`select details from audit_log where entity = 'products' and entity_id = $1 order by id desc limit 1`, [String(prod.id)])).rows[0].details;
    assert.deepEqual(log.changes.purchase_price_per_kg.map(Number), [Number(prod.purchase_price_per_kg), 99.5]);
    // An update that changes nothing writes no log line
    const n1 = (await db.query(`select count(*)::int n from audit_log`)).rows[0].n;
    await as(db, U['orgadmin@hth'], ({ q }) => q(`update products set purchase_price_per_kg = 99.5 where id = $1`, [prod.id]));
    assert.equal((await db.query(`select count(*)::int n from audit_log`)).rows[0].n, n1);
    // Registrations are not "important"; a price change is
    const inp = (await db.query(`select system_check_inputs($1, now() + interval '1 minute') i`, [t0])).rows[0].i;
    assert.ok(inp.changes.some((c) => c.entity === 'products' && c.changes && c.changes.purchase_price_per_kg));
    assert.ok(!inp.changes.some((c) => c.entity === 'waste_records'));
    assert.ok(inp.changes_all >= 1);
    // Gap: an active product without a price
    await db.query(`update products set purchase_price_per_kg = null where id = $1`, [prod.id]);
    const gaps = (await db.query(`select system_check_inputs(now(), now()) i`)).rows[0].i.gaps;
    assert.ok(gaps.some((g) => g.key === 'no_price' && g.count >= 1));
  } finally {
    await db.query(`update products set purchase_price_per_kg = $2 where id = $1`, [prod.id, prod.purchase_price_per_kg]);
    await db.query(`update organizations set is_demo = true where id = $1`, [ID.hth]);
  }
  // Only the platform admin sees results; users cannot call the inputs
  await db.query(`insert into system_checks (status, window_from, window_to) values ('ok', now() - interval '1 day', now())`);
  assert.equal((await as(db, U['orgadmin@hth'], ({ q }) => q('select * from system_checks'))).length, 0);
  assert.ok((await as(db, U['admin@platform'], ({ q }) => q('select * from system_checks'))).length >= 1);
  await assert.rejects(as(db, U['orgadmin@hth'], ({ q }) => q(`select system_check_inputs(now(), now())`)));
  await assert.rejects(as(db, U['orgadmin@hth'], ({ q }) => q(`select system_check_all_changes(1)`)), /Not allowed/);
});

test('sales: import a day, groups, guests from menus, dish links, waste % of food sales', async () => {
  const day = (await db.query(`select (app.local_date(now()) - 2)::text d`)).rows[0].d;
  const lines = [
    { group_name: 'Menu', item_name: 'Experience menu 3 course', qty: 10, incl: 300, excl: 275.23 },
    { group_name: 'Main course', item_name: 'Exp Main course Meat *', qty: 6, incl: 0, excl: 0 },
    { group_name: 'Main course', item_name: 'Exp Main course Vega *', qty: 4, incl: 0, excl: 0 },
    { group_name: 'Wine', item_name: 'GL Albet I Noya Brut', qty: 5, incl: 17.5, excl: 14.46 },
  ];
  const imp = (p) => as(db, U['manager.amsterdam@hth'], async ({ one }) => (await one(`select import_sales($1::jsonb) r`, [JSON.stringify(p)])).r);
  const r1 = await imp({ restaurant_id: ID.ams, period_from: day, period_to: day, file_name: 'day.xlsx', lines });
  assert.equal(r1.lines, 4); assert.equal(r1.replaced, false);
  // Other restaurants' managers cannot import here; students not at all
  await assert.rejects(as(db, U['manager.denhaag@hth'], ({ q }) => q(`select import_sales($1::jsonb)`,
    [JSON.stringify({ restaurant_id: ID.ams, period_from: day, lines })])), /Not allowed/);
  await assert.rejects(as(db, U['student@hth'], ({ q }) => q(`select import_sales($1::jsonb)`,
    [JSON.stringify({ restaurant_id: ID.ams, period_from: day, lines })])), /Not allowed/);
  // Groups are guessed: wine is a drink, the rest food
  const groups = (await db.query(`select group_name, kind, id from sales_groups where restaurant_id = $1 order by group_name`, [ID.ams])).rows;
  assert.equal(groups.find((g) => g.group_name === 'Wine').kind, 'drink');
  assert.equal(groups.find((g) => g.group_name === 'Menu').kind, 'food');
  // Ticking "Menu" as guests fills guests per day from sales, but never over a hand-entered count
  await db.query(`delete from daily_covers where restaurant_id = $1 and date = $2`, [ID.ams, day]);
  await as(db, U['manager.amsterdam@hth'], ({ q }) => q(`select set_sales_group($1, 'food', true)`, [groups.find((g) => g.group_name === 'Menu').id]));
  let cov = (await db.query(`select guests, source from daily_covers where restaurant_id = $1 and date = $2`, [ID.ams, day])).rows[0];
  assert.equal(cov.guests, 10); assert.equal(cov.source, 'sales');
  await db.query(`update daily_covers set guests = 12, source = 'manual' where restaurant_id = $1 and date = $2`, [ID.ams, day]);
  await imp({ restaurant_id: ID.ams, period_from: day, period_to: day, file_name: 'again.xlsx', lines });
  cov = (await db.query(`select guests, source from daily_covers where restaurant_id = $1 and date = $2`, [ID.ams, day])).rows[0];
  assert.equal(cov.guests, 12, 'hand-entered guests stay');
  assert.equal((await db.query(`select count(*)::int n from sales_reports where restaurant_id = $1 and period_from = $2 and deleted_at is null`, [ID.ams, day])).rows[0].n, 1, 'same day replaces');
  // Link the meat main to a dish with a portion, register waste on that dish
  const dish = (await db.query(`insert into menu_items (organization_id, restaurant_id, name, portion_size_g) values ($1, $2, 'Test meat main', 200) returning id`, [ID.hth, ID.ams])).rows[0].id;
  await as(db, U['manager.amsterdam@hth'], ({ q }) => q(`select link_sales_item('Exp Main course Meat *', $1, false)`, [dish]));
  await as(db, U['manager.amsterdam@hth'], ({ q }) => q(`select link_sales_item('Experience menu 3 course', null, true)`));
  const items = await as(db, U['manager.amsterdam@hth'], async ({ one }) => (await one(`select sales_items() s`)).s);
  assert.ok(items.some((i) => i.item_name === 'Exp Main course Meat *' && Number(i.menu_item_id) === Number(dish)));
  assert.ok(!items.some((i) => i.item_name === 'GL Albet I Noya Brut'), 'drinks are not offered as dishes');
  await db.query(`update waste_records set deleted_at = now() where restaurant_id = $1 and app.local_date(recorded_at) = $2`, [ID.ams, day]);
  const meat = (await db.query(`select id from products where organization_id = $1 and deleted_at is null limit 1`, [ID.hth])).rows[0].id;
  await db.query(`insert into waste_records (organization_id, restaurant_id, user_id, product_id, waste_category_id, reason_id, weight_kg, recorded_at, menu_item_id)
    select $1, $2, $3, $4, p.waste_category_id, (select id from waste_reasons limit 1), 0.3, ($5::date + time '20:00') at time zone 'Europe/Amsterdam', $6
      from products p where p.id = $4`, [ID.hth, ID.ams, U['student@hth'], meat, day, dish]);
  const s = await as(db, U['manager.amsterdam@hth'], async ({ one }) => (await one(`select sales_summary(null, $1, $2::date, $2::date) s`, [ID.ams, day])).s);
  assert.equal(s.has_sales, true);
  assert.equal(Number(s.food_sales_excl), 275.23);
  assert.equal(Number(s.dishes_sold), 6);
  const d = s.dishes.find((x) => Number(x.menu_item_id) === Number(dish));
  assert.equal(Number(d.sold), 6); assert.equal(Number(d.waste_kg), 0.3);
  assert.equal(Number(d.waste_pct), 25, '0.3 kg of 6 x 200 g');
  assert.equal(Number(s.waste_pct_of_food_sales), Math.round(Number(s.waste_value) / 275.23 * 10000) / 100);
  await assert.rejects(as(db, U['student@hth'], ({ q }) => q(`select sales_summary()`)), /Not allowed/);
  // Deleting the report removes guests that came from it (hand-entered ones stay)
  const rid = (await db.query(`select id from sales_reports where restaurant_id = $1 and period_from = $2 and deleted_at is null`, [ID.ams, day])).rows[0].id;
  await db.query(`update daily_covers set source = 'sales' where restaurant_id = $1 and date = $2`, [ID.ams, day]);
  await as(db, U['manager.amsterdam@hth'], ({ q }) => q(`select delete_sales_report($1)`, [rid]));
  assert.equal((await db.query(`select count(*)::int n from daily_covers where restaurant_id = $1 and date = $2`, [ID.ams, day])).rows[0].n, 0);
});

test('gallery: filter on estimated versus measured weights', async () => {
  const g = async (w) => (await as(db, U['manager.amsterdam@hth'], async ({ one }) =>
    (await one(`select gallery(p_limit => 100, p_weight => $1::text) g`, [w])).g));
  const all = await g(null); const est = await g('estimate'); const meas = await g('measured');
  assert.equal(Number(all.total), Number(est.total) + Number(meas.total));
  assert.ok(est.rows.every((r) => r.weight_source === 'estimate'));
  assert.ok(meas.rows.every((r) => r.weight_source !== 'estimate'));
});

test('sales switch: off by default, shown in app_meta', async () => {
  const m = await as(db, U['manager.amsterdam@hth'], async ({ one }) => (await one(`select app_meta(null, 'en') m`)).m);
  assert.equal(m.organization.sales_enabled, false);
});

test('inedible trim: counted in kg, not in avoidable value or leaderboard improvement; deleted supplier is no default', async () => {
  const trim = (await db.query(`select id, avoidable from waste_reasons where code = 'inedible' and organization_id is null`)).rows[0];
  assert.equal(trim.avoidable, false);
  const before = await as(db, U['orgadmin@hth'], async ({ one }) => (await one(`select dashboard(null, $1, current_date, current_date) d`, [ID.ams])).d);
  const rec = await as(db, U['manager.amsterdam@hth'], async ({ one }) =>
    one(...insertWaste({ restaurant_id: ID.ams, product_id: ID.tomato, reason_id: trim.id, weight_kg: 2 })));
  const after = await as(db, U['orgadmin@hth'], async ({ one }) => (await one(`select dashboard(null, $1, current_date, current_date) d`, [ID.ams])).d);
  assert.equal(Number(after.totals.kg) - Number(before.totals.kg), 2);
  assert.equal(Number(after.totals.unavoidable_kg) - Number(before.totals.unavoidable_kg), 2);
  assert.equal(Number(after.totals.unavoidable_value) - Number(before.totals.unavoidable_value), Number(rec.purchase_value));
  assert.equal(after.by_reason.find((r) => r.id === trim.id).avoidable, false);
  const meta = await as(db, U['student@hth'], async ({ one }) => (await one('select app_meta() m')).m);
  assert.equal(meta.waste_reasons.find((r) => r.code === 'inedible').avoidable, false);
  // supplier deleted: products lose it as default, so a registration of that product still saves
  const sup = (await db.query(`insert into suppliers (organization_id, name) values ($1, 'Old supplier') returning id`, [ID.hth])).rows[0].id;
  await db.query('update products set default_supplier_id = $1 where id = $2', [sup, ID.tomato]);
  await db.query('update suppliers set deleted_at = now() where id = $1', [sup]);
  assert.equal((await db.query('select default_supplier_id from products where id = $1', [ID.tomato])).rows[0].default_supplier_id, null);
  await as(db, U['manager.amsterdam@hth'], ({ one }) => one(...insertWaste({ restaurant_id: ID.ams, product_id: ID.tomato, reason_id: ID.spoilage, weight_kg: 1 })));
});

test('gallery hides inedible trim by default; industry examples readable by everyone', async () => {
  const trim = (await db.query(`select id from waste_reasons where code = 'inedible' and organization_id is null`)).rows[0].id;
  const path = (await db.query(`select 'org-' || $1 || '/t/trim.jpg' p`, [ID.hth])).rows[0].p;
  await as(db, U['manager.amsterdam@hth'], ({ one }) => one(...insertWaste({ restaurant_id: ID.ams, product_id: ID.tomato, reason_id: trim, weight_kg: 3, photo_path: path })));
  const g = (o) => as(db, U['orgadmin@hth'], async ({ one }) =>
    (await one(`select gallery_photos(null, null, null, null, null, 100, 0, 'en', 'heaviest', null, $1) g`, [o])).g);
  const hide = await g(null); const show = await g('show'); const only = await g('only');
  assert.ok(!hide.rows.some((r) => r.photo_path === path));
  assert.ok(show.rows.some((r) => r.photo_path === path));
  assert.ok(only.rows.length >= 1 && only.rows.every((r) => r.reason === 'Inedible trim (peel, seeds, bones)'));
  assert.equal(show.total, hide.total + only.total);
  const ex = await as(db, U['student@hth'], ({ q }) => q('select code, kind, source_url from industry_examples'));
  // 15 cases from 0035 + 4 from 0048, plus KITRO practices; a source is a web page or a report we host in web/docs/
  assert.equal(ex.filter((r) => r.kind === 'case').length, 19);
  assert.ok(ex.every((r) => r.source_url.startsWith('https://') || r.source_url.startsWith('docs/')) && !ex.some((r) => /orbisk|winnow/i.test(r.code + r.source_url)));
  await assert.rejects(as(db, U['orgadmin@hth'], ({ q }) => q(`insert into industry_examples (code, who, title, solution, source_name, source_url) values ('x','x','{}','{}','x','https://x')`)));
});

test('missing days: kg per day only counts registered days; daily series, streak and usage health', async () => {
  const d = await as(db, U['orgadmin@hth'], async ({ one }) => (await one(`select dashboard(null, $1, current_date - 27, current_date) d`, [ID.ams])).d);
  if (Number(d.totals.kg) > 0) {
    assert.ok(d.totals.registered_days >= 1);
    assert.ok(Number(d.totals.kg_per_day) > 0);
  }
  const daily = await as(db, U['orgadmin@hth'], async ({ one }) => (await one(`select dashboard_daily(null, $1, current_date - 27, current_date) d`, [ID.ams])).d);
  assert.ok(daily.days.length >= 365);
  const last = daily.days[daily.days.length - 1];
  assert.equal(last.d, daily.today);
  assert.ok(['n', 'kg', 'akg', 'guests', 'tmax', 'rain', 'open'].every((k) => k in last));
  // a day without registrations is n = 0 (the page treats it as "no data"); guests only on registered days
  assert.ok(daily.days.filter((x) => x.n === 0).every((x) => x.guests == null));
  // managers only, and only their own organization's restaurants
  await assert.rejects(as(db, U['student@hth'], ({ one }) => one(`select dashboard_daily(null, null, null, null)`)));
  await assert.rejects(as(db, U['admin@bistro'], ({ one }) => one(`select dashboard_daily(null, $1, null, null)`, [ID.ams])));
  // streak: everyone with access to the restaurant; today counts once registered
  await as(db, U['manager.amsterdam@hth'], ({ one }) => one(...insertWaste({ restaurant_id: ID.ams, product_id: ID.tomato, reason_id: ID.spoilage, weight_kg: 0.5 })));
  const st = await as(db, U['manager.amsterdam@hth'], async ({ one }) => (await one(`select registration_streak($1) s`, [ID.ams])).s);
  assert.equal(st.today, true);
  assert.ok(st.current >= 1 && st.best >= st.current);
  await assert.rejects(as(db, U['admin@bistro'], ({ one }) => one(`select registration_streak($1)`, [ID.ams])));
  // usage health: Amsterdam registered today, so it is active with nothing missed
  const h = await as(db, U['orgadmin@hth'], async ({ one }) => (await one(`select usage_health(null) h`)).h);
  const ams = h.rows.find((r) => r.restaurant_id === ID.ams);
  assert.equal(ams.status, 'active');
  assert.equal(ams.missed, 0);
  assert.ok(!h.rows.some((r) => r.restaurant_id === ID.bistroRest));
  await assert.rejects(as(db, U['student@hth'], ({ one }) => one(`select usage_health(null)`)));
});

test('closed days: waste logged on a closed day is in the total, not in kg per registered day', async () => {
  const one = async (sql, p) => (await db.query(sql, p)).rows[0];
  const old = (await one('select open_days from restaurants where id = $1', [ID.ams])).open_days;
  await db.query(`update restaurants set open_days = '{1,2,3,4,5}' where id = $1`, [ID.ams]);
  try {
    // the most recent Saturday at least a week ago, inside a 4-week window
    const sat = (await one(`select (current_date - 7 - ((extract(isodow from current_date)::int + 1) % 7))::date d`)).d;
    const rec = await as(db, U['manager.amsterdam@hth'], ({ one: o }) => o(...insertWaste({ restaurant_id: ID.ams, product_id: ID.tomato, reason_id: ID.spoilage, weight_kg: 0.15 })));
    await db.query(`update waste_records set recorded_at = ($2::date + time '12:00') at time zone 'Europe/Amsterdam' where id = $1`, [rec.id, sat]);
    const d = await as(db, U['orgadmin@hth'], async ({ one: o }) => (await o(`select dashboard(null, $1, current_date - 27, current_date) d`, [ID.ams])).d);
    const exp = await one(`select coalesce(sum(weight_kg), 0) kg, count(distinct (recorded_at at time zone 'Europe/Amsterdam')::date)::int n
        from waste_records where restaurant_id = $1 and deleted_at is null
         and (recorded_at at time zone 'Europe/Amsterdam')::date between current_date - 27 and current_date
         and extract(isodow from (recorded_at at time zone 'Europe/Amsterdam')::date) between 1 and 5`, [ID.ams]);
    assert.equal(d.totals.registered_days, exp.n);
    assert.equal(Number(d.totals.kg_per_day), Number((await one('select round($1::numeric / greatest(1, $2::int), 2) v', [exp.kg, exp.n])).v));
    // the Saturday's kilos are still in the total
    const all = await one(`select coalesce(sum(weight_kg), 0) kg from waste_records where restaurant_id = $1 and deleted_at is null
         and (recorded_at at time zone 'Europe/Amsterdam')::date between current_date - 27 and current_date`, [ID.ams]);
    assert.ok(Number(all.kg) - Number(exp.kg) >= 0.15 - 1e-9);
    // the daily series marks the Saturday as closed, so the page leaves it out of averages and the best day
    const daily = await as(db, U['orgadmin@hth'], async ({ one: o }) => (await o(`select dashboard_daily(null, $1, current_date - 27, current_date) d`, [ID.ams])).d);
    const satRow = daily.days.find((x) => x.d === sat.toISOString().slice(0, 10));
    assert.equal(satRow.open, false);
    assert.ok(satRow.n >= 1);
  } finally {
    await db.query('update restaurants set open_days = $2 where id = $1', [ID.ams, old]);
  }
});

test('page access: org admin hides pages per role, the student menu follows, managers cannot change it', async () => {
  try {
    await as(db, U['orgadmin@hth'], ({ q }) => q(`update organizations set hidden_pages = $1 where id = $2`,
      [{ employee: ['records', 'gallery'], restaurant_manager: ['leaderboard'] }, ID.hth]));
    const student = await as(db, U['student@hth'], async ({ one }) => (await one('select app_meta() m')).m);
    assert.deepEqual(student.hidden_pages, ['records', 'gallery']);
    const mgr = await as(db, U['manager.amsterdam@hth'], async ({ one }) => (await one('select app_meta() m')).m);
    assert.deepEqual(mgr.hidden_pages, ['leaderboard']);
    const admin = await as(db, U['orgadmin@hth'], async ({ one }) => (await one('select app_meta() m')).m);
    assert.deepEqual(admin.hidden_pages, []);
    assert.deepEqual(admin.organization.hidden_pages.employee, ['records', 'gallery']);
    const sup = await as(db, U['admin@platform'], async ({ one }) => (await one('select app_meta($1) m', [ID.hth])).m);
    assert.deepEqual(sup.hidden_pages, []);
    // another organization is not affected
    const bistro = await as(db, U['admin@bistro'], async ({ one }) => (await one('select app_meta() m')).m);
    assert.deepEqual(bistro.hidden_pages, []);
    // a manager's update touches nothing (RLS), unknown roles or pages are refused
    const upd = await as(db, U['manager.amsterdam@hth'], ({ q }) => q(`update organizations set hidden_pages = '{}' where id = $1 returning id`, [ID.hth]));
    assert.equal(upd.length, 0);
    await assert.rejects(as(db, U['orgadmin@hth'], ({ q }) => q(`update organizations set hidden_pages = $1 where id = $2`, [{ org_admin: ['records'] }, ID.hth])));
    await assert.rejects(as(db, U['orgadmin@hth'], ({ q }) => q(`update organizations set hidden_pages = $1 where id = $2`, [{ employee: ['settings'] }, ID.hth])));
  } finally {
    await db.query(`update organizations set hidden_pages = '{}' where id = $1`, [ID.hth]);
  }
});

test('interventions: students read them with the effect, but cannot edit or create', async () => {
  const mgr = await as(db, U['manager.amsterdam@hth'], async ({ one }) => (await one('select interventions_list() l')).l);
  const stu = await as(db, U['student@hth'], async ({ one }) => (await one('select interventions_list() l')).l);
  assert.ok(mgr.length > 0);
  assert.equal(stu.length, mgr.length);
  assert.ok(stu.every((i) => i.can_edit === false));
  assert.ok(stu.every((i) => 'effect' in i));
  const upd = await as(db, U['student@hth'], ({ q }) => q(`update interventions set title = 'x' where id = $1 returning id`, [stu[0].id]));
  assert.equal(upd.length, 0);
  await assert.rejects(as(db, U['student@hth'], ({ q }) => q(`insert into interventions (organization_id, restaurant_id, title, start_date)
    values ($1, $2, 'x', current_date)`, [ID.hth, ID.ams])));
  // another organization still sees none of them
  const other = await as(db, U['admin@bistro'], async ({ one }) => (await one('select interventions_list($1) l', [ID.hth])).l);
  assert.ok(other.every((i) => !stu.some((s) => s.id === i.id)));
});
