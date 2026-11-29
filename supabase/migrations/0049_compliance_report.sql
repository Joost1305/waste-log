-- 0049  Compliance report per site: the evidence rules and auditors ask for (EU Waste Framework Directive,
--       national laws to come, ISO 20001): a measured baseline per site, the trend since, how complete the
--       measurement is, and how much of it was weighed rather than estimated.
--
--  Rules (same as the dashboard):
--   - Only open days count as measurement days (restaurants.open_days); a day without registrations is "no data".
--   - Baseline = the first 30 registered open days of a site; current = the last 30 up to the end date.
--     With fewer than 60 registered days the two overlap and no change is reported.
--   - Per guest only on registered days that have a guest number.
--   - Weighed = typed in or read from a scale photo; estimated = AI estimate from a photo.
--   - Today is never included: the day is not finished.
--  Managers see their own restaurants, org admins all of the organization (security invoker: RLS applies).

-- One row per site per day with registrations, up to and including p_to
create or replace function app.compliance_days(p_org bigint, p_rids bigint[], p_to date)
returns table (rid bigint, d date, open boolean, n bigint, kg numeric, akg numeric, est_kg numeric, est_n bigint,
               aval numeric, co2 numeric, guests int)
language sql stable security invoker set search_path = '' as $$
  select w.restaurant_id, app.local_date(w.recorded_at),
         extract(isodow from app.local_date(w.recorded_at))::smallint = any (coalesce(r.open_days, '{1,2,3,4,5,6,7}'::smallint[])),
         count(*), sum(w.weight_kg),
         coalesce(sum(w.weight_kg) filter (where app.reason_avoidable(w.reason_id)), 0),
         coalesce(sum(w.weight_kg) filter (where w.weight_source = 'estimate'), 0),
         count(*) filter (where w.weight_source = 'estimate'),
         coalesce(sum(w.purchase_value) filter (where app.reason_avoidable(w.reason_id)), 0),
         coalesce(sum(w.co2e_kg), 0),
         max(c.guests)
    from public.waste_records w
    join public.restaurants r on r.id = w.restaurant_id
    left join public.daily_covers c on c.restaurant_id = w.restaurant_id and c.date = app.local_date(w.recorded_at) and c.guests > 0
   where w.organization_id = p_org and w.restaurant_id = any (p_rids) and w.deleted_at is null
     and w.recorded_at < ((p_to + 1)::timestamp at time zone 'Europe/Amsterdam')
   group by w.restaurant_id, app.local_date(w.recorded_at), r.open_days
$$;
revoke execute on function app.compliance_days(bigint, bigint[], date) from public, anon;
grant execute on function app.compliance_days(bigint, bigint[], date) to authenticated;

create or replace function public.compliance_report(p_org bigint default null, p_from date default null, p_to date default null, p_lang text default 'en')
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  v_org  bigint := app.effective_org(p_org);
  v_to   date := least(coalesce(p_to, app.local_date(now()) - 1), app.local_date(now()) - 1);
  v_from date;
  v_rids bigint[];
  v_out  jsonb;
