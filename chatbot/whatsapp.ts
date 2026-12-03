/**
 * WhatsApp booking messages via Meta's WhatsApp Cloud API. Server only.
 *
 * Switched on with WHATSAPP_CONFIRMATIONS_ENABLED=true (off by default). When off, nothing is sent.
 * WHATSAPP_MODE=test|live picks which number sends: WHATSAPP_TEST_* or WHATSAPP_LIVE_* phone number ID
 * and token (falling back to WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_ACCESS_TOKEN).
 * Sent for: booking confirmed (chat or staff), rescheduled and cancelled by staff, and a call scheduled
 * in the chat (Request to Measure callback, or Talk to staff at a chosen time; not "Chat here now").
 *
 * WHATSAPP_MESSAGE_TYPE:
 *   text (default)  plain text, wording in chatbot/config.ts (WHATSAPP_TEXT). No templates needed.
 *                   WhatsApp only delivers free text if the customer messaged your WhatsApp number in
 *                   the last 24 hours (error 131047 otherwise). If a template is configured for the
 *                   event, it is sent instead in that case.
 *   template        always use the approved templates (WHATSAPP_TEMPLATE_BOOKING_*).
 *
 * Booking templates get the same 5 body variables, in this order:
 *   {{1}} first name  {{2}} date "Tue 2 Dec"  {{3}} time "14:00"  {{4}} address  {{5}} reference "BK-1004"
 * The call template (WHATSAPP_TEMPLATE_CALL_SCHEDULED) gets 4:
 *   {{1}} first name  {{2}} phone we will call  {{3}} time "Morning (9am to 12pm)"  {{4}} topic ("-" if none)
 *
 * Self-service menu (chatbot/whatsappMenu.ts, on unless WHATSAPP_MENU_ENABLED=false): customers who message
 * the number, or tap a button, can see, reschedule and cancel their visit or ask for staff.
 *   - Text-mode booking messages carry Reschedule / Cancel visit / Menu buttons.
 *   - Templates with quick-reply buttons: list what each button does, in order, e.g.
 *     WHATSAPP_TEMPLATE_BOOKING_CONFIRMED_BUTTONS=RESCHEDULE,CANCEL,MENU. The booking reference is added
 *     to each button's payload. Leave it empty for templates without buttons (a button tap still works,
 *     it is matched by its label instead).
 *
 * Visit page link (chatbot/visit.ts): confirmed and rescheduled text messages include a link to the
 * customer's own visit page (see, reschedule, cancel). In a template, add a "Visit website" button with a
 * dynamic URL https://devlin.aairavx.com/visit/{{1}} and list it as VISIT in *_BUTTONS, e.g.
 * WHATSAPP_TEMPLATE_BOOKING_CONFIRMED_BUTTONS=VISIT,MENU (URL buttons come after quick replies in Meta).
 *
 * The booking / request is saved first; the message is sent afterwards (never while the chat data is
 * locked), and the result (sent / delivered / read / failed) is stored on it for the dashboard.
 */
import { WHATSAPP_CALL_TEXT, WHATSAPP_MENU, WHATSAPP_TEXT } from './config';
import { fmtDate, fmtTime } from './dates';
import { findSlot, nowIso, transact } from './store';
import { visitToken, visitUrl } from './visit';
import type { Booking, BookingEvent, DB, ServiceRequest, WhatsAppEvent, WhatsAppStatus } from './types';

const on = (v?: string) => /^(1|true|yes|on)$/i.test((v ?? '').trim());
export const OUTSIDE_24H = 131047; // "re-engagement message": customer hasn't written to us in 24 hours

const env = (name: string) => process.env[name]?.trim() ?? '';

