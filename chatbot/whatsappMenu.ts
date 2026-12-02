/**
 * WhatsApp self-service menu (server only). Called by the Meta webhook for incoming messages.
 *
 * A customer who messages the business number, or taps a button on a booking message, can:
 *   Menu        → their upcoming visit(s) with Reschedule / Cancel visit / Talk to staff
 *   Reschedule  → pick a day (list) → pick a time (list) → Confirm new time
 *   Cancel      → Yes, cancel / No, keep it
 *   Talk to staff → the chat goes to staff on the dashboard (Chats); staff replies are sent on WhatsApp
 *   Book a visit  → link to the website, or Talk to staff
 *
 * Each WhatsApp number gets one dashboard conversation (session_id "wa:<number>"), so staff see the
 * whole exchange. Button ids carry the action and booking reference (e.g. "MOVE:BK-1004:slot_..."),
 * so a tap on an old message still acts on the right visit; every tap is checked again before acting:
 * the visit must belong to this number, still be booked, and be more than
 * CONFIG.whatsappChangeCutoffHours away. Taps on template buttons without a payload are matched by label.
 *
 * Changes use the same locked transaction and slot rules as the dashboard, so a slot can't be
 * double-booked. Replies are always inside the 24-hour window (the customer has just written), so
 * they are plain/interactive messages, never templates.
 *
 * Test mode: when WHATSAPP_TEST_RECIPIENT is set, every booking message goes to that number, so that
 * number may manage any upcoming booking.
 */
import { CONFIG, WHATSAPP_MENU as W } from './config';
import { fmtDate, fmtTime, slotStartMs } from './dates';
import { staffReply } from './bot';
import { datesWithFreeSlots, findSlot, freeSlots, getDb, isFree, nowIso, transact, uid } from './store';
import type { Booking, Conversation, Customer, DB, Option, Slot, WhatsAppEvent, WhatsAppStatus } from './types';
import { buttonsPayload, cfg, masked, OUTSIDE_24H, post, toWhatsAppNumber } from './whatsapp';

const SESSION_PREFIX = 'wa:';
const DAY_MS = 24 * 3600_000;
const B = W.buttons;

type Row = { id: string; title: string; description?: string };
/** track = this reply confirms a change; its delivery status is shown on the booking in the dashboard. */
type Out = (
  | { kind: 'text'; text: string }
  | { kind: 'buttons'; text: string; buttons: Option[] }
  | { kind: 'list'; text: string; button: string; rows: Row[] }
) & { track?: { bookingId: string; event: WhatsAppEvent } };

const text = (t: string): Out => ({ kind: 'text', text: t });
const buttons = (t: string, ...opts: Option[]): Out => ({ kind: 'buttons', text: t, buttons: opts });
const list = (t: string, button: string, rows: Row[]): Out => ({ kind: 'list', text: t, button, rows });
const O = (id: string, label: string): Option => ({ id, label });

// ---------- incoming messages ----------
type Incoming = { id: string; from: string; profileName: string; input: string; shown: string };

function parseIncoming(value: any): Incoming[] {
  const names = new Map<string, string>((value?.contacts ?? []).map((c: any) => [String(c?.wa_id ?? ''), String(c?.profile?.name ?? '')]));
  return (value?.messages ?? [])
    .map((m: any): Incoming => {
      const from = String(m?.from ?? '').replace(/\D/g, '');
      let input = '';
      let shown = '';
      if (m?.type === 'text') {
        input = shown = String(m.text?.body ?? '');
      } else if (m?.type === 'button') {
        // Template quick-reply button: our payload, or the label when the template has none.
        input = String(m.button?.payload || m.button?.text || '');
        shown = String(m.button?.text || input);
      } else if (m?.type === 'interactive') {
        const r = m.interactive?.button_reply ?? m.interactive?.list_reply;
        input = String(r?.id ?? '');
        shown = String(r?.title ?? input);
      } else {
        shown = `[${m?.type ?? 'message'}]`; // photo, voice note, location... recorded for staff
      }
      return { id: String(m?.id ?? ''), from, profileName: names.get(from) ?? '', input: input.trim().slice(0, 1000), shown: shown.trim().slice(0, 1000) };
    })
    .filter((m: Incoming) => m.id && m.from);
}

