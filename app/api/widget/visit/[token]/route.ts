/**
 * Public "Your visit" API used by the visit page (/visit/<token> on the website). No API key:
 * the token in the link is signed (see chatbot/visit.ts), so it only opens its own booking.
 *   GET  /api/widget/visit/<token>                                   → the visit
 *   POST /api/widget/visit/<token> { action: 'reschedule', slotId }  → move it to a free slot
 *   POST /api/widget/visit/<token> { action: 'cancel' }              → cancel it
 * A change the rules don't allow returns 409 with { error, view } (view = the visit as it is now).
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/chatbot/store';
import { changeVisit, refFromToken, visitView, type VisitAction } from '@/chatbot/visit';

export const dynamic = 'force-dynamic';

const NOT_VALID = { error: 'This link is not valid. Please check you opened the whole link from your message.' };

// Rough per-IP limit, so the links can't be guessed by brute force (they're 80-bit signed anyway).
const g = globalThis as unknown as { __visitRate?: Map<string, number[]> };
const rate = (g.__visitRate ??= new Map<string, number[]>());
function limited(ip: string, max = 60): boolean {
  const now = Date.now();
  const recent = (rate.get(ip) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  rate.set(ip, recent);
  return recent.length > max;
}
const ipOf = (req: NextRequest) => (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'local';

export async function GET(req: NextRequest, { params }: { params: { token: string } }) {
  if (limited(ipOf(req))) return NextResponse.json({ error: 'Too many requests. Please wait a minute.' }, { status: 429 });
  const ref = refFromToken(params.token);
  const view = ref ? visitView(await getDb(), ref) : null;
  if (!view) return NextResponse.json(NOT_VALID, { status: 404 });
  return NextResponse.json({ view });
}

export async function POST(req: NextRequest, { params }: { params: { token: string } }) {
  if (limited(ipOf(req), 20)) return NextResponse.json({ error: 'Too many requests. Please wait a minute.' }, { status: 429 });
  const ref = refFromToken(params.token);
  if (!ref) return NextResponse.json(NOT_VALID, { status: 404 });
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON.' }, { status: 400 });
  }
  let input: VisitAction;
  if (body.action === 'cancel') input = { action: 'cancel' };
  else if (body.action === 'reschedule' && typeof body.slotId === 'string') input = { action: 'reschedule', slotId: body.slotId.slice(0, 64) };
  else return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });

  const result = await changeVisit(ref, input);
  if (!result.ok) return NextResponse.json({ error: result.error, view: result.view }, { status: result.view ? 409 : 404 });
  return NextResponse.json({ view: result.view });
}
