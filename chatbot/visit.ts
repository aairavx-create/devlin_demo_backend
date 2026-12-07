/**
 * "Your visit" page (server only): the link in WhatsApp booking messages, and what the page can do.
 *
 * Each booking has an unguessable link, e.g. https://devlin.aairavx.com/visit/BK-1023-3f9a0c1d2e4b5a6c7d8e
 * The part after the reference is an HMAC of the reference (VISIT_LINK_SECRET, or TOKEN_ENCRYPTION_KEY
 * when that isn't set), so changing the number in the link doesn't open someone else's visit.
 * Nothing is stored: the signature is checked on every request. Changing the secret breaks old links.
 *
 * The page (GET/POST /api/widget/visit/<token>) shows the visit and lets the customer reschedule or
 * cancel, with the same rules as the WhatsApp menu: not within CONFIG.whatsappChangeCutoffHours of
 * the visit, only to a free slot, checked and saved in one locked transaction.
 */
import crypto from 'crypto';
import { CONFIG } from './config';
import { fmtDate, fmtTime, slotStartMs } from './dates';
import { datesWithFreeSlots, findSlot, freeSlots, isFree, transact } from './store';
import { bookingNotice, sendBookingNotices, type WhatsAppNotice } from './whatsapp';
import type { Booking, DB, Slot } from './types';

// ---------- links ----------
function secret(): string {
  const s = process.env.VISIT_LINK_SECRET?.trim() || process.env.TOKEN_ENCRYPTION_KEY?.trim();
  if (!s) throw new Error('Set VISIT_LINK_SECRET (or TOKEN_ENCRYPTION_KEY) to make visit links');
  return s;
}
const sign = (ref: string) => crypto.createHmac('sha256', secret()).update(`visit:${ref}`).digest('hex').slice(0, 20);

/** "BK-1023" → "BK-1023-3f9a0c1d2e4b5a6c7d8e" (the last part of the visit page link). */
export const visitToken = (ref: string) => `${ref}-${sign(ref)}`;
export const visitUrl = (ref: string) => `${CONFIG.websiteUrl}/visit/${visitToken(ref)}`;

/** The booking reference in a link, or null when the link was changed or made up. */
export function refFromToken(token: string): string | null {
  const m = /^(BK-\d{1,9})-([0-9a-f]{20})$/.exec(token);
  if (!m) return null;
  const expected = Buffer.from(sign(m[1]));
  return crypto.timingSafeEqual(expected, Buffer.from(m[2])) ? m[1] : null;
}

// ---------- what the page shows ----------
export type VisitState = 'upcoming' | 'cancelled' | 'past';
export type VisitView = {
  ref: string;
  name: string; // first name
  date: string; // YYYY-MM-DD
  time: string; // HH:MM
  dateLabel: string; // "Tue 22 Dec"
  timeLabel: string;
  address: string;
  state: VisitState;
  /** Upcoming and more than cutoffHours away: the page offers Reschedule and Cancel. */
  canChange: boolean;
  cutoffHours: number;
  /** Days and times it can move to (only when canChange). */
  days: { date: string; label: string; slots: { id: string; time: string; label: string }[] }[];
};

const startMs = (s: Slot) => slotStartMs(s.date, s.time);
const changeable = (s: Slot) => startMs(s) - Date.now() >= CONFIG.whatsappChangeCutoffHours * 3600_000;

function stateOf(b: Booking, s: Slot | undefined): VisitState {
  if (b.status === 'cancelled') return 'cancelled';
  return !s || startMs(s) <= Date.now() ? 'past' : 'upcoming';
}

function viewOf(db: DB, b: Booking): VisitView {
  const s = findSlot(db, b.slot_id);
  const state = stateOf(b, s);
  const canChange = state === 'upcoming' && !!s && changeable(s);
  const days = canChange
    ? datesWithFreeSlots(db)
        .map((date) => ({
          date,
          label: fmtDate(date),
          slots: freeSlots(db, date)
            .filter((x) => x.id !== b.slot_id && changeable(x))
            .map((x) => ({ id: x.id, time: x.time, label: fmtTime(x.time) })),
        }))
        .filter((d) => d.slots.length)
    : [];
  const name = db.customers.find((c) => c.id === b.customer_id)?.name.trim().split(/\s+/)[0] ?? '';
  return {
    ref: b.id,
    name,
    date: s?.date ?? '',
    time: s?.time ?? '',
    dateLabel: s ? fmtDate(s.date) : '',
    timeLabel: s ? fmtTime(s.time) : '',
    address: b.address,
    state,
    canChange,
    cutoffHours: CONFIG.whatsappChangeCutoffHours,
    days,
  };
}

export function visitView(db: DB, ref: string): VisitView | null {
  const b = db.bookings.find((x) => x.id === ref);
  return b ? viewOf(db, b) : null;
}

// ---------- what the page can do ----------
export type VisitAction = { action: 'reschedule'; slotId: string } | { action: 'cancel' };
export type VisitResult = { ok: true; view: VisitView } | { ok: false; error: string; view: VisitView | null };

/** How long after a change on the visit page its WhatsApp message is sent. */
const VISIT_NOTICE_DELAY_MS = 5000;

const TOO_LATE = (h: number) => `Your visit is less than ${h} hours away, so it can't be changed online. Please call us.`;

export async function changeVisit(ref: string, input: VisitAction): Promise<VisitResult> {
  const out = await transact((db): { result: VisitResult; notice: WhatsAppNotice | null } => {
    const b = db.bookings.find((x) => x.id === ref);
    if (!b) return { result: { ok: false, error: 'Visit not found.', view: null }, notice: null };
    const fail = (error: string) => ({ result: { ok: false as const, error, view: viewOf(db, b) }, notice: null });
    const s = findSlot(db, b.slot_id);
    const state = stateOf(b, s);
    if (state === 'cancelled') return fail('This visit has already been cancelled.');
    if (state === 'past') return fail('This visit has already taken place.');
    if (!changeable(s!)) return fail(TOO_LATE(CONFIG.whatsappChangeCutoffHours));

    if (input.action === 'cancel') {
      b.status = 'cancelled';
      console.log(`[visit] ${b.id} cancelled by the customer on the visit page`);
      return { result: { ok: true, view: viewOf(db, b) }, notice: bookingNotice(db, b, 'cancelled') };
    }

    const to = findSlot(db, input.slotId);
    if (!to || to.id === b.slot_id || !isFree(db, to) || !changeable(to)) {
      return fail('Sorry, that time is no longer free. Please pick another.');
    }
    b.slot_id = to.id; // checked free above, inside the same locked transaction
    console.log(`[visit] ${b.id} moved by the customer on the visit page to ${to.date} ${to.time}`);
    return { result: { ok: true, view: viewOf(db, b) }, notice: bookingNotice(db, b, 'rescheduled') };
  });
  // WhatsApp confirmation of the change. Sent a few seconds after it's saved, so the customer sees
  // "Visit moved" on the page before the WhatsApp message arrives (the page's reply can take a
  // couple of seconds on a phone; sending at once made WhatsApp beat the page).
  const notice = out.notice;
  if (notice) setTimeout(() => void sendBookingNotices([notice]), VISIT_NOTICE_DELAY_MS);
  return out.result;
}
