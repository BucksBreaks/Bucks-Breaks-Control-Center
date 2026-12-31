-- Bucks Breaks Control Center schema (v1). Applied idempotently at startup.
create table if not exists board (
  id int primary key default 1 check (id = 1),
  levels text[] not null default '{L3,L2,L1}',
  tiktok_mode text not null default 'off' check (tiktok_mode in ('off','live','rehearsal')),
  watch_since timestamptz,
  poll_cursor bigint,
  poll_last_ok_at timestamptz,
  poll_last_error text,
  poll_last_error_at timestamptz,
  poll_failures int not null default 0,
  display_token text not null,
  version bigint not null default 0
);

create table if not exists rounds (
  id serial primary key,
  level text not null,
  seq int not null,
  status text not null check (status in ('next','current','done')),
  format text not null,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  cleared boolean not null default false
);
create unique index if not exists rounds_one_current on rounds(level) where status = 'current';
create unique index if not exists rounds_one_next on rounds(level) where status = 'next';

create table if not exists claims (
  id serial primary key,
  round_id int not null references rounds(id),
  division int not null check (division between 0 and 7),
  kind text not null check (kind in ('tiktok','manual','reserved','transfer')),
  buyer text,
  buyer_ref text,
  payment text check (payment in ('credit','offplatform','other')),
  amount numeric(10,2),
  order_id text,
  line_id text,
  source_round_id int references rounds(id),
  source_card_id int,
  status text not null default 'active' check (status in ('active','removed','consumed','bumped')),
  flag text,
  stock_done boolean not null default false,
  note text,
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_reason text
);
-- The core safety rule: a spot can never have two active owners.
create unique index if not exists claims_one_active_per_spot on claims(round_id, division) where status = 'active';
-- A TikTok order line can only ever be placed once.
create unique index if not exists claims_one_per_order_line on claims(order_id, line_id) where order_id is not null;

create table if not exists cards (
  id serial primary key,
  round_id int not null references rounds(id),
  card_no int not null,
  division int check (division between 0 and 7),
  awards int not null default 1,
  credit numeric(10,2),
  winner text,
  created_at timestamptz not null default now(),
  unique (round_id, card_no)
);

create table if not exists card_destinations (
  card_id int not null references cards(id) on delete cascade,
  claim_id int not null references claims(id),
  primary key (card_id, claim_id),
  unique (claim_id)
);

create table if not exists order_lines (
  order_id text not null,
  line_id text not null,
  sku_id text,
  product_id text,
  buyer text,
  buyer_ref text,
  order_status text,
  line_status text,
  paid_time bigint,
  create_time bigint,
  update_time bigint,
  result text not null,
  detail text,
  claim_id int references claims(id),
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  primary key (order_id, line_id)
);

create table if not exists alerts (
  id serial primary key,
  kind text not null,
  message text not null,
  round_id int,
  claim_id int,
  order_id text,
  line_id text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

create table if not exists credit_entries (
  id serial primary key,
  buyer text not null,
  buyer_key text not null,
  amount numeric(10,2) not null,
  reason text not null,
  note text,
  card_id int,
  claim_id int,
  created_at timestamptz not null default now()
);
create index if not exists credit_entries_key on credit_entries(buyer_key);

create table if not exists tiktok_tokens (
  id int primary key default 1 check (id = 1),
  access_token_enc text,
  access_expires_at bigint,
  refresh_token_enc text,
  refresh_expires_at bigint,
  updated_at timestamptz not null default now(),
  last_error text
);

create table if not exists audit_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor text not null,
  action text not null,
  detail jsonb
);

-- v2: automatic stock pull (only ever sets stock to 0)
alter table board add column if not exists auto_pull boolean not null default false;
alter table claims add column if not exists stock_error text;
alter table claims add column if not exists stock_attempts int not null default 0;
alter table claims add column if not exists stock_next_try timestamptz;

-- v3: box breaks (teams bought outright / won with Main credit), giveaway entries, stream overlay
alter table board add column if not exists team_listing jsonb;
alter table board add column if not exists overlay_on boolean not null default false;
alter table board add column if not exists overlay_url text;
alter table board add column if not exists overlay_last_ok_at timestamptz;
alter table board add column if not exists overlay_error text;
alter table board add column if not exists giveaway_since timestamptz not null default now();

