// Sample UK customer data for demos: Facebook/Instagram leads, website chats, call-back
// requests and booked measuring visits.
//
//   node scripts/demo-data.mjs add      add the sample data (removes any earlier copy first)
//   node scripts/demo-data.mjs remove   remove it again
//   add --dry-run to see what would happen without saving anything
//
// Uses DATABASE_URL from the environment or .env.local. Everything it writes is tagged
// ("demo_" lead ids, "*_demo_" chat ids, "BK-D" booking ids), so `remove` deletes exactly
// the sample rows and never touches real leads, chats or bookings.
//
// Phone numbers are from Ofcom's ranges reserved for drama (07700 900xxx, 0113 496 0xxx,
// 020 7946 0xxx), and e-mails use example.com, so no real person can be contacted.
import fs from 'node:fs';
import crypto from 'node:crypto';
import postgres from 'postgres';

const cmd = process.argv[2];
const DRY_RUN = process.argv.includes('--dry-run'); // run everything, then roll back
if (!['add', 'remove'].includes(cmd)) {
  console.log('Usage: node scripts/demo-data.mjs add|remove');
  process.exit(1);
}

function databaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const line = fs.readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split(/\r?\n/).find((l) => l.startsWith('DATABASE_URL='));
  if (!line) throw new Error('DATABASE_URL not set');
  return line.slice('DATABASE_URL='.length);
}
const url = new URL(databaseUrl().replace(/^postgres(ql)?\+[a-z0-9]+:\/\//i, 'postgresql://'));
const local = ['localhost', '127.0.0.1'].includes(url.hostname);
const sql = postgres({
  host: url.hostname, port: Number(url.port || 5432), database: url.pathname.slice(1) || 'postgres',
  username: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
  ssl: local ? false : 'require', prepare: false, max: 1, onnotice: () => {},
});

// ---------- helpers ----------
const DAY = 86400000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const days = (n) => n * DAY;
const hours = (n) => n * 3600000;
const mins = (n) => n * 60000;
const id = (prefix) => `${prefix}_demo_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;
const email = (name) => `${name.toLowerCase().replace(/[^a-z]+/g, '.')}@example.com`;
const isDemoChatId = (v) => typeof v === 'string' && v.includes('_demo_');
const isDemoBooking = (b) => typeof b.id === 'string' && b.id.startsWith('BK-D');

// ---------- leads (Facebook / Instagram lead forms) ----------
const FORMS = {
  measure: { id: 'demo_form_measure', name: 'Free home measure - carpet & flooring' },
  winter: { id: 'demo_form_winter', name: 'Winter flooring offer 2026' },
};
const CAMPAIGNS = {
  measure: { campaign: 'Free Measure - East Midlands', adset: 'Homeowners 30-65, 25 mi', ad: 'Carpet video - "We come to you"' },
  winter: { campaign: 'Winter Offer - 20% off LVT', adset: 'Recent movers, 30 mi', ad: 'LVT kitchen carousel' },
};

// [name, mobile, city, postcode, room, timing, form, platform, status, receivedAgo, followUp?]
const LEADS = [
  ['Oliver Bennett', '+447700900101', 'Leicester', 'LE2 3FG', 'Living room', 'As soon as possible', 'measure', 'fb', 'NEW', mins(12)],
  ['Amelia Hughes', '+447700900102', 'Nottingham', 'NG5 2AB', 'Stairs and landing', 'Within a month', 'measure', 'ig', 'NEW', mins(47)],
  ['Harry Thompson', '+447700900103', 'Derby', 'DE22 1HL', 'Kitchen', 'Within a month', 'winter', 'fb', 'NEW', hours(3)],
  ['Isla Robertson', '+447700900104', 'Loughborough', 'LE11 4QT', 'Whole house', '1-3 months', 'winter', 'ig', 'NEW', hours(6)],
  ['George Walker', '+447700900105', 'Coventry', 'CV3 6PN', 'Bedrooms', 'Just looking', 'measure', 'fb', 'NEW', hours(20)],
  ['Ava Mitchell', '+447700900106', 'Leicester', 'LE4 9JD', 'Hallway', 'As soon as possible', 'measure', 'fb', 'WORKING', days(1) + hours(2), { in: days(1), type: 'CALL', notes: 'Wants a quote for hall and stairs together' }],
  ['Jack Robinson', '+447700900107', 'Market Harborough', 'LE16 7NR', 'Kitchen and utility', 'Within a month', 'winter', 'ig', 'WORKING', days(1) + hours(9), { in: hours(5), type: 'WHATSAPP', notes: 'Send LVT samples photos' }],
  ['Mia Harrison', '+447700900108', 'Hinckley', 'LE10 0AZ', 'Living room', '1-3 months', 'measure', 'fb', 'WORKING', days(2), { in: days(2), type: 'CALL', notes: 'Call after 5pm' }],
  ['Noah Edwards', '+447700900109', 'Northampton', 'NN3 8LP', 'Bedrooms', 'Within a month', 'winter', 'fb', 'QUALIFIED', days(2) + hours(4), { in: days(3), type: 'VISIT', notes: 'Measure booked, 3 bedrooms + landing' }],
  ['Grace Wood', '+447700900110', 'Leicester', 'LE3 0QS', 'Whole house', 'As soon as possible', 'measure', 'ig', 'QUALIFIED', days(3), { in: days(1), type: 'VISIT', notes: 'New build, carpets throughout' }],
  ['Charlie Turner', '+447700900111', 'Nuneaton', 'CV11 5TJ', 'Conservatory', '1-3 months', 'winter', 'fb', 'WORKING', days(3) + hours(6), { in: hours(26), type: 'EMAIL', notes: 'Emailed price guide, chase on reply' }],
  ['Sophia Hall', '+447700900112', 'Melton Mowbray', 'LE13 1DG', 'Living room', 'Just looking', 'measure', 'fb', 'UNQUALIFIED', days(4)],
  ['Thomas Wright', '+447700900113', 'Lutterworth', 'LE17 4AH', 'Office', 'Within a month', 'winter', 'ig', 'QUALIFIED', days(4) + hours(3), { in: days(4), type: 'VISIT', notes: 'Small office, 40 m2 carpet tiles' }],
  ['Emily Green', '+447700900114', 'Oakham', 'LE15 6BT', 'Kitchen', 'As soon as possible', 'winter', 'fb', 'CLOSE', days(5)],
  ['William Scott', '+447700900115', 'Leicester', 'LE5 1PX', 'Stairs and landing', 'Within a month', 'measure', 'fb', 'CLOSE', days(6)],
  ['Lily Cooper', '+447700900116', 'Nottingham', 'NG7 1FE', 'Bedrooms', '1-3 months', 'measure', 'ig', 'WORKING', days(6) + hours(5), { in: -hours(20), type: 'CALL', notes: 'No answer twice, try again' }],
  ['Henry Morris', '+447700900117', 'Rugby', 'CV21 2QR', 'Whole house', 'Within a month', 'winter', 'fb', 'QUALIFIED', days(7)],
  ['Freya Clarke', '+447700900118', 'Leicester', 'LE2 8TL', 'Living room', 'As soon as possible', 'measure', 'fb', 'CLOSE', days(8)],
  ['Alfie Ward', '+447700900119', 'Wigston', 'LE18 2HE', 'Hallway', 'Just looking', 'measure', 'ig', 'INVALID', days(9)],
  ['Ella Price', '+447700900120', 'Kettering', 'NN15 6NU', 'Kitchen', '1-3 months', 'winter', 'fb', 'UNQUALIFIED', days(10)],
  ['Jacob Bell', '+447700900121', 'Derby', 'DE1 3AH', 'Bedrooms', 'Within a month', 'winter', 'fb', 'CLOSE', days(12)],
  ['Poppy Murphy', '+447700900122', 'Leicester', 'LE4 5GH', 'Whole house', 'As soon as possible', 'measure', 'ig', 'QUALIFIED', days(13), { in: days(5), type: 'VISIT', notes: 'Fitting date to confirm' }],
  ['Oscar Kelly', '+447700900123', 'Grantham', 'NG31 6LJ', 'Living room', '1-3 months', 'measure', 'fb', 'UNQUALIFIED', days(15)],
  ['Evie Richardson', '+447700900124', 'Leicester', 'LE7 7JX', 'Stairs and landing', 'Within a month', 'winter', 'fb', 'CLOSE', days(18)],
];

const STATUS_PATH = {
  NEW: [], WORKING: ['WORKING'], QUALIFIED: ['WORKING', 'QUALIFIED'], UNQUALIFIED: ['WORKING', 'UNQUALIFIED'],
  CLOSE: ['WORKING', 'QUALIFIED', 'CLOSE'], INVALID: ['INVALID'],
};

function leadRows(page) {
  return LEADS.map(([name, phone, city, postcode, room, timing, form, platform, status, receivedAgo, follow], i) => {
    const leadgenId = `demo_${String(i + 1).padStart(3, '0')}`;
    const created = Date.now() - receivedAgo;
    const field_data = [
      { name: 'full_name', values: [name] },
      { name: 'email', values: [email(name)] },
      { name: 'phone_number', values: [phone] },
      { name: 'city', values: [city] },
      { name: 'post_code', values: [postcode] },
      { name: 'which_room_needs_new_flooring?', values: [room] },
      { name: 'when_would_you_like_the_work_done?', values: [timing] },
    ];
    const fields = Object.fromEntries(field_data.map((f) => [f.name, f.values.join(', ')]));
    const path = STATUS_PATH[status];
    const history = path.map((s, k) => ({ status: s, at: new Date(created + ((k + 1) * Math.min(receivedAgo, days(3))) / (path.length + 1)).toISOString() }));
    const c = CAMPAIGNS[form];
    return {
      leadgen_id: leadgenId,
      page_id: page.page_id,
      page_name: page.name,
      form_id: FORMS[form].id,
      form_name: FORMS[form].name,
      ad_id: `demo_ad_${form}`, ad_name: c.ad,
      adset_id: `demo_adset_${form}`, adset_name: c.adset,
      campaign_id: `demo_campaign_${form}`, campaign_name: c.campaign,
      platform, is_organic: false,
      full_name: name, email: email(name), phone,
      field_data: sql.json(field_data), fields: sql.json(fields),
      consents: sql.json([{ checkbox_key: 'contact_consent', is_checked: '1' }]),
      created_time: new Date(created),
      status,
      status_history: sql.json(history),
      follow_up: follow ? sql.json({ at: new Date(Date.now() + follow.in).toISOString(), type: follow.type, notes: follow.notes }) : null,
      source: i % 3 === 0 ? 'sync' : 'webhook',
      fetch_status: 'fetched',
      fetch_attempts: 1,
      raw: sql.json({ id: leadgenId, demo: true }),
    };
  });
}

// ---------- website chat (chatbot state) ----------
const ADDRESSES = [
  '27 Victoria Road, Leicester LE2 1TU',
  '8 Church Street, Oadby, Leicester LE2 5DB',
  'Flat 4, 61 London Road, Nottingham NG2 3AE',
  '112 Station Road, Hinckley LE10 1AW',
  '5 The Paddocks, Market Harborough LE16 9HR',
  '39 Ashby Road, Loughborough LE11 3AA',
];

function addChats(db) {
  const added = { customers: 0, bookings: 0, requests: 0 };
  const chat = (customer, conv, lines, startedAgo) => {
    const session = id('sess');
    const cus = { id: id('cus'), session_id: session, name: '', phone: '', address: '', consent: true, created_at: ago(startedAgo), ...customer };
    const c = {
      id: id('conv'), session_id: session, customer_id: cus.id, state: 'DONE', temp: {}, bot_paused: false, needs_staff: false,
      last_options: [], last_activity: ago(startedAgo - mins(lines.length)), created_at: ago(startedAgo), ...conv,
    };
    db.customers.push(cus);
    db.conversations.push(c);
    lines.forEach(([sender, text], i) =>
      db.messages.push({
        id: id('msg'), client_msg_id: id('msg'), conversation_id: c.id, direction: sender === 'customer' ? 'in' : 'out',
        sender, text, options: [], created_at: ago(startedAgo - mins(i)),
      }),
    );
    added.customers++;
    return { cus, c };
  };

  // Free slots from tomorrow on (not blocked, day not closed, not already booked).
  const booked = new Set(db.bookings.filter((b) => b.status === 'confirmed').map((b) => b.slot_id));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date());
  const free = db.slots
    .filter((s) => s.date > today && !s.blocked && !(db.blockedDates || []).includes(s.date) && !booked.has(s.id))
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  const pick = (n) => free.filter((_, i) => i % 3 === 1).slice(0, n);

  const BOOKERS = [
    ['Daniel Roberts', '+44 7700 900201', 'chat', hours(30)],
    ['Chloe Evans', '+44 7700 900202', 'chat', hours(22)],
    ['Samuel Lewis', '+44 7700 900203', 'staff', hours(19)],
    ['Hannah Walsh', '+44 7700 900204', 'chat', hours(9)],
    ['Matthew Shaw', '+44 113 496 0205', 'staff', hours(5)],
    ['Ruby Fletcher', '+44 7700 900206', 'chat', hours(2)],
  ];
  pick(BOOKERS.length).forEach((slot, i) => {
    const [name, phone, source, when] = BOOKERS[i];
    const address = ADDRESSES[i];
    const ref = `BK-D${String(i + 1).padStart(2, '0')}`;
    const lines = source === 'chat'
      ? [
          ['bot', 'Hi! How can we help today?'],
          ['customer', 'Request to Measure'],
          ['customer', 'Book directly'],
          ['customer', `${slot.date} ${slot.time}`],
          ['customer', `${name}, ${phone}, ${address}`],
          ['bot', `Booked! Your measurement reference is ${ref}. We will send a reminder 24 hours before the visit.`],
        ]
      : [['customer', 'Hi, I phoned earlier about a measure. Just checking you have my details.'], ['staff', `Yes, all booked in. Your reference is ${ref}.`]];
    const { cus } = chat({ name, phone, address }, {}, lines, when);
    db.bookings.push({ id: ref, customer_id: cus.id, slot_id: slot.id, service: 'measure', address, status: 'confirmed', source, created_at: ago(when - mins(4)) });
    added.bookings++;
  });

  const REQUESTS = [
    ['callback', 'Lucy Bailey', '+44 7700 900211', 'Do you do underlay and gripper as part of the fitting?', 'Morning (9am to 12pm)', 'new', hours(4)],
    ['callback', 'Ethan Collins', '+44 20 7946 0212', 'Need a price for carpet on two flights of stairs.', 'Afternoon (12pm to 5pm)', 'contacted', hours(28)],
    ['callback', 'Megan Hunt', '+44 7700 900213', 'Can you measure on a Saturday?', 'Evening (5pm to 7pm)', 'new', mins(50)],
    ['fitter_referral', 'Ryan Marshall', '+44 7700 900214', 'Already bought laminate, just need a fitter for a 4m x 5m lounge.', '', 'new', hours(7)],
    ['flooring_guidance', 'Zara Ahmed', '+44 7700 900215', 'Is LVT OK with underfloor heating in a kitchen?', '', 'contacted', days(2)],
  ];
  for (const [type, name, phone, message, bestTime, status, when] of REQUESTS) {
    const opener = type === 'callback' ? ['Request to Measure', 'Talk to someone'] : ['Facilitation Services', type === 'fitter_referral' ? 'Independent fitter referral' : 'Flooring guidance'];
    const lines = [
      ['bot', 'Hi! How can we help today?'],
      ...opener.map((t) => ['customer', t]),
      ['customer', message],
      ['customer', phone],
      ...(bestTime ? [['customer', bestTime]] : []),
      ['bot', type === 'callback' ? 'Thanks! We will call you back at your chosen time.' : 'Thanks! One of our team will come back to you soon.'],
    ];
    const { cus, c } = chat({ name, phone }, {}, lines, when);
    db.requests.push({ id: id('req'), type, customer_id: cus.id, conversation_id: c.id, message, phone, best_time: bestTime, status, created_at: ago(when - mins(lines.length)) });
    added.requests++;
  }

  // Talk to staff: name and phone first, then "Chat here now" (handed to staff) or a call at a set time.
  const staffIntro = (name, phone) => [
    ['customer', 'Talk to staff'],
    ['bot', 'Happy to connect you with our team. First, what is your name?'],
    ['customer', name],
    ['bot', 'Thanks! What phone number can we reach you on?'],
    ['customer', phone],
    ['bot', 'Would you like to chat with our team here now, or shall we call you? Pick a time that suits you.'],
  ];
  const staffRequest = (cus, c, message, phone, bestTime, when) => {
    db.requests.push({ id: id('req'), type: 'staff_chat', customer_id: cus.id, conversation_id: c.id, message, phone, best_time: bestTime, status: 'new', created_at: ago(when - mins(7)) });
    added.requests++;
  };
  {
    const [name, phone, question, when] = ['Jessica Barker', '+44 7700 900221', 'Hi, my fitting is booked for next week. Can I move it to the Friday?', mins(6)];
    const { cus, c } = chat({ name, phone }, { state: 'MENU', bot_paused: true, needs_staff: true }, [
      ...staffIntro(name, phone),
      ['customer', 'Chat here now'],
      ['bot', 'Connecting you to our team. Someone will reply here shortly. You can keep typing your question.'],
      ['customer', question],
    ], when);
    staffRequest(cus, c, question, phone, 'Chat here now', when);
  }
  for (const [name, phone, time, topic, when] of [
    ['Adam Fraser', '+44 7700 900222', 'Evening (5pm to 7pm)', 'Prices and quotes', mins(18)],
    ['Natalie Brooks', '+44 7700 900223', 'Morning (9am to 12pm)', 'Installation / fitting', hours(3)],
  ]) {
    const { cus, c } = chat({ name, phone }, {}, [
      ...staffIntro(name, phone),
      ['customer', `Call me: ${time}`],
      ['bot', 'What would you like to talk about?'],
      ['customer', topic],
      ['bot', `Thanks, ${name.split(' ')[0]}! One of our team will call you on ${phone} in the ${time.toLowerCase()}. Is there anything else we can help with?`],
    ], when);
    staffRequest(cus, c, topic, phone, time, when);
  }

  return added;
}

function removeChats(db) {
  const before = { customers: db.customers.length, bookings: db.bookings.length, requests: db.requests.length };
  db.customers = db.customers.filter((c) => !isDemoChatId(c.id));
  db.conversations = db.conversations.filter((c) => !isDemoChatId(c.id));
  db.messages = db.messages.filter((m) => !isDemoChatId(m.id));
  db.bookings = db.bookings.filter((b) => !isDemoBooking(b));
  db.requests = db.requests.filter((r) => !isDemoChatId(r.id));
  return {
    customers: before.customers - db.customers.length,
    bookings: before.bookings - db.bookings.length,
    requests: before.requests - db.requests.length,
  };
}

// ---------- run ----------
try {
  const result = await sql.begin(async (tx) => {
    const [state] = await tx`select db from devlin.chatbot_state where id = 'main' for update`;
    if (!state) throw new Error('Chatbot data not found. Open the website chat once so it is created, then run this again.');
    const db = state.db;

    const removedLeads = await tx`delete from devlin.leads where leadgen_id like 'demo\\_%' returning 1`;
    const removedChats = removeChats(db);
    let addedLeads = 0;
    let addedChats = null;

    if (cmd === 'add') {
      const [page] = await tx`select page_id, name from devlin.pages where active order by (name ilike 'aairavx') desc, created_at limit 1`;
      const target = page ?? { page_id: 'demo_page', name: 'Devlin Flooring (demo)' };
      const rows = leadRows(target);
      await tx`insert into devlin.leads ${tx(rows)}`;
      addedLeads = rows.length;
      addedChats = addChats(db);
    }

    db.rev = (db.rev || 0) + 1;
    await tx`update devlin.chatbot_state set db = ${tx.json(db)}, updated_at = now() where id = 'main'`;
    const res = { removedLeads: removedLeads.length, removedChats, addedLeads, addedChats };
    if (DRY_RUN) throw Object.assign(new Error('dry run'), { res });
    return res;
  }).catch((err) => {
    if (!err.res) throw err;
    console.log('Dry run: nothing was saved. It would have done this:');
    return err.res;
  });

  if (result.removedLeads || result.removedChats.customers) {
    console.log(`Removed earlier sample data: ${result.removedLeads} leads, ${result.removedChats.customers} chats, ${result.removedChats.bookings} bookings, ${result.removedChats.requests} requests.`);
  }
  if (cmd === 'add') {
    const a = result.addedChats;
    console.log(`Added: ${result.addedLeads} leads, ${a.customers} chats, ${a.bookings} bookings, ${a.requests} requests.`);
  } else if (!result.removedLeads && !result.removedChats.customers) {
    console.log('No sample data found.');
  }
} finally {
  await sql.end();
}
