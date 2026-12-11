import postgres from 'postgres';
import { env } from './env';

/**
 * Postgres connection (Supabase or any Postgres). All Devlin tables live in the `devlin`
 * schema so they can share a database with other apps without name clashes.
 * The schema is created on first use (see SCHEMA below); there is no separate migration step.
 */

type Sql = ReturnType<typeof postgres>;
type Cache = { sql: Sql | null; ready: Promise<void> | null };

// Reuse the pool across hot reloads in dev.
const globalCache = globalThis as unknown as { __pg?: Cache };
const cache: Cache = globalCache.__pg ?? (globalCache.__pg = { sql: null, ready: null });

/** Accepts SQLAlchemy-style URLs too (postgresql+psycopg://...). */
function normalizeUrl(url: string) {
  return url.replace(/^postgres(ql)?\+[a-z0-9]+:\/\//i, 'postgresql://');
}

function createSql(): Sql {
  const url = new URL(normalizeUrl(env.databaseUrl));
  const local = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
  return postgres({
    host: url.hostname,
    port: Number(url.port || 5432),
    database: decodeURIComponent(url.pathname.slice(1) || 'postgres'),
    username: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    ssl: local || url.searchParams.get('sslmode') === 'disable' ? false : 'require',
    // Works with Supabase's transaction pooler (port 6543), which doesn't support prepared statements.
    prepare: false,
    max: Number(process.env.DATABASE_POOL_MAX) || 5,
    idle_timeout: 60,
    connect_timeout: 15,
    onnotice: () => undefined,
    // snake_case columns <-> camelCase fields (the shape the API already returns).
    // Column names only: keys inside jsonb values are left exactly as stored.
    // undefined values are written as NULL.
    transform: { column: { from: postgres.toCamel, to: postgres.fromCamel }, undefined: null },
  });
}

const real = () => (cache.sql ??= createSql());

/** Lazily-created pool, so importing this module (e.g. during `next build`) needs no DATABASE_URL. */
export const sql: Sql = new Proxy(function () {} as unknown as Sql, {
  get(_t, prop) {
    const v = (real() as any)[prop];
    return typeof v === 'function' ? v.bind(real()) : v;
  },
  apply(_t, _this, args) {
    return (real() as any)(...args);
  },
});

/** Ensures the schema exists. Call before the first query (route() does it for you). */
export async function connectDB() {
  if (!cache.ready) {
    cache.ready = (async () => {
      cache.sql ??= createSql();
      await cache.sql.unsafe(SCHEMA);
    })();
  }
  try {
    await cache.ready;
  } catch (err) {
    cache.ready = null;
    throw err;
  }
  return cache.sql!;
}

/** API rows expose `_id` (what the dashboard expects) instead of `id`. */
export function withId<T extends { id: string }>(row: T): Omit<T, 'id'> & { _id: string } {
  const { id, ...rest } = row;
  return { _id: id, ...rest };
}

export const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

const SCHEMA = /* sql */ `
-- Only create the schema when missing: a restricted DB role (e.g. one that may only use an
-- existing devlin schema) is not allowed to run CREATE SCHEMA, even with IF NOT EXISTS.
do $$ begin
  if not exists (select 1 from pg_namespace where nspname = 'devlin') then
    create schema devlin;
  end if;
end $$;

create table if not exists devlin.main_accounts (
  id                 uuid primary key default gen_random_uuid(),
  fb_user_id         text not null unique,
  name               text,
  email              text,
  picture_url        text,
  access_token_enc   text not null,           -- long-lived user token, AES-256-GCM
  token_expires_at   timestamptz,
  granted_scopes     text[] not null default '{}',
  businesses         jsonb not null default '[]',
  business_id        text,
  is_active          boolean not null default true,
  last_pages_sync_at timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists main_accounts_active_idx on devlin.main_accounts (is_active);

create table if not exists devlin.pages (
  id                 uuid primary key default gen_random_uuid(),
  page_id            text not null unique,
  main_account_id    uuid references devlin.main_accounts(id) on delete cascade,
  name               text,
  category           text,
  picture_url        text,
  link               text,
  fan_count          bigint,
  relationship       text not null default 'personal' check (relationship in ('personal','owned','client')),
  tasks              text[] not null default '{}',
  instagram          jsonb,
  access_token_enc   text,                    -- page token, AES-256-GCM
  has_token          boolean not null default false,
  active             boolean not null default true,
  leadgen_subscribed boolean not null default false,
  leads_synced_at    timestamptz,
  last_synced_at     timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists pages_account_idx on devlin.pages (main_account_id);
-- Comment bot: pages subscribed before it existed only have "leadgen"; the background job re-subscribes them.
alter table devlin.pages add column if not exists feed_subscribed boolean not null default false;
-- Removed from Devlin by staff: kept for lead history, but skipped by syncs, webhooks, leads and the comment bot.
alter table devlin.pages add column if not exists excluded boolean not null default false;
-- Meta app the Page's webhooks are subscribed to; a different app id (after moving apps) means re-subscribe.
alter table devlin.pages add column if not exists subscribed_app_id text;

create table if not exists devlin.page_access_requests (
  id                 uuid primary key default gen_random_uuid(),
  page_id            text not null,
  page_name          text,
  main_account_id    uuid references devlin.main_accounts(id) on delete set null,
  business_id        text not null,
  permitted_tasks    text[] not null default '{}',
  status             text not null default 'pending' check (status in ('pending','approved','failed')),
  meta_access_status text,
  error              text,
  note               text,
  resolved_at        timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists par_page_idx on devlin.page_access_requests (page_id);
create index if not exists par_status_idx on devlin.page_access_requests (status);

create table if not exists devlin.leads (
  id              uuid primary key default gen_random_uuid(),
  leadgen_id      text not null unique,
  page_id         text,
  page_name       text,
  form_id         text,
  form_name       text,
  ad_id           text,
  ad_name         text,
  adset_id        text,
  adset_name      text,
  campaign_id     text,
  campaign_name   text,
  platform        text,
  is_organic      boolean,
  full_name       text,
  email           text,
  phone           text,
  field_data      jsonb not null default '[]',
  fields          jsonb not null default '{}',
  consents        jsonb not null default '[]',
  created_time    timestamptz,
  -- Lead management workflow (set by staff; Meta sync never overwrites these)
  status          text not null default 'NEW' check (status in ('NEW','WORKING','UNQUALIFIED','QUALIFIED','CLOSE','INVALID')),
  status_history  jsonb not null default '[]',
  follow_up       jsonb,
  source          text not null default 'sync' check (source in ('webhook','sync')),
  fetch_status    text not null default 'fetched' check (fetch_status in ('pending','fetched','failed')),
  fetch_error     text,
  fetch_attempts  integer not null default 0,
  raw             jsonb,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists leads_page_idx on devlin.leads (page_id);
create index if not exists leads_form_idx on devlin.leads (form_id);
create index if not exists leads_created_idx on devlin.leads (created_time desc);
create index if not exists leads_status_idx on devlin.leads (status);
create index if not exists leads_fetch_idx on devlin.leads (fetch_status);

-- Chatbot state: one JSON document, updated under a row lock (see chatbot/store.ts).
create table if not exists devlin.chatbot_state (
  id         text primary key,
  db         jsonb not null,
  updated_at timestamptz not null default now()
);

-- Leases for background jobs (services/autoSync.ts), so only one server runs a job at a time.
create table if not exists devlin.job_locks (
  id           text primary key,
  locked_until timestamptz not null default now()
);

-- Facebook comment bot (services/comments): every comment seen on a connected Page, once.
create table if not exists devlin.fb_comments (
  comment_id    text primary key,
  page_id       text not null,
  post_id       text not null,
  parent_id     text,
  from_id       text,
  from_name     text,
  message       text,
  created_time  timestamptz,
  intent        text,           -- appreciation | faq | question | complaint | spam | other
  faq_id        int,
  confidence    real,
  -- received | shadow | replied | suggested | escalated | skipped | failed | done
  -- | deleted (removed by the writer) | reply_deleted (a wrong reply removed by staff)
  status        text not null default 'received',
  reply_text    text,
  reply_id      text,
  template_id   int,            -- which thank-you template was used
  error         text,
  attempts      int not null default 0,
  received_at   timestamptz not null default now(),
  replied_at    timestamptz
);
create index if not exists fb_comments_status_idx on devlin.fb_comments (status, received_at desc);
create index if not exists fb_comments_post_idx on devlin.fb_comments (post_id);

-- Approved answers the bot may post (also editable from the dashboard).
create table if not exists devlin.faqs (
  id          serial primary key,
  question    text not null,
  keywords    text[] not null default '{}',
  answer      text not null,
  auto_reply  boolean not null default true,
  active      boolean not null default true,
  updated_at  timestamptz not null default now()
);

-- Per-Page switches. A Page without a row runs in shadow mode (decide and log, post nothing).
create table if not exists devlin.comment_bot_settings (
  page_id        text primary key,
  mode           text not null default 'shadow' check (mode in ('off','shadow','suggest','auto')),
  max_per_hour   int not null default 60,
  holding_reply  boolean not null default false,
  hide_spam      boolean not null default false,
  updated_at     timestamptz not null default now()
);

-- Start the FAQ list (chat widget answers + devlinwholesale.co.uk FAQs) when the table is empty.
-- Keywords: a phrase, or words that must all appear joined by "+" (see services/comments/rules.ts).
insert into devlin.faqs (question, keywords, answer, auto_reply)
select * from (values
  ('How long does a measuring visit take?', array['how long + visit', 'how long + measuring', 'how long + measure', 'how long + appointment'],
   'A measuring visit takes 30 to 60 minutes, depending on the number of rooms. Book at devlin.aairavx.com', true),
  ('Do I need to move furniture?', array['move + furniture', 'furniture + visit', 'furniture + measure', 'prepare + visit', 'clear the room'],
   'No need to move furniture. Please just make sure we can reach each room.', true),
  ('Do you cover my area?', array['do you cover', 'your area', 'postcode', 'come to', 'travel to'],
   'We measure locally. Share your postcode when booking at devlin.aairavx.com and we will confirm.', true),
  ('How much does measuring cost?', array['measuring + cost', 'measure + cost', 'measuring + charge', 'measure + charge', 'measuring + fee', 'measuring + free', 'measure + free'],
   'Our team will confirm any measuring charge for your area when they call or book you in.', true),
  ('What is a twist carpet?', array['twist', 'twist carpet', 'twist pile', 'what + twist', 'twist + stairs', 'twist + good'],
   'A twist carpet is made from two or more fibres twisted together. It is very hard wearing, so it is ideal for busy areas like stairs and hallways.', true),
  ('What is a saxony carpet?', array['saxony', 'what + saxony', 'saxony + carpet', 'saxony + good'],
   'Saxony carpets have a deep pile of straight-cut yarn, so they feel soft and luxurious underfoot. They are a popular choice for lounges and bedrooms.', true),
  ('Wool or synthetic carpet?', array['wool + synthetic', 'wool or', 'wool carpet', 'synthetic', 'polypropylene', 'stain resistant', 'bleach cleanable', 'polypropylene + kids', 'polypropylene + pets', 'polypropylene + dog'],
   'Synthetic carpets are stain resistant and often bleach cleanable, so they are the practical choice where spills are likely. Wool is generally softer and keeps its pile well.', true),
  ('Do I need a good underlay?', array['underlay', 'need + underlay', 'which + underlay', 'what + underlay', 'best + underlay'],
   'A good underlay makes your carpet last longer and feel more luxurious, and it absorbs noise and adds insulation. Pop in or send us a message and we will recommend the right one for you.', true),
  ('How do you keep your prices so competitive?', array['so cheap', 'so competitive', 'prices so low', 'how + cheaper', 'keep your prices'],
   'We buy in bulk, which lets us pass the best prices on to our customers.', true),
  ('Do you provide carpet installation?', array['do you fit', 'do you install', 'installation', 'fitting service', 'fit + carpets', 'install + carpets', 'fitting + carpets'],
   'We do not fit carpets ourselves. For over 35 years we have referred experienced independent fitters, and many of our customers book one of them to fit locally.', true),
  ('How can I keep down the cost of my carpet?', array['keep + cost + down', 'keep down the cost', 'keep costs down', 'reduce the cost', 'save money', 'wastage', '4m roll', '5m roll'],
   'Match the carpet to the room: a bedroom does not need a carpet as heavy-duty as a hallway. Doing several rooms in the same carpet? Get in touch and we can draw up a plan to cut wastage. Sometimes a 4m roll with well-placed joins costs less than a 5m roll.', true),
  ('How should I care for my new carpet?', array['care + carpet', 'clean + carpet', 'look after + carpet', 'vacuum', 'hoover'],
   'Vacuum at least three times a week to lift dirt and dust. For cut pile carpets an upright vacuum with a beater bar and brush works best, and a good underlay helps the carpet last longer.', true),
  ('How should I care for my vinyl?', array['care + vinyl', 'clean + vinyl', 'look after + vinyl', 'mop + vinyl', 'vinyl + stain'],
   'Vinyl is very durable. Mop up stains promptly to avoid permanent marks, and a regular damp mop will keep it looking good for years.', true),
  ('How should I care for my laminate?', array['care + laminate', 'clean + laminate', 'look after + laminate', 'mop + laminate', 'laminate + wet'],
   'Laminate resists moisture and scratches, so it suits most rooms. Follow the manufacturer care instructions, do not let it get too wet, and it should last for years.', true),
  ('What is shading and pile reversal?', array['shading', 'pile reversal', 'watermark', 'watermarking', 'flattened', 'pile crush'],
   'Shading happens when foot traffic flattens the pile in walkways, leaving lighter-looking areas. Pile reversal (watermarking) can affect any cut pile carpet. Both are natural features of piled carpets rather than manufacturing faults.', false),
  ('Are independent fitters part of your company?', array['independent fitters', 'independent fitter', 'part of your company', 'part of + company', 'your fitters', 'own fitters', 'do you employ', 'employ + fitters', 'fitters + work for'],
   'Independent fitters run their own separate businesses, so fitting is arranged directly between you and the fitter. We are happy to help you get in touch.', true)
) v(question, keywords, answer, auto_reply)
where not exists (select 1 from devlin.faqs);

-- Only the backend (service connection) reads these; block Supabase's public API roles.
alter table devlin.main_accounts enable row level security;
alter table devlin.pages enable row level security;
alter table devlin.page_access_requests enable row level security;
alter table devlin.leads enable row level security;
alter table devlin.chatbot_state enable row level security;
alter table devlin.job_locks enable row level security;
alter table devlin.fb_comments enable row level security;
alter table devlin.faqs enable row level security;
alter table devlin.comment_bot_settings enable row level security;
`;