create table if not exists team_sales (
  id serial primary key,
  team text not null,
  buyer text not null,
  kind text not null check (kind in ('tiktok','manual','suppy')),
  payment text check (payment in ('credit','offplatform','other')),
  price numeric(10,2),
  credit_used numeric(10,2) not null default 0,
  due numeric(10,2) not null default 0,
  order_id text,
  line_id text,
  sku_id text,
  product_id text,
  hits text,
  flag text,
  status text not null default 'active' check (status in ('active','removed','archived')),
  stock_done boolean not null default false,
  stock_error text,
  stock_attempts int not null default 0,
  stock_next_try timestamptz,
  created_at timestamptz not null default now(),
  removed_at timestamptz
);
create unique index if not exists team_sales_one_per_order_line on team_sales(order_id, line_id) where order_id is not null;

create table if not exists giveaway_adjustments (
  id serial primary key,
  buyer text not null,
  buyer_key text not null,
  entries int not null,
  note text,
  created_at timestamptz not null default now()
);

create table if not exists giveaway_draws (
  id serial primary key,
  winner text not null,
  winner_key text not null,
  winner_entries int not null,
  total_entries int not null,
  snapshot jsonb not null,
  created_at timestamptz not null default now()
);

-- v4: divisional helmet breaks share the same table, on their own board
alter table team_sales add column if not exists board text not null default 'teams';
drop index if exists team_sales_one_owner;
create unique index if not exists team_sales_one_owner_per_board on team_sales(board, team) where status = 'active';
alter table board add column if not exists division_listing jsonb;
alter table board add column if not exists div_overlay_on boolean not null default false;
alter table board add column if not exists div_overlay_url text;
alter table board add column if not exists div_overlay_last_ok_at timestamptz;
alter table board add column if not exists div_overlay_error text;

-- v5: run log (a case run of 50/100 boxes across several breaks): divisional hits + singles (domes etc.)
create table if not exists runs (
  id serial primary key,
  name text not null,
  boxes int not null,
  boxes_opened int not null default 0,
  started_at timestamptz not null default now(),
  ended_at timestamptz
);
-- (v5 had a one-open-run index, runs_one_active; v13 dropped it: two runs can be open. Never re-create it here,
-- or startup fails once two runs are open.)
create table if not exists run_singles (
  id serial primary key,
  run_id int not null references runs(id),
  buyer text,
  hit text not null,
  removed boolean not null default false,
  created_at timestamptz not null default now()
);
alter table run_singles add column if not exists team text;
alter table run_singles add column if not exists source text not null default 'single';
alter table run_singles add column if not exists import_batch text;

-- v6: viewer Suppy overlay for the stream: which level it shows (null = follow the action)
alter table board add column if not exists suppy_pin text;

-- v7: "who has what" roster overlay for the stream: off (null), 'teams' or 'divisions'
alter table board add column if not exists roster_show text;

-- v8: suppy spot prices (read from the five suppy listings, or typed in) so off-platform and credit
-- spots get the listing price automatically; used by the off-platform sales log.
alter table board add column if not exists suppy_prices jsonb not null default '{}'::jsonb;

-- v9: Restock in TikTok button (stock 1 for open spots, 0 for taken): when each round / break board was last restocked
alter table rounds add column if not exists restock jsonb;
alter table board add column if not exists box_restock jsonb not null default '{}'::jsonb;

-- v10: a Main winner can take one of the open teams instead of keeping the credit (Bailey, 11 Dec 2026).
-- Team code picked on the Main card; null = keeps the credit. Given out (using that credit) when Main is finished.
alter table cards add column if not exists team text;

-- v9: the break before the current one stays on its tab (hits + hits card) while the next one sells
alter table team_sales add column if not exists archived_at timestamptz;
-- v10: "Done with last break" takes it off the tab (the rows stay archived, in history and the run log)
alter table team_sales add column if not exists last_break_done boolean not null default false;

-- v11: other off-platform sales (domes, supplies, anything not a spot or team), typed in on the Sales log (Bailey, 17 Dec 2026).
-- amount = qty x price each. removed_at set = taken off the log (the row stays for the audit trail).
create table if not exists other_sales (
  id serial primary key,
  item text not null,
  buyer text not null default '',
  qty int not null default 1 check (qty > 0),
  price numeric(10,2) not null check (price >= 0),
  amount numeric(10,2) not null,
  note text not null default '',
  created_at timestamptz not null default now(),
  removed_at timestamptz
);