export const cfg = {
  get enabled() {
    return on(process.env.WHATSAPP_CONFIRMATIONS_ENABLED);
  },
  /** Self-service replies to customers who message the number (on by default when WhatsApp is on). */
  get menuEnabled() {
    return this.enabled && (env('WHATSAPP_MENU_ENABLED') === '' || on(env('WHATSAPP_MENU_ENABLED')));
  },
  /** test = Meta's free test number (only sends to numbers on its allowed list); live = your business number. */
  get mode(): 'test' | 'live' {
    return env('WHATSAPP_MODE').toLowerCase() === 'live' ? 'live' : 'test';
  },
  get useTemplates() {
    return env('WHATSAPP_MESSAGE_TYPE').toLowerCase() === 'template';
  },
  // WHATSAPP_TEST_* / WHATSAPP_LIVE_* for the chosen mode; the plain names are a shared fallback.
  get phoneNumberId() {
    return env(`WHATSAPP_${this.mode.toUpperCase()}_PHONE_NUMBER_ID`) || env('WHATSAPP_PHONE_NUMBER_ID');
  },
  get token() {
    return env(`WHATSAPP_${this.mode.toUpperCase()}_ACCESS_TOKEN`) || env('WHATSAPP_ACCESS_TOKEN');
  },
  /** Test mode only: send every message to this number instead of the customer's (optional). */
  get testRecipient() {
    return this.mode === 'test' ? env('WHATSAPP_TEST_RECIPIENT') : '';
  },
  get language() {
    return process.env.WHATSAPP_TEMPLATE_LANGUAGE?.trim() || 'en_GB';
  },
  get countryCode() {
    return (process.env.WHATSAPP_DEFAULT_COUNTRY_CODE ?? '44').replace(/\D/g, '') || '44';
  },
  get graphVersion() {
    return process.env.META_GRAPH_VERSION || 'v23.0';
  },
  /** Template for an event ('' = none). In template mode "confirmed" defaults to booking_confirmed. */
  template(event: WhatsAppEvent) {
    const env = {
      confirmed: process.env.WHATSAPP_TEMPLATE_BOOKING_CONFIRMED,
      rescheduled: process.env.WHATSAPP_TEMPLATE_BOOKING_RESCHEDULED,
      cancelled: process.env.WHATSAPP_TEMPLATE_BOOKING_CANCELLED,
      call_scheduled: process.env.WHATSAPP_TEMPLATE_CALL_SCHEDULED,
    }[event]?.trim();
    if (env) return env;
    return this.useTemplates && event === 'confirmed' ? 'booking_confirmed' : '';
  },
  /** What the template's quick-reply buttons do, in order (e.g. RESCHEDULE,CANCEL,MENU); [] = no buttons. */
  templateButtons(event: WhatsAppEvent): string[] {
    const key = event === 'call_scheduled' ? 'CALL_SCHEDULED' : `BOOKING_${event.toUpperCase()}`;
    return env(`WHATSAPP_TEMPLATE_${key}_BUTTONS`).split(',').map((b) => b.trim().toUpperCase()).filter(Boolean);
  },
};

/** kind + id say where the result is stored: a booking (BK-…) or a service request (req_…). */
export type WhatsAppNotice = {
  event: WhatsAppEvent;
  kind: 'booking' | 'request';
  id: string;
  to: string;
  text: string;
  params: string[];
  /** Bookings: the end of the visit page link, for a template URL button (VISIT). */
  visitToken?: string;
};

/** "07700 900123" / "+44 7700 900123" / "0044..." → "447700900123" (what the API expects). */
export function toWhatsAppNumber(phone: string, countryCode = cfg.countryCode): string | null {
  let d = phone.trim().replace(/[^\d+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  else if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('0')) d = countryCode + d.slice(1);
  else if (d.length <= 10) d = countryCode + d; // national number typed without 0, e.g. "7700900123"
  d = d.replace(/\D/g, '');
  return /^\d{8,15}$/.test(d) ? d : null;
}

// Template variables may not contain new lines, tabs or more than 4 spaces in a row.
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 300) || '-';

/**
 * Builds the message for a booking event. Call it inside the transaction (it reads the slot and
 * customer). Returns null when WhatsApp is off, nothing is set up for the event, or there's no number.
 */