begin
  if app.rank() < 30 then raise exception 'Not allowed' using errcode = '42501'; end if;
  v_from := coalesce(p_from, v_to - 364);
  if v_from > v_to then raise exception 'Start date is after the end date' using errcode = '22023'; end if;
  v_rids := array(select r.id from public.restaurants r where r.organization_id = v_org and r.deleted_at is null and r.id = any (app.restaurant_ids()));

  with days as (select * from app.compliance_days(v_org, v_rids, v_to)),
  od as (  -- registered open days, numbered from the first and from the last
    select x.*, row_number() over (partition by x.rid order by x.d) rn_first, row_number() over (partition by x.rid order by x.d desc) rn_last,
           count(*) over (partition by x.rid) n_open
      from days x where x.open),
  win as (
    select o.rid, w.k,
           min(o.d) d_from, max(o.d) d_to, count(*) n_days, sum(o.kg) kg, sum(o.akg) akg,
           count(*) filter (where o.guests is not null) guest_days,
           sum(o.guests) guests, sum(o.kg) filter (where o.guests is not null) kg_g, sum(o.akg) filter (where o.guests is not null) akg_g
      from od o cross join lateral (values ('baseline'), ('current')) w(k)
     where (w.k = 'baseline' and o.rn_first <= 30) or (w.k = 'current' and o.rn_last <= 30)
     group by o.rid, w.k),
  winj as (
    select rid, jsonb_object_agg(k, jsonb_build_object('from', d_from, 'to', d_to, 'days', n_days,
             'kg_per_day', round(kg / n_days, 2), 'akg_per_day', round(akg / n_days, 2),
             'guest_days', guest_days, 'guests', guests,
             'g_per_guest', case when guests > 0 then round(kg_g * 1000 / guests, 1) end,
             'ag_per_guest', case when guests > 0 then round(akg_g * 1000 / guests, 1) end)) j
      from win group by rid),
  per as (  -- the chosen period
    select x.rid, sum(x.n) records, sum(x.kg) kg, sum(x.akg) akg, sum(x.est_kg) est_kg, sum(x.est_n) est_n,
           sum(x.aval) aval, sum(x.co2) co2, count(*) filter (where x.open) reg_days,
           count(*) filter (where x.open and x.guests is not null) guest_days,
           sum(x.guests) filter (where x.open) guests,
           sum(x.kg) filter (where x.open and x.guests is not null) kg_g, sum(x.akg) filter (where x.open and x.guests is not null) akg_g,
           min(x.d) first_d, max(x.d) last_d
      from days x where x.d between v_from and v_to group by x.rid),
  firsts as (select rid, min(d) first_ever from days group by rid),
  opn as (  -- open days in the period, counted from the site's first registration (before that it had not started)
    select r.id rid, count(g.g) open_days
      from public.restaurants r join firsts f on f.rid = r.id
      cross join lateral generate_series(greatest(v_from, f.first_ever), v_to, interval '1 day') g
     where extract(isodow from g.g)::smallint = any (coalesce(r.open_days, '{1,2,3,4,5,6,7}'::smallint[]))
     group by r.id),
  mon as (
    select x.rid, date_trunc('month', x.d)::date m, count(*) filter (where x.open) reg_days, sum(x.n) records,
           sum(x.kg) kg, sum(x.akg) akg, sum(x.est_kg) est_kg, sum(x.aval) aval,
           count(*) filter (where x.open and x.guests is not null) guest_days, sum(x.guests) filter (where x.open) guests,
           sum(x.kg) filter (where x.open and x.guests is not null) kg_g, sum(x.akg) filter (where x.open and x.guests is not null) akg_g
      from days x where x.d between v_from and v_to group by 1, 2),
  monj as (
    select rid, jsonb_agg(jsonb_build_object('month', m, 'reg_days', reg_days, 'records', records, 'kg', round(kg, 2), 'akg', round(akg, 2),
             'est_kg', round(est_kg, 2), 'avoidable_value', round(aval, 2), 'guest_days', guest_days, 'guests', guests,
             'g_per_guest', case when guests > 0 then round(kg_g * 1000 / guests, 1) end,
             'ag_per_guest', case when guests > 0 then round(akg_g * 1000 / guests, 1) end) order by m) j
      from mon group by rid),
  cause as (
    select w.restaurant_id rid, app.lbl(wr.labels, p_lang) reason, app.reason_avoidable(w.reason_id) avoidable,
           sum(w.weight_kg) kg, count(*) n
      from public.waste_records w join public.waste_reasons wr on wr.id = w.reason_id
     where w.organization_id = v_org and w.restaurant_id = any (v_rids) and w.deleted_at is null
       and w.recorded_at >= (v_from::timestamp at time zone 'Europe/Amsterdam')
       and w.recorded_at <  ((v_to + 1)::timestamp at time zone 'Europe/Amsterdam')
     group by 1, 2, 3),
  causej as (select rid, jsonb_agg(jsonb_build_object('reason', reason, 'avoidable', avoidable, 'kg', round(kg, 2), 'records', n) order by kg desc) j
      from cause group by rid)
  select jsonb_agg(jsonb_build_object(
           'restaurant_id', r.id, 'name', r.name, 'city', r.city, 'open_days', to_jsonb(r.open_days),
           'first_registration', f.first_ever, 'registered_days_total', (select max(o.n_open) from od o where o.rid = r.id),
           'period', case when p.rid is null then null else jsonb_build_object(
              'records', p.records, 'kg', round(p.kg, 2), 'akg', round(p.akg, 2), 'inedible_kg', round(p.kg - p.akg, 2),
              'est_kg', round(p.est_kg, 2), 'est_records', p.est_n,
              'weighed_pct', case when p.kg > 0 then round((p.kg - p.est_kg) * 100 / p.kg, 1) end,
              'avoidable_value', round(p.aval, 2), 'co2e_kg', round(p.co2, 1),
              'open_days', coalesce(op.open_days, 0), 'registered_days', p.reg_days,
              'coverage_pct', case when op.open_days > 0 then round(p.reg_days * 100.0 / op.open_days, 1) end,
              'guest_days', p.guest_days, 'guests', p.guests,
              'guest_coverage_pct', case when p.reg_days > 0 then round(p.guest_days * 100.0 / p.reg_days, 1) end,
              'g_per_guest', case when p.guests > 0 then round(p.kg_g * 1000 / p.guests, 1) end,
              'ag_per_guest', case when p.guests > 0 then round(p.akg_g * 1000 / p.guests, 1) end,
              'first', p.first_d, 'last', p.last_d) end,
           'windows', wj.j, 'months', coalesce(mj.j, '[]'::jsonb), 'causes', coalesce(cj.j, '[]'::jsonb))
           order by r.name) into v_out
    from public.restaurants r
    left join firsts f on f.rid = r.id left join per p on p.rid = r.id left join opn op on op.rid = r.id
    left join winj wj on wj.rid = r.id left join monj mj on mj.rid = r.id left join causej cj on cj.rid = r.id
   where r.id = any (v_rids);

  return jsonb_build_object('from', v_from, 'to', v_to, 'generated_at', now(),
    'organization', (select o.name from public.organizations o where o.id = v_org),
    'benchmark_segment', (select o.benchmark_segment from public.organizations o where o.id = v_org),
    'sites', coalesce(v_out, '[]'::jsonb));
end $$;
revoke execute on function public.compliance_report(bigint, date, date, text) from public, anon;
grant execute on function public.compliance_report(bigint, date, date, text) to authenticated;