type Action = { act: string; ref?: string; arg?: string };
const ACTIONS = new Set(['MENU', 'BK', 'RESCHEDULE', 'DATE', 'TIME', 'MOVE', 'CANCEL', 'CANCEL_YES', 'KEEP', 'STAFF', 'BOOK']);

/** Button id ("TIME:BK-1004:slot_...") or typed text / button label → action. */
function toAction(input: string): Action {
  const m = /^([A-Z_]+)(?::([^:]+))?(?::(.+))?$/.exec(input);
  if (m && ACTIONS.has(m[1])) return { act: m[1], ref: m[2], arg: m[3] };
  const t = input.toLowerCase();
  if (!t) return { act: 'UNKNOWN' };
  if (/\bcancel/.test(t)) return { act: 'CANCEL' };
  if (/reschedul|re-schedul|\bchange\b|\bmove\b|(another|different|new) (day|time|date)/.test(t)) return { act: 'RESCHEDULE' };
  if (/staff|human|\bperson\b|someone|agent|\btalk\b|\bspeak\b|call me/.test(t)) return { act: 'STAFF' };
  if (/\bbook/.test(t)) return { act: 'BOOK' };
  if (/^(hi|hii+|hello|hey|hiya|menu|start|options|help|good (morning|afternoon|evening))\b/.test(t)) return { act: 'MENU' };
  return { act: 'UNKNOWN' };
}

// ---------- context ----------
type Ctx = {
  db: DB;
  conv: Conversation;
  from: string;
  name: string; // first name for greetings
  known: boolean; // this number is on a customer record
  customerIds: Set<string>;
  isTester: boolean;
};

const customersOf = (db: DB, from: string) => db.customers.filter((c) => c.phone && toWhatsAppNumber(c.phone) === from);

function conversationFor(db: DB, msg: Incoming): { conv: Conversation; customer: Customer } {
  const session = SESSION_PREFIX + msg.from;
  let conv = db.conversations.find((c) => c.session_id === session);
  let customer = conv ? db.customers.find((c) => c.id === conv!.customer_id) : undefined;
  if (!customer) {
    customer = customersOf(db, msg.from)[0];
    if (!customer) {
      customer = { id: uid('cus'), session_id: session, name: msg.profileName.slice(0, 80), phone: `+${msg.from}`, address: '', consent: true, created_at: nowIso() };
      db.customers.push(customer);
    }
  }
  if (!conv) {
    conv = {
      id: uid('conv'), session_id: session, customer_id: customer.id, state: 'MENU', temp: {},
      bot_paused: false, needs_staff: false, last_options: [], last_activity: nowIso(), created_at: nowIso()
    };
    db.conversations.push(conv);
  }
  conv.customer_id = customer.id;
  return { conv, customer };
}

const slotOf = (ctx: Ctx, b: Booking) => findSlot(ctx.db, b.slot_id);
const startMs = (s: Slot) => slotStartMs(s.date, s.time);
const whenOf = (s: Slot) => `${fmtDate(s.date)} at ${fmtTime(s.time)}`;
const owns = (ctx: Ctx, b: Booking) => ctx.isTester || ctx.customerIds.has(b.customer_id);
const changeable = (s: Slot) => startMs(s) - Date.now() >= CONFIG.whatsappChangeCutoffHours * 3600_000;

function visit(ctx: Ctx, b: Booking) {
  const s = slotOf(ctx, b);
  return { name: ctx.name, ref: b.id, when: s ? whenOf(s) : 'an unknown time', address: b.address };
}

/** Upcoming confirmed visits for this number, soonest first. */
function upcoming(ctx: Ctx): Booking[] {
  const now = Date.now();
  return ctx.db.bookings
    .filter((b) => b.status === 'confirmed' && owns(ctx, b))
    .map((b) => ({ b, s: slotOf(ctx, b) }))
    .filter((x): x is { b: Booking; s: Slot } => !!x.s && startMs(x.s) > now)
    .sort((x, y) => startMs(x.s) - startMs(y.s))
    .map((x) => x.b);
}