export function bookingNotice(db: DB, booking: Booking, event: BookingEvent): WhatsAppNotice | null {
  if (!canSend(event)) return null;
  const customer = db.customers.find((c) => c.id === booking.customer_id);
  const slot = findSlot(db, booking.slot_id);
  const phone = cfg.testRecipient || customer?.phone;
  const to = phone ? toWhatsAppNumber(phone) : null;
  if (!to || !slot) {
    console.warn(`[whatsapp] ${event} for ${booking.id} not sent: ${slot ? 'no valid phone number' : 'slot not found'}`);
    return null;
  }
  const b = {
    name: oneLine(customer?.name.trim().split(/\s+/)[0] || 'there'),
    date: oneLine(fmtDate(slot.date)),
    time: oneLine(fmtTime(slot.time)),
    address: oneLine(booking.address),
    ref: oneLine(booking.id),
  };
  let link = '';
  let token: string | undefined;
  try {
    link = visitUrl(booking.id);
    token = visitToken(booking.id);
  } catch (err) {
    console.warn(`[whatsapp] no visit page link for ${booking.id}: ${(err as Error).message}`);
  }
  return {
    event,
    kind: 'booking',
    id: booking.id,
    to,
    text: WHATSAPP_TEXT[event]({ ...b, link }).slice(0, 4000),
    params: [b.name, b.date, b.time, b.address, b.ref],
    ...(token ? { visitToken: token } : {}),
  };
}

/** Off, or template mode with no template for this event = nothing is sent. */
const canSend = (event: WhatsAppEvent) => cfg.enabled && (!cfg.useTemplates || !!cfg.template(event));

/**
 * Builds the message for a call the customer scheduled in the chat. Call it inside the transaction.
 * Returns null when WhatsApp is off or there's no valid number.
 */
export function requestNotice(db: DB, req: ServiceRequest): WhatsAppNotice | null {
  if (!canSend('call_scheduled')) return null;
  const customer = db.customers.find((c) => c.id === req.customer_id);
  const callOn = req.phone || customer?.phone || '';
  const phone = cfg.testRecipient || callOn;
  const to = phone ? toWhatsAppNumber(phone) : null;
  if (!to) {
    console.warn(`[whatsapp] call_scheduled for ${req.id} not sent: no valid phone number`);
    return null;
  }
  const c = {
    name: oneLine(customer?.name.trim().split(/\s+/)[0] || 'there'),
    phone: oneLine(callOn),
    time: oneLine(req.best_time),
    topic: oneLine(req.message.length > 150 ? req.message.slice(0, 147) + '...' : req.message),
  };
  return {
    event: 'call_scheduled',
    kind: 'request',
    id: req.id,
    to,
    text: WHATSAPP_CALL_TEXT(c).slice(0, 4000),
    params: [c.name, c.phone, c.time, c.topic],
  };
}

/** The booking or request a notice belongs to. */
function targetOf(db: DB, kind: WhatsAppNotice['kind'], id: string): { whatsapp?: WhatsAppStatus } | undefined {
  return kind === 'booking' ? db.bookings.find((x) => x.id === id) : db.requests.find((x) => x.id === id);
}

export class WhatsAppError extends Error {
  constructor(message: string, public code?: number) {
    super(message);
  }
}