-- v12: run log posted to Discord (Bailey, 17 Dec 2026). One message per run per night (6 AM to 6 AM Central),
-- edited in place while the stream runs. The webhook address can also come from DISCORD_RUNLOG_WEBHOOK_URL.
alter table board add column if not exists discord_on boolean not null default false;
alter table board add column if not exists discord_url text;
alter table board add column if not exists discord_error text;
alter table board add column if not exists discord_last_ok_at timestamptz;
alter table board add column if not exists discord_force boolean not null default false;
create table if not exists discord_posts (
  run_id int not null references runs(id),
  night text not null,
  message_id text not null,
  content_hash text not null,
  posted_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (run_id, night)
);

-- v5: SKU IDs of suppy listings read from TikTok (productId -> SKU IDs by division), used if TikTok can't be reached at startup
alter table board add column if not exists catalog_skus jsonb not null default '{}'::jsonb;

-- v13: two case runs open at once (Bailey, 19 Dec 2026: Shield Stars 100 box run and Splash 50 box run).
-- Each team / divisional spot belongs to one run (team_sales.run_id), instead of "whatever run was open when it sold".
-- board.teams_run_id / divisions_run_id = the run the break now on that tab is from; new spots get it automatically.
drop index if exists runs_one_active;
alter table board add column if not exists teams_run_id int references runs(id);
alter table board add column if not exists divisions_run_id int references runs(id);
do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'team_sales' and column_name = 'run_id') then
    alter table team_sales add column run_id int references runs(id);
    -- Once, on upgrade: spots go to the run that was open when they sold (only one could be open before v13).
    update team_sales s set run_id = r.id from runs r
      where s.created_at >= r.started_at and (r.ended_at is null or s.created_at < r.ended_at);
    update board set teams_run_id = (select id from runs where ended_at is null order by id desc limit 1),
                     divisions_run_id = (select id from runs where ended_at is null order by id desc limit 1);
  end if;
end $$;
create index if not exists team_sales_run on team_sales(run_id);
create or replace function team_sales_default_run() returns trigger language plpgsql as $$
begin
  if new.run_id is null then
    select case when new.board = 'divisions' then divisions_run_id else teams_run_id end into new.run_id from board where id = 1;
  end if;
  return new;
end $$;
drop trigger if exists team_sales_default_run on team_sales;
create trigger team_sales_default_run before insert on team_sales for each row execute function team_sales_default_run();

-- v14: Discord counts per run (Bailey, 19 Dec 2026): 'full' = every color; 'purple_sf' = Purple and SF only, other hits white (Splash).
do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'runs' and column_name = 'discord_style') then
    alter table runs add column discord_style text not null default 'full' check (discord_style in ('full','purple_sf'));
    update runs set discord_style = 'purple_sf' where ended_at is null and name ilike '%splash%';
  end if;
end $$;

-- v15: boxes opened counts by itself, one box per hit logged (Bailey, 30 Dec 2026).
-- boxes_adjust = the correction made by hand (+1 / -1) on top of the hits; boxes opened = hits + boxes_adjust.
-- boxes_opened is no longer used; it holds the count as it was before this change.
do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'runs' and column_name = 'boxes_adjust') then
    alter table runs add column boxes_adjust int not null default 0;
    -- Once, on upgrade: every run keeps the count it shows now, and only hits logged from here on add to it.
    update runs r set boxes_adjust = r.boxes_opened - (
      select count(*) from (
        select run_id, hits from team_sales where status in ('active','archived')
        union all
        select run_id, hit from run_singles where not removed
      ) s cross join lateral unnest(string_to_array(s.hits, ',')) h
      where trim(h) <> '' and coalesce((regexp_match(h, '~R([0-9]{1,9})', 'i'))[1]::int, s.run_id) = r.id);
  end if;
end $$;

-- Suppy prices follow TikTok by themselves while Live: anything the last read could not work out, shown on Settings.
alter table board add column if not exists suppy_price_notes jsonb not null default '[]'::jsonb;