// ---------- replies ----------
function mainMenu(ctx: Ctx, prefix?: string): Out[] {
  const visits = upcoming(ctx);
  const head = prefix ? [text(prefix)] : [];
  if (!visits.length) {
    return [...head, buttons(ctx.known ? W.noBooking(ctx.name) : W.hello(ctx.name), O('BOOK', B.book), O('STAFF', B.staff))];
  }
  if (visits.length === 1) return [...head, bookingMenu(ctx, visits[0])];
  return [...head, pickBooking(ctx, 'BK', visits)];
}

const bookingMenu = (ctx: Ctx, b: Booking): Out =>
  buttons(W.oneBooking(visit(ctx, b)), O(`RESCHEDULE:${b.id}`, B.reschedule), O(`CANCEL:${b.id}`, B.cancel), O(`STAFF:${b.id}`, B.staff));

function pickBooking(ctx: Ctx, act: string, visits: Booking[]): Out {
  return list(
    W.pickBooking(ctx.name),
    B.chooseBooking,
    visits.slice(0, 10).map((b) => {
      const s = slotOf(ctx, b)!;
      return { id: `${act}:${b.id}`, title: `${fmtDate(s.date)}, ${fmtTime(s.time)}`, description: `${b.id} · ${b.address}` };
    })
  );
}

/** The visit an action is about, or the replies to send instead (pick one, not found, too late...). */
function resolve(ctx: Ctx, a: Action, mustChange: boolean): Booking | Out[] {
  let b: Booking | undefined;
  if (a.ref) {
    b = ctx.db.bookings.find((x) => x.id === a.ref);
    if (!b || !owns(ctx, b)) return mainMenu(ctx, W.notFound);
    if (b.status === 'cancelled') return mainMenu(ctx, W.alreadyCancelled(b.id));
    const s = slotOf(ctx, b);
    if (!s || startMs(s) <= Date.now()) return mainMenu(ctx, W.alreadyPassed(b.id));
  } else {
    const visits = upcoming(ctx);
    if (!visits.length) return mainMenu(ctx);
    if (visits.length > 1) return [pickBooking(ctx, a.act, visits)];
    b = visits[0];
  }
  if (mustChange && !changeable(slotOf(ctx, b)!)) {
    return [buttons(W.tooLate(visit(ctx, b)), O(`STAFF:${b.id}`, B.staff), O('MENU', B.menu))];
  }
  return b;
}

/** Free slots a visit could move to on a day (not its own slot, not inside the cut-off). */
const movableSlots = (ctx: Ctx, b: Booking, date: string) => freeSlots(ctx.db, date).filter((s) => s.id !== b.slot_id && changeable(s));

function dayList(ctx: Ctx, b: Booking, after = '', prefix?: string): Out[] {
  const days = datesWithFreeSlots(ctx.db)
    .filter((d) => d > after)
    .map((d) => ({ d, n: movableSlots(ctx, b, d).length }))
    .filter((x) => x.n > 0);
  if (!days.length) return [buttons(W.noFreeDays, O(`STAFF:${b.id}`, B.staff), O('MENU', B.menu))];
  const more = days.length > 10;
  const shown = more ? days.slice(0, 9) : days;
  const rows: Row[] = shown.map(({ d, n }) => ({ id: `DATE:${b.id}:${d}`, title: fmtDate(d), description: `${n} free time${n === 1 ? '' : 's'}` }));
  if (more) rows.push({ id: `RESCHEDULE:${b.id}:${shown[shown.length - 1].d}`, title: B.laterDays });
  return [list(prefix ?? W.pickDay(visit(ctx, b)), B.chooseDay, rows)];
}