/** Sends one message (or a read receipt with raw = true) through the Cloud API. Returns the message id. */
export async function post(payload: object, raw = false): Promise<string | undefined> {
  if (!cfg.phoneNumberId || !cfg.token) {
    const M = cfg.mode.toUpperCase();
    throw new WhatsAppError(`WhatsApp is switched on (${cfg.mode} mode) but WHATSAPP_${M}_PHONE_NUMBER_ID or WHATSAPP_${M}_ACCESS_TOKEN is missing`);
  }
  const res = await fetch(`https://graph.facebook.com/${cfg.graphVersion}/${cfg.phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(raw ? { messaging_product: 'whatsapp', ...payload } : { messaging_product: 'whatsapp', recipient_type: 'individual', ...payload }),
    cache: 'no-store',
    signal: AbortSignal.timeout(15_000),
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok || json?.error) {
    const e = json?.error ?? {};
    if (e.code === 190) {
      throw new WhatsAppError(
        `Access token expired or invalid: update WHATSAPP_${cfg.mode.toUpperCase()}_ACCESS_TOKEN (code 190)`,
        190,
      );
    }
    throw new WhatsAppError(`${e.message || `WhatsApp API returned ${res.status}`}${e.code ? ` (code ${e.code})` : ''}`, e.code);
  }
  return json?.messages?.[0]?.id;
}

/** Reply buttons under a message (the window must be open). Max 3; titles max 20 characters. */
export const buttonsPayload = (to: string, body: string, buttons: { id: string; title: string }[]) => ({
  to,
  type: 'interactive',
  interactive: {
    type: 'button',
    body: { text: body.slice(0, 1024) },
    action: { buttons: buttons.slice(0, 3).map((b) => ({ type: 'reply', reply: { id: b.id.slice(0, 256), title: b.title.slice(0, 20) } })) },
  },
});

// Upcoming booking messages carry the self-service buttons when the menu is on.
const BOOKING_BUTTONS: Partial<Record<WhatsAppEvent, { action: string; title: string }[]>> = {
  confirmed: [
    { action: 'RESCHEDULE', title: WHATSAPP_MENU.buttons.reschedule },
    { action: 'CANCEL', title: WHATSAPP_MENU.buttons.cancel },
    { action: 'MENU', title: WHATSAPP_MENU.buttons.menu },
  ],
  rescheduled: [
    { action: 'RESCHEDULE', title: WHATSAPP_MENU.buttons.reschedule },
    { action: 'CANCEL', title: WHATSAPP_MENU.buttons.cancel },
    { action: 'MENU', title: WHATSAPP_MENU.buttons.menu },
  ],
  cancelled: [
    { action: 'BOOK', title: WHATSAPP_MENU.buttons.bookAgain },
    { action: 'MENU', title: WHATSAPP_MENU.buttons.menu },
  ],
};

/** Button id / payload: the action, plus the booking reference for actions on a booking. */
const buttonId = (action: string, n: WhatsAppNotice) =>
  n.kind === 'booking' && !['MENU', 'BOOK', 'STAFF'].includes(action) ? `${action}:${n.id}` : action;

const textPayload = (n: WhatsAppNotice) => {
  const buttons = n.kind === 'booking' && cfg.menuEnabled ? BOOKING_BUTTONS[n.event] : undefined;
  if (buttons && n.text.length <= 1024) {
    return buttonsPayload(n.to, n.text, buttons.map((b) => ({ id: buttonId(b.action, n), title: b.title })));
  }
  return { to: n.to, type: 'text', text: { body: n.text, preview_url: false } };
};
const templatePayload = (n: WhatsAppNotice, name: string) => ({
  to: n.to,
  type: 'template',
  template: {
    name,
    language: { code: cfg.language },
    components: [
      { type: 'body', parameters: n.params.map((text) => ({ type: 'text', text })) },
      ...cfg.templateButtons(n.event).map((action, index) =>
        action === 'VISIT'
          ? // URL button https://.../visit/{{1}}: the variable is the visit token
            { type: 'button', sub_type: 'url', index: String(index), parameters: [{ type: 'text', text: n.visitToken ?? '' }] }
          : { type: 'button', sub_type: 'quick_reply', index: String(index), parameters: [{ type: 'payload', payload: buttonId(action, n) }] }
      ),
    ],
  },
});

export const masked = (n: string) => `+${n.slice(0, -6)}******`;

const NOT_IN_WINDOW =
  'Not delivered: the customer has not messaged your WhatsApp number in the last 24 hours, so WhatsApp only allows an approved template here (code 131047)';

async function sendOne(n: WhatsAppNotice, forceTemplate = false): Promise<void> {
  const template = cfg.template(n.event);
  let result: WhatsAppStatus;
  try {
    let messageId: string | undefined;
    let via: 'text' | 'template' = cfg.useTemplates || forceTemplate ? 'template' : 'text';
    if (cfg.useTemplates || forceTemplate) {
      messageId = await post(templatePayload(n, template));
    } else {
      try {
        messageId = await post(textPayload(n));
      } catch (err) {
        if (!(err instanceof WhatsAppError) || err.code !== OUTSIDE_24H) throw err;
        if (!template) throw new WhatsAppError(NOT_IN_WINDOW, OUTSIDE_24H);
        messageId = await post(templatePayload(n, template)); // allowed any time
        via = 'template';
      }
    }
    result = { event: n.event, status: 'sent', at: nowIso(), via, ...(messageId ? { messageId } : {}) };
    console.log(`[whatsapp] ${n.event} sent as ${via} (${cfg.mode} number) for ${n.id} to ${masked(n.to)}`);
  } catch (err) {
    const error = (err as Error).message.slice(0, 300);
    result = { event: n.event, status: 'failed', at: nowIso(), error };
    console.warn(`[whatsapp] ${n.event} for ${n.id} to ${masked(n.to)} failed: ${error}`);
  }
  await transact((db) => {
    const target = targetOf(db, n.kind, n.id);
    if (target) target.whatsapp = result;
  }).catch((err) => console.warn(`[whatsapp] could not save the result for ${n.id}: ${(err as Error).message}`));
}

/** Sends the messages after the booking / request is saved. Never throws; failures are logged and stored. */
export async function sendBookingNotices(notices: (WhatsAppNotice | null | undefined)[]): Promise<void> {
  for (const n of notices) if (n) await sendOne(n);
}

// ---------- delivery updates (webhook) ----------
// WhatsApp accepts a message first and reports what happened later, through the webhook
// (object "whatsapp_business_account", field "messages"). A text outside the 24-hour window is
// accepted and then fails with code 131047 here, not when sending.

type StatusUpdate = {
  id: string;
  status: 'sent' | 'delivered' | 'read' | 'failed' | string;
  recipient_id?: string;
  errors?: { code?: number; title?: string; message?: string; error_data?: { details?: string } }[];
};
const RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3 };

function describeError(e?: NonNullable<StatusUpdate['errors']>[number]): string {
  if (!e) return 'Not delivered';
  if (e.code === OUTSIDE_24H) return NOT_IN_WINDOW;
  const detail = e.error_data?.details || e.message || e.title || 'Not delivered';
  return `Not delivered: ${detail}${e.code ? ` (code ${e.code})` : ''}`.slice(0, 300);
}

/** Handles the delivery statuses in one webhook "messages" change (customer messages: chatbot/whatsappMenu.ts). */
export async function handleWhatsAppStatuses(value: any): Promise<void> {
  const statuses: StatusUpdate[] = value?.statuses ?? [];
  if (!statuses.length) return;
  const retry: WhatsAppNotice[] = [];
  await transact((db) => {
    for (const s of statuses) {
      const booking = db.bookings.find((x) => x.whatsapp?.messageId === s.id);
      const request = booking ? undefined : db.requests.find((x) => x.whatsapp?.messageId === s.id);
      const b: { id: string; whatsapp?: WhatsAppStatus } | undefined = booking ?? request;
      if (!b?.whatsapp) {
        console.log(`[whatsapp] status ${s.status} for a message not linked to a booking`);
        continue;
      }
      const w = b.whatsapp;
      if (s.status === 'failed') {
        const err = s.errors?.[0];
        // A text refused by the 24-hour rule: send the approved template instead, if there is one.
        if (err?.code === OUTSIDE_24H && w.via === 'text' && cfg.template(w.event)) {
          const n = booking ? bookingNotice(db, booking, w.event as BookingEvent) : requestNotice(db, request!);
          if (n) retry.push(n);
        }
        b.whatsapp = { ...w, status: 'failed', at: nowIso(), error: describeError(err) };
        console.warn(`[whatsapp] ${w.event} for ${b.id} failed after sending: ${b.whatsapp.error}`);
      } else if ((RANK[s.status] ?? 0) > (RANK[w.status] ?? 0) && w.status !== 'failed') {
        b.whatsapp = { ...w, status: s.status as 'delivered' | 'read', at: nowIso() };
        console.log(`[whatsapp] ${w.event} for ${b.id}: ${s.status}`);
      }
    }
  });
  for (const n of retry) await sendOne(n, true);
}
