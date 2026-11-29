-- 0048  Benchmarks per segment, and practices and cases from the KITRO Food Waste Report (2026).
--   1. benchmarks: one row per kind of kitchen (academic canteen, restaurant, hotel ...). Same for every organization,
--      read-only in the app, always with a source. Two kinds of number, never mixed:
--        - all waste per guest (incl. inedible trim): typical_g (average in published measurements) and too_high_g
--        - avoidable waste per guest: good_g (good practice) and model_g (best in class)
--      Reference values: BAFU / United Against Waste / ZHAW, Leitfaden Gastronomie 2026 (g per main meal of ~450 g).
--      Typical values: EPA Ireland, food waste per cover, measured 2016-2018.
--   2. organizations.benchmark_segment: which benchmark the dashboard shows big. The others are shown small.
--      Existing organizations (Hotelschool The Hague and its demo) start on academic canteen; new ones on restaurant.
--   3. industry_examples gets kind ('case' or 'practice') and segment. Practices are short how-tos per segment;
--      cases have a measured result. Both are other people's claims, kept apart from the organization's own.

create table if not exists public.benchmarks (
  id           bigint generated always as identity primary key,
  segment      text not null unique,
  labels       jsonb not null,
  typical_g    numeric,         -- all waste per guest, average of published measurements
  typical_note jsonb,
  typical_source text, typical_url text,
  too_high_g   numeric,         -- all waste per guest; above this the losses are too high
  good_g       numeric,         -- avoidable waste per guest: good practice
  model_g      numeric,         -- avoidable waste per guest: best in class
  ref_group    jsonb,           -- the business group in the reference table
  ref_source   text, ref_url text,
  note         jsonb,
  sort_order   int not null default 0
);
alter table public.benchmarks enable row level security;
create policy benchmarks_read on public.benchmarks for select to authenticated using (true);
revoke all on public.benchmarks from anon;
grant select on public.benchmarks to authenticated;

insert into public.benchmarks (segment, labels, typical_g, typical_note, typical_source, typical_url, too_high_g, good_g, model_g, ref_group, ref_source, ref_url, note, sort_order)
select v.segment, v.labels::jsonb, v.typical, v.tnote::jsonb, v.tsrc, v.turl, v.high, v.good, v.model, v.grp::jsonb,
       'BAFU / United Against Waste / ZHAW, Leitfaden Gastronomie 2026', 'https://www.bafu.admin.ch/dam/en/sd-web/arpc98nMQxQt/Leitfaden_Gastronomie_2026_V2.pdf',
       v.note::jsonb, v.ord
from (values
  ('academic_canteen', '{"en":"Academic canteen","nl":"Academische kantine (mensa)"}',
   null::numeric, null, null, null, 120, 45, 20,
   '{"en":"Community catering, incl. university canteens (Mensen)","nl":"Gemeenschapsverpleging, incl. universitaire mensa''s"}',
   '{"en":"Published university canteen studies range from 61 g (plate waste only, China) to 127 g (all waste, Portugal 2024) per guest.","nl":"Gepubliceerde studies in universitaire kantines lopen van 61 g (alleen bordresten, China) tot 127 g (alle waste, Portugal 2024) per gast."}', 1),
  ('workplace_canteen', '{"en":"Workplace canteen","nl":"Bedrijfsrestaurant"}',
   78, '{"en":"Irish canteens, average","nl":"Ierse kantines, gemiddeld"}', 'EPA Ireland', 'https://www.epa.ie/media/epa-2020/monitoring-amp-assessment/circular-economy/Food-waste-in-Canteens-v3.pdf',
   120, 45, 20, '{"en":"Community catering","nl":"Gemeenschapsverpleging"}', null, 2),
  ('restaurant', '{"en":"Restaurant","nl":"Restaurant"}',
   263, '{"en":"Irish full-service restaurants, average","nl":"Ierse restaurants met bediening, gemiddeld"}', 'EPA Ireland', 'https://www.epa.ie/media/epa-2020/monitoring-amp-assessment/circular-economy/Food-waste-in-Full-Service-Restaurants-v3.pdf',
   120, 45, 20, '{"en":"Hotels and independent restaurants","nl":"Hotels en zelfstandige restaurants"}', null, 3),
  ('quick_service', '{"en":"Quick service / chain","nl":"Fastfood / keten"}',
   146, '{"en":"Irish quick-service restaurants, average","nl":"Ierse quick-service restaurants, gemiddeld"}', 'EPA Ireland', 'https://www.epa.ie/media/epa-2020/monitoring-amp-assessment/circular-economy/food-waste-in-Quick-Service-Restaurants-v3.pdf',
   100, 40, 10, '{"en":"Chains with standardised concepts","nl":"Ketens met een vast concept"}', null, 4),
  ('hotel', '{"en":"Hotel","nl":"Hotel"}',
   360, '{"en":"Irish hotels, average","nl":"Ierse hotels, gemiddeld"}', 'EPA Ireland', 'https://www.epa.ie/media/epa-2020/monitoring-amp-assessment/circular-economy/Food-waste-in-Hotels--Daily-v3.pdf',
   120, 45, 20, '{"en":"Hotels and independent restaurants","nl":"Hotels en zelfstandige restaurants"}', null, 5),
  ('hospital', '{"en":"Hospital","nl":"Ziekenhuis"}',
   null, null, null, null, 140, 90, 45, '{"en":"Hospital catering","nl":"Ziekenhuiscatering"}', null, 6)
) as v(segment, labels, typical, tnote, tsrc, turl, high, good, model, grp, note, ord)
on conflict (segment) do nothing;