function timeList(ctx: Ctx, b: Booking, date: string, prefix?: string): Out[] {
  const slots = movableSlots(ctx, b, date);
  if (!slots.length) return dayList(ctx, b, '', W.dayFull);
  return [list(prefix ?? W.pickTime(fmtDate(date)), B.chooseTime, slots.slice(0, 10).map((s) => ({ id: `TIME:${b.id}:${s.id}`, title: fmtTime(s.time) })))];
}

/** Puts the conversation in staff's inbox and keeps the bot quiet until staff hand it back. */
function toStaff(ctx: Ctx, ref?: string): Out[] {
  const { db, conv } = ctx;
  conv.bot_paused = true;
  conv.needs_staff = true;
  conv.temp = { staff_at: nowIso(), topic_open: '1' };
  const topic = ref ? `About ${ref} (WhatsApp)` : 'WhatsApp chat';
  const open = db.requests.find((r) => r.conversation_id === conv.id && r.type === 'staff_chat' && r.status !== 'closed');
  if (open) {
    open.message = topic;
    open.status = 'new';
    open.created_at = nowIso();
  } else {
    db.requests.push({
      id: uid('req'), type: 'staff_chat', customer_id: conv.customer_id, conversation_id: conv.id,
      message: topic, phone: `+${ctx.from}`, best_time: 'WhatsApp chat', status: 'new', created_at: nowIso()
    });
  }
  return [text(W.staff)];
}

function route(ctx: Ctx, a: Action): Out[] {
  switch (a.act) {
    case 'MENU':
      return mainMenu(ctx);
    case 'UNKNOWN':
      return mainMenu(ctx, W.notUnderstood);
    case 'BOOK':
      return [buttons(W.book(), O('STAFF', B.staff), O('MENU', B.menu))];
    case 'STAFF':
      return toStaff(ctx, a.ref);
  }

  const mustChange = !['BK', 'KEEP'].includes(a.act);
  const b = resolve(ctx, a, mustChange);
  if (Array.isArray(b)) return b;
  const v = visit(ctx, b);

  switch (a.act) {
    case 'BK':
      return [bookingMenu(ctx, b)];
    case 'KEEP':
      return [buttons(W.kept(v), O('MENU', B.menu))];
    case 'RESCHEDULE':
      return dayList(ctx, b, /^\d{4}-\d{2}-\d{2}$/.test(a.arg ?? '') ? a.arg : '');
    case 'DATE':
      return /^\d{4}-\d{2}-\d{2}$/.test(a.arg ?? '') ? timeList(ctx, b, a.arg!) : dayList(ctx, b);
    case 'TIME':
    case 'MOVE': {
      const slot = findSlot(ctx.db, a.arg ?? '');
      if (!slot || slot.id === b.slot_id || !isFree(ctx.db, slot) || !changeable(slot)) {
        return slot ? timeList(ctx, b, slot.date, W.slotTaken) : dayList(ctx, b);
      }
      if (a.act === 'TIME') {
        return [buttons(W.confirmMove(v, whenOf(slot)), O(`MOVE:${b.id}:${slot.id}`, B.confirmMove), O(`KEEP:${b.id}`, B.keep))];
      }
      b.slot_id = slot.id; // checked free above, inside the same locked transaction
      ctx.conv.state = 'DONE';
      return [{ ...buttons(W.moved(visit(ctx, b)), O('MENU', B.menu)), track: { bookingId: b.id, event: 'rescheduled' } }];
    }
    case 'CANCEL':
      return [buttons(W.confirmCancel(v), O(`CANCEL_YES:${b.id}`, B.yesCancel), O(`KEEP:${b.id}`, B.noKeep))];
    case 'CANCEL_YES':
      b.status = 'cancelled';
      ctx.conv.state = 'DONE';
      return [{ ...buttons(W.cancelled(v), O('BOOK', B.bookAgain), O('MENU', B.menu)), track: { bookingId: b.id, event: 'cancelled' } }];
  }
  return mainMenu(ctx);
}

/** What the dashboard shows for a reply we send. */
function record(db: DB, conv: Conversation, outs: Out[]) {
  for (const o of outs) {
    const options = o.kind === 'buttons' ? o.buttons : o.kind === 'list' ? o.rows.map((r) => O(r.id, r.title)) : [];
    db.messages.push({
      id: uid('msg'), client_msg_id: uid('wa_out'), conversation_id: conv.id,
      direction: 'out', sender: 'bot', text: o.text, options, created_at: nowIso()
    });
  }
}

function payloadOf(to: string, o: Out): object {
  if (o.kind === 'text') return { to, type: 'text', text: { body: o.text.slice(0, 4096), preview_url: true } };
  if (o.kind === 'buttons') return buttonsPayload(to, o.text, o.buttons.map((b) => ({ id: b.id, title: b.label })));
  return {
    to,
    type: 'interactive',
    interactive: {
      type: 'list',
      body: { text: o.text.slice(0, 1024) },
      action: {
        button: o.button.slice(0, 20),
        sections: [
          {
            title: o.button.slice(0, 24),
            rows: o.rows.slice(0, 10).map((r) => ({ id: r.id.slice(0, 200), title: r.title.slice(0, 24), ...(r.description ? { description: r.description.slice(0, 72) } : {}) }))
          }
        ]
      }
    }
  };
}

/** Last time staff were asked for or replied in this conversation. */
function lastStaffMs(db: DB, conv: Conversation): number {
  const staffMsgs = db.messages.filter((m) => m.conversation_id === conv.id && m.sender === 'staff').map((m) => Date.parse(m.created_at));
  return Math.max(Date.parse(conv.temp.staff_at ?? '') || 0, ...staffMsgs);
}

async function handleOne(msg: Incoming): Promise<void> {
  const clientId = `wa_${msg.id}`;
  const outs = await transact((db): Out[] => {
    // Meta can deliver the same webhook more than once: handle each message once.
    if (db.messages.some((m) => m.client_msg_id === clientId)) return [];
    const { conv, customer } = conversationFor(db, msg);
    db.messages.push({
      id: uid('msg'), client_msg_id: clientId, conversation_id: conv.id,
      direction: 'in', sender: 'customer', text: msg.shown || '(empty)', options: [], created_at: nowIso()
    });
    conv.last_activity = nowIso();
    if (!customer.name && msg.profileName) customer.name = msg.profileName.slice(0, 80);

    // With staff: stay quiet. If staff haven't been involved for a day, the bot takes over again.
    if (conv.bot_paused) {
      if (Date.now() - lastStaffMs(db, conv) < DAY_MS) {
        conv.needs_staff = true;
        if (conv.temp.topic_open && msg.input) {
          const req = db.requests.find((r) => r.conversation_id === conv.id && r.type === 'staff_chat' && r.status !== 'closed');
          if (req) req.message = `${req.message}: ${msg.input}`.slice(0, 1000);
          delete conv.temp.topic_open;
        }
        return [];
      }
      conv.bot_paused = false;
      conv.needs_staff = false;
      conv.temp = {};
    }

    const customerIds = new Set(customersOf(db, msg.from).map((c) => c.id));
    customerIds.add(customer.id);
    const tester = cfg.testRecipient ? toWhatsAppNumber(cfg.testRecipient) : null;
    const ctx: Ctx = {
      db,
      conv,
      from: msg.from,
      name: (customer.name || msg.profileName).trim().split(/\s+/)[0] || 'there',
      known: db.bookings.some((b) => customerIds.has(b.customer_id)),
      customerIds,
      isTester: !!tester && tester === msg.from
    };
    const replies = route(ctx, toAction(msg.input));
    record(db, conv, replies);
    return replies;
  });

  if (!outs.length) return;
  // Blue ticks: let the customer see we read it.
  post({ status: 'read', message_id: msg.id }, true).catch(() => {});

  for (const o of outs) {
    let status: WhatsAppStatus | undefined;
    try {
      const messageId = await post(payloadOf(msg.from, o));
      if (o.track) status = { event: o.track.event, status: 'sent', at: nowIso(), via: 'text', ...(messageId ? { messageId } : {}) };
    } catch (err) {
      const error = (err as Error).message.slice(0, 300);
      console.warn(`[whatsapp] menu reply to ${masked(msg.from)} failed: ${error}`);
      if (o.track) status = { event: o.track.event, status: 'failed', at: nowIso(), via: 'text', error };
    }
    if (o.track && status) {
      const { bookingId } = o.track;
      const s = status;
      await transact((db) => {
        const b = db.bookings.find((x) => x.id === bookingId);
        if (b) b.whatsapp = s;
      }).catch((err) => console.warn(`[whatsapp] could not save the result for ${bookingId}: ${(err as Error).message}`));
    }
  }
  const t = outs.find((o) => o.track)?.track;
  if (t) console.log(`[whatsapp] ${t.bookingId} ${t.event} by the customer on WhatsApp (${masked(msg.from)})`);
}