alter table public.organizations add column if not exists benchmark_segment text not null default 'restaurant'
  references public.benchmarks(segment) on update cascade;
-- The bistro demo stays on restaurant: it shows how another kind of kitchen looks
update public.organizations set benchmark_segment = 'academic_canteen' where benchmark_segment = 'restaurant' and slug <> 'demo-bistro-group';

-- app_meta: the dashboard needs the main benchmark without an extra call
do $do$
declare d text;
begin
  d := pg_get_functiondef('public.app_meta(bigint, text)'::regprocedure);
  if position('''benchmark_segment''' in d) = 0 then
    if position('''hidden_pages'', o.hidden_pages' in d) = 0 then raise exception 'app_meta: pattern not found'; end if;
    d := replace(d, '''hidden_pages'', o.hidden_pages', '''hidden_pages'', o.hidden_pages, ''benchmark_segment'', o.benchmark_segment');
    execute d;
  end if;
end $do$;

-- Practices and cases
alter table public.industry_examples add column if not exists kind text not null default 'case' check (kind in ('case', 'practice'));
alter table public.industry_examples add column if not exists segment text references public.benchmarks(segment) on update cascade;

insert into public.industry_examples (code, who, place, year, category_id, title, solution, result, result_change_pct, source_name, source_url, reason_codes, sort_order, kind, segment)
select v.code, v.who, v.place, v.year, (select c.id from public.best_practice_categories c where c.code = v.cat and c.organization_id is null),
       v.title::jsonb, v.solution::jsonb, v.result::jsonb, v.pct, v.src, v.url, v.reasons, v.ord, v.kind, v.seg
from (values
  -- cases
  ('kitro-luc', 'Hotel Luc, Autograph Collection', 'Berlin, DE', '2026', 'production',
   '{"en":"Measure first, then trim portions and production","nl":"Eerst meten, dan porties en productie bijstellen"}',
   '{"en":"The team thought waste was under control until they measured it. On the data they adjusted portion sizes and production volumes, turned surplus bread into granola and pastries, and ran team workshops on waste.","nl":"Het team dacht dat de verspilling onder controle was, tot ze gingen meten. Op basis van de data pasten ze portiegroottes en productievolumes aan, maakten ze van overgebleven brood granola en gebak, en hielden ze workshops met het team."}',
   '{"en":"49% less edible waste. EUR 72,892 saved a year; over 30 months EUR 184,000 in food cost and 24,000 kg of edible food.","nl":"49% minder eetbare verspilling. 72.892 euro per jaar bespaard; in 30 maanden 184.000 euro aan foodcost en 24.000 kg eetbaar voedsel."}',
   -49::numeric, 'KITRO Food Waste Report 2026', 'docs/kitro-food-waste-report-2026.pdf', '{overproduction,plate}'::text[], 16, 'case', 'hotel'),
  ('kitro-hospital', 'City hospital (55,000 patients a year)', 'Switzerland', '2026', 'production',
   '{"en":"Recalculate production volumes, even under strict rules","nl":"Productievolumes herberekenen, ook onder strenge regels"}',
   '{"en":"Strict hygiene rules and processes nobody had questioned for years. Measuring showed where the losses were; the kitchen recalculated its production volumes and used the data to back each change.","nl":"Strenge hygiëneregels en processen die jarenlang niemand had bevraagd. Meten liet zien waar de verliezen zaten; de keuken herberekende de productievolumes en onderbouwde elke wijziging met data."}',
   '{"en":"7% less edible waste and EUR 61,523 saved a year (CHF 45,000 in 18 months).","nl":"7% minder eetbare verspilling en 61.523 euro per jaar bespaard (45.000 Zwitserse frank in 18 maanden)."}',
   -7, 'KITRO Food Waste Report 2026', 'docs/kitro-food-waste-report-2026.pdf', '{overproduction}'::text[], 17, 'case', 'hospital'),
  ('kitro-arosa', 'A-ROSA Sena river cruise ship', 'Rhine, DE', '2025', 'service',
   '{"en":"Find the high-waste items, review them every two weeks","nl":"Zoek de grootste waste-items, bespreek ze elke twee weken"}',
   '{"en":"A buffet galley for 350 guests and crew a day, with fixed menus and strict procedures. The team measured for nine months, picked out the items with the most waste, cut their production volumes, slimmed down the buffet and menus, and reviewed the data together every two weeks.","nl":"Een buffetkeuken voor 350 gasten en bemanning per dag, met vaste menu''s en strikte procedures. Het team mat negen maanden, zocht de items met de meeste waste, verlaagde de productie daarvan, maakte buffet en menu''s slanker en besprak de data elke twee weken samen."}',
   '{"en":"Edible waste down 35% in one season (more than 2.5 t); EUR 21,671 saved a year.","nl":"Eetbare verspilling 35% lager in één seizoen (ruim 2,5 ton); 21.671 euro per jaar bespaard."}',
   -35, 'KITRO Food Waste Report 2026', 'docs/kitro-food-waste-report-2026.pdf', '{overproduction}'::text[], 18, 'case', 'hotel'),
  ('thuenen-canteen', 'German canteens (KAHV programme)', 'Germany', '2025', 'service',
   '{"en":"Smaller portions and a discount at the end of service","nl":"Kleinere porties en korting aan het eind van de service"}',
   '{"en":"A corporate canteen serving about 1,800 guests a day took seven measures, among them an awareness campaign, smaller portions and discounted meals towards the end of service. Two cafeterias in the same programme measured before and after.","nl":"Een bedrijfsrestaurant met zo''n 1.800 gasten per dag nam zeven maatregelen, waaronder een bewustwordingscampagne, kleinere porties en afgeprijsde maaltijden tegen het einde van de service. Twee cafetaria''s in hetzelfde programma maten voor en na."}',
   '{"en":"46% less waste in six months (2,059 kg). The cafeterias went from 151 to 51 g and from 89 to 49 g per meal.","nl":"46% minder verspilling in zes maanden (2.059 kg). De cafetaria''s gingen van 151 naar 51 g en van 89 naar 49 g per maaltijd."}',
   -46, 'Thünen Institute, project brief 2025', 'https://www.thuenen.de/media/publikationen/project_brief/Project_brief_2025_17a.pdf', '{overproduction,plate}'::text[], 19, 'case', 'workplace_canteen'),

  -- practices: academic canteens
  ('kp-acad-timetable', 'KITRO Food Waste Report', null, '2026', 'production',
   '{"en":"Cook to the lecture timetable","nl":"Kook op het collegerooster"}',
   '{"en":"Without registration there is no headcount, but the timetable tells you when the rush comes. Use it as a rough demand signal and time the batches to it, instead of cooking everything before opening.","nl":"Zonder aanmelding is er geen aantal, maar het rooster vertelt wanneer de drukte komt. Gebruik het als grove vraagvoorspelling en stem de batches erop af, in plaats van alles voor opening te koken."}',
   null, null, 'KITRO Food Waste Report 2026', 'docs/kitro-food-waste-report-2026.pdf', '{overproduction}'::text[], 101, 'practice', 'academic_canteen'),
  ('kp-acad-portions', 'KITRO Food Waste Report', null, '2026', 'service',
   '{"en":"Portion choice for sides and starches","nl":"Portiekeuze bij bijgerechten en zetmeel"}',
   '{"en":"Students are price-sensitive and load up on cheap, filling sides; that is where plate waste comes from. Offer a small and a regular portion of fries, rice or pasta so they take what they will eat.","nl":"Studenten letten op de prijs en scheppen goedkope, vullende bijgerechten op; daar komen de bordresten vandaan. Bied friet, rijst of pasta in een kleine en een gewone portie aan, zodat ze nemen wat ze opeten."}',
   null, null, 'KITRO Food Waste Report 2026', 'docs/kitro-food-waste-report-2026.pdf', '{plate}'::text[], 102, 'practice', 'academic_canteen'),
  ('kp-acad-term', 'KITRO Food Waste Report', null, '2026', 'menu',
   '{"en":"Menu review at the start and end of every term","nl":"Menu-evaluatie aan begin en eind van elk blok"}',
   '{"en":"Look back at what was wasted that term and adjust the menu cycle before the next one starts. Plan explicitly for exam weeks, holidays and sunny days, when demand drops sharply.","nl":"Kijk terug wat er dat blok is weggegooid en pas de menucyclus aan voordat het volgende begint. Plan bewust voor tentamenweken, vakanties en zonnige dagen, als de vraag sterk daalt."}',
   null, null, 'KITRO Food Waste Report 2026', 'docs/kitro-food-waste-report-2026.pdf', '{plate,overproduction}'::text[], 103, 'practice', 'academic_canteen'),
  ('kp-acad-students', 'KITRO Food Waste Report', null, '2026', 'guest',
   '{"en":"Make the waste visible and involve students","nl":"Maak de waste zichtbaar en betrek studenten"}',
   '{"en":"A university canteen is one of the best places to show food waste openly and ask the guests to be part of the solution.","nl":"Een universitaire kantine is een van de beste plekken om voedselverspilling openlijk te laten zien en de gasten te vragen mee te denken over de oplossing."}',
   null, null, 'KITRO Food Waste Report 2026', 'docs/kitro-food-waste-report-2026.pdf', '{plate}'::text[], 104, 'practice', 'academic_canteen'),
  ('kp-acad-saladbar', 'KITRO Food Waste Report', null, '2026', 'reuse',
   '{"en":"Use the salad bar to repurpose","nl":"Gebruik de saladebar om te hergebruiken"}',
   '{"en":"Daily menu rotation makes leftovers hard to reuse. The salad bar is the exception: grains, roasted vegetables and pulses from yesterday fit in well.","nl":"Door het dagelijks wisselende menu zijn restjes lastig te hergebruiken. De saladebar is de uitzondering: granen, geroosterde groenten en peulvruchten van gisteren passen er goed in."}',
   null, null, 'KITRO Food Waste Report 2026', 'docs/kitro-food-waste-report-2026.pdf', '{overproduction}'::text[], 105, 'practice', 'academic_canteen'),

  -- practices: workplace canteens
  ('kp-work-preorder', 'KITRO Food Waste Report', null, '2026', 'production',
   '{"en":"Link production to bookings and check-ins","nl":"Koppel productie aan reserveringen en check-ins"}',
   '{"en":"Hybrid work makes headcounts unreliable. Wherever possible, base quantities on pre-orders, meeting room bookings or employee check-ins instead of habit.","nl":"Hybride werken maakt aantallen onbetrouwbaar. Baseer hoeveelheden waar het kan op voorbestellingen, vergaderzaalreserveringen of check-ins van medewerkers, in plaats van op gewoonte."}',
   null, null, 'KITRO Food Waste Report 2026', 'docs/kitro-food-waste-report-2026.pdf', '{overproduction}'::text[], 111, 'practice', 'workplace_canteen'),
  ('kp-work-volatile', 'KITRO Food Waste Report', null, '2026', 'production',
   '{"en":"Adjust pars after the most volatile days","nl":"Stel de standaardhoeveelheden bij na de grilligste dagen"}',
   '{"en":"Track waste after the most unpredictable days, usually Monday and Friday, and adjust the quantities for the following week. Review attendance patterns regularly and build them into the weekly production baseline.","nl":"Volg de waste na de minst voorspelbare dagen, meestal maandag en vrijdag, en pas de hoeveelheden voor de week erna aan. Bekijk aanwezigheidspatronen regelmatig en verwerk ze in de wekelijkse productieplanning."}',
   null, null, 'KITRO Food Waste Report 2026', 'docs/kitro-food-waste-report-2026.pdf', '{overproduction}'::text[], 112, 'practice', 'workplace_canteen'),
  ('kp-work-endservice', 'KITRO Food Waste Report', null, '2026', 'service',
   '{"en":"Smaller displays in the last stretch of service","nl":"Kleinere uitstalling in het laatste deel van de service"}',
   '{"en":"Reduce display sizes towards closing and switch to cooking to order where you can, so the last guest does not decide how much is thrown away.","nl":"Maak de uitstalling kleiner tegen sluitingstijd en schakel waar het kan over op koken op bestelling, zodat de laatste gast niet bepaalt hoeveel er wordt weggegooid."}',
   null, null, 'KITRO Food Waste Report 2026', 'docs/kitro-food-waste-report-2026.pdf', '{overproduction}'::text[], 113, 'practice', 'workplace_canteen'),

  -- practices: hospitals
  ('kp-hosp-cascade', 'KITRO Food Waste Report', null, '2026', 'menu',
   '{"en":"Plan menus in cascades","nl":"Plan menu''s in cascades"}',
   '{"en":"Potatoes become potato salad, then soup; the same goes for vegetables and meat. Keep the soup of the day and a salad-of-the-day slot open, and decide them on what needs using up.","nl":"Aardappelen worden aardappelsalade en daarna soep; hetzelfde geldt voor groente en vlees. Houd de soep van de dag en een plek voor een salade van de dag open, en kies ze op wat op moet."}',
   null, null, 'KITRO Food Waste Report 2026', 'docs/kitro-food-waste-report-2026.pdf', '{overproduction,spoilage}'::text[], 121, 'practice', 'hospital'),
  ('kp-hosp-sizes', 'KITRO Food Waste Report', null, '2026', 'service',
   '{"en":"At least three portion sizes","nl":"Minstens drie portiegroottes"}',
   '{"en":"Offer three portion sizes so patients and staff are not forced into oversized servings, and check the top wasted items every week to adjust menus or portions.","nl":"Bied drie portiegroottes aan zodat patiënten en personeel geen te grote porties krijgen, en bekijk elke week de meest weggegooide items om menu of porties aan te passen."}',
   null, null, 'KITRO Food Waste Report 2026', 'docs/kitro-food-waste-report-2026.pdf', '{plate}'::text[], 122, 'practice', 'hospital'),

  -- practices: hotels and restaurants with buffets
  ('kp-hotel-gn', 'KITRO Food Waste Report', null, '2026', 'service',
   '{"en":"Smaller containers in the last hour","nl":"Kleinere bakken in het laatste uur"}',
   '{"en":"Switch to smaller gastronorm inserts in the last 30 to 60 minutes of service, stop large-batch refills and cook to order, and refill only when a tray is half empty. Front of house passes live guest counts to the kitchen.","nl":"Schakel in de laatste 30 tot 60 minuten over op kleinere gastronormbakken, stop met grote batches bijvullen en kook op bestelling, en vul pas bij als een bak half leeg is. De bediening geeft live gastenaantallen door aan de keuken."}',
   null, null, 'KITRO Food Waste Report 2026', 'docs/kitro-food-waste-report-2026.pdf', '{overproduction}'::text[], 131, 'practice', 'hotel'),
  ('kp-hotel-outlet', 'KITRO Food Waste Report', null, '2026', 'production',
   '{"en":"Forecast per outlet, not on occupancy","nl":"Voorspel per outlet, niet op bezetting"}',
   '{"en":"Base forecasts on live traffic per outlet instead of total hotel occupancy, set a clearly lower production level for weekends without business guests, and use waste data from repeat groups to tighten quantities.","nl":"Baseer voorspellingen op de werkelijke drukte per outlet in plaats van de totale hotelbezetting, produceer duidelijk minder in weekenden zonder zakelijke gasten, en gebruik de waste-data van terugkerende groepen om hoeveelheden aan te scherpen."}',
   null, null, 'KITRO Food Waste Report 2026', 'docs/kitro-food-waste-report-2026.pdf', '{overproduction}'::text[], 132, 'practice', 'hotel'),
  ('kp-hotel-shared', 'KITRO Food Waste Report', null, '2026', 'production',
   '{"en":"Map shared ingredients across recipes","nl":"Breng gedeelde ingrediënten in kaart"}',
   '{"en":"List which recipes share ingredients so one prep line can serve several dishes, and share unused mise en place between kitchens before it spoils.","nl":"Zet op een rij welke recepten ingrediënten delen, zodat één voorbereiding meerdere gerechten bedient, en deel ongebruikte mise-en-place tussen keukens voordat het bederft."}',
   null, null, 'KITRO Food Waste Report 2026', 'docs/kitro-food-waste-report-2026.pdf', '{preparation,spoilage}'::text[], 133, 'practice', 'hotel'),
  ('kp-hotel-alacarte', 'KITRO Food Waste Report', null, '2026', 'menu',
   '{"en":"Premium buffet items as à la carte specials","nl":"Dure buffetitems als à-la-cartespecial"}',
   '{"en":"Move specialty cheeses, cold cuts and egg dishes from the buffet to à la carte, and signal abundance with plating and presentation rather than volume.","nl":"Haal speciale kazen, vleeswaren en eiergerechten van het buffet naar à la carte, en laat overvloed zien met opmaak en presentatie in plaats van met volume."}',
   null, null, 'KITRO Food Waste Report 2026', 'docs/kitro-food-waste-report-2026.pdf', '{overproduction,plate}'::text[], 134, 'practice', 'hotel'),
  ('kp-hotel-staffcanteen', 'KITRO Food Waste Report', null, '2026', 'reuse',
   '{"en":"The staff canteen is not a waste solution","nl":"Het personeelsrestaurant is geen afvalputje"}',
   '{"en":"Event leftovers sent to the staff canteen often still go uneaten. Redirect surplus earlier, and consolidate to one buffet line towards the end of a large banquet.","nl":"Restanten van events die naar het personeelsrestaurant gaan, worden vaak alsnog niet gegeten. Leid overschotten eerder om, en breng aan het eind van een groot banket alles terug naar één buffetlijn."}',
   null, null, 'KITRO Food Waste Report 2026', 'docs/kitro-food-waste-report-2026.pdf', '{overproduction}'::text[], 135, 'practice', 'hotel'),

  -- practices: every kitchen
  ('kp-all-edible', 'KITRO Food Waste Report', null, '2026', 'production',
   '{"en":"Start with edible waste, trim comes later","nl":"Begin bij eetbare waste, snijafval komt later"}',
   '{"en":"Overproduction, plate returns, spoilage and buffet leftovers respond to operational changes. Inedible trim is structural (around 30 to 35% of the total in hotels is normal). Once waste per guest is falling, trim only what is needed, turn off-cuts into stock and buy pre-trimmed where it makes sense.","nl":"Overproductie, bordresten, bederf en buffetresten reageren op aanpassingen in de werkwijze. Oneetbaar snijafval is structureel (zo''n 30 tot 35% van het totaal is normaal in hotels). Zodra de waste per gast daalt: snijd alleen wat nodig is, maak fond van afsnijdsels en koop voorgesneden waar dat zinvol is."}',
   null, null, 'KITRO Food Waste Report 2026', 'docs/kitro-food-waste-report-2026.pdf', '{preparation,inedible}'::text[], 141, 'practice', null),
  ('kp-all-target', 'KITRO Food Waste Report', null, '2026', 'training',
   '{"en":"Set a target on 30 days of baseline","nl":"Zet een doel op 30 dagen nulmeting"}',
   '{"en":"Pick one main measure, usually edible waste per guest, and measure 30 days as the baseline. A reduction of 20 to 30% over 12 to 18 months is realistic; per site 10 to 15% a year. First improvements usually show within 1 to 3 months.","nl":"Kies één hoofdmaat, meestal eetbare waste per gast, en meet 30 dagen als nulmeting. Een daling van 20 tot 30% in 12 tot 18 maanden is realistisch; per locatie 10 tot 15% per jaar. De eerste verbetering is meestal binnen 1 tot 3 maanden zichtbaar."}',
   null, null, 'KITRO Food Waste Report 2026', 'docs/kitro-food-waste-report-2026.pdf', '{}'::text[], 142, 'practice', null),
  ('kp-all-owners', 'KITRO Food Waste Report', null, '2026', 'training',
   '{"en":"Share the ownership, review weekly","nl":"Verdeel het eigenaarschap, bespreek wekelijks"}',
   '{"en":"Change does not stick as an order from above. Give each lever an owner (portions, prep, buffet), review the numbers together for about 15 minutes a week, and discuss waste per daypart in every F&B meeting.","nl":"Verandering blijft niet hangen als opdracht van bovenaf. Geef elke knop een eigenaar (porties, voorbereiding, buffet), bespreek de cijfers samen zo''n 15 minuten per week, en neem waste per dagdeel mee in elk F&B-overleg."}',
   null, null, 'KITRO Food Waste Report 2026', 'docs/kitro-food-waste-report-2026.pdf', '{overproduction,plate}'::text[], 143, 'practice', null)
) as v(code, who, place, year, cat, title, solution, result, pct, src, url, reasons, ord, kind, seg)
on conflict (code) do nothing;