/** Handles the customer messages in one webhook "messages" change. Never throws. */
export async function handleWhatsAppMessages(value: any): Promise<void> {
  const toNumber = value?.metadata?.display_phone_number ?? '?';
  for (const msg of parseIncoming(value)) {
    console.log(`[whatsapp] message from ${masked(msg.from)} to ${toNumber}: "${msg.shown.slice(0, 80)}"`);
    if (!cfg.menuEnabled) continue;
    try {
      await handleOne(msg);
    } catch (err) {
      console.error(`[whatsapp] could not handle message from ${masked(msg.from)}`, err);
    }
  }
}

// ---------- staff (dashboard) ----------
const waNumberOf = (conv?: Conversation) => (conv?.session_id.startsWith(SESSION_PREFIX) ? conv.session_id.slice(SESSION_PREFIX.length) : null);

/**
 * Staff reply in a WhatsApp conversation: sent on WhatsApp first, saved only if WhatsApp accepted it.
 * Returns null when the conversation isn't a WhatsApp one (the caller handles it as a website chat).
 */
export async function whatsappStaffReply(convId: string, body: string): Promise<{ error?: string } | null> {
  const clean = String(body ?? '').trim().slice(0, 1000);
  const db = await getDb();
  const conv = db.conversations.find((c) => c.id === convId);
  const to = waNumberOf(conv);
  if (!conv || !to) return null;
  if (!clean) return {};
  if (!cfg.enabled) return { error: 'WhatsApp is switched off (WHATSAPP_CONFIRMATIONS_ENABLED), so this reply cannot be sent.' };
  const lastIn = Math.max(0, ...db.messages.filter((m) => m.conversation_id === conv.id && m.sender === 'customer').map((m) => Date.parse(m.created_at)));
  if (Date.now() - lastIn >= DAY_MS) {
    return { error: 'Not sent: the customer last messaged more than 24 hours ago, so WhatsApp only allows approved templates. Please call them instead.' };
  }
  try {
    await post({ to, type: 'text', text: { body: clean, preview_url: true } });
  } catch (err) {
    const e = err as Error & { code?: number };
    return { error: e.code === OUTSIDE_24H ? 'Not sent: the customer last messaged more than 24 hours ago. Please call them instead.' : `Not sent on WhatsApp: ${e.message}` };
  }
  await staffReply(convId, clean);
  return {};
}

/** Hand a WhatsApp conversation back to the bot. Returns false when it isn't a WhatsApp one. */
export async function whatsappHandBack(convId: string): Promise<boolean> {
  const to = await transact((db) => {
    const conv = db.conversations.find((c) => c.id === convId);
    const number = waNumberOf(conv);
    if (!conv || !number) return null;
    conv.bot_paused = false;
    conv.needs_staff = false;
    conv.state = 'MENU';
    conv.temp = {};
    record(db, conv, [text(W.staffBack)]);
    return number;
  });
  if (!to) return false;
  if (cfg.enabled) {
    await post({ to, type: 'text', text: { body: W.staffBack, preview_url: false } }).catch((err) =>
      console.warn(`[whatsapp] hand-back message to ${masked(to)} not sent: ${(err as Error).message}`)
    );
  }
  return true;
}

export const isWhatsAppSession = (sessionId: string) => sessionId.startsWith(SESSION_PREFIX);
