import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { safeEqual } from '@/lib/crypto';
import { connectDB } from '@/lib/db';
import { env } from '@/lib/env';
import { processLeadgenPing } from '@/services/leads';
import { handleWhatsAppStatuses } from '@/chatbot/whatsapp';
import { handleWhatsAppMessages } from '@/chatbot/whatsappMenu';

export const dynamic = 'force-dynamic';

// Meta's subscription handshake
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  if (q.get('hub.mode') === 'subscribe' && safeEqual(q.get('hub.verify_token') || '', env.webhookVerifyToken)) {
    return new NextResponse(q.get('hub.challenge') || '', { status: 200 });
  }
  return new NextResponse('Forbidden', { status: 403 });
}

// Leadgen pings: { object: "page", entry: [{ changes: [{ field: "leadgen", value: {...} }] }] }
// WhatsApp:      { object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { statuses | messages } }] }] }
export async function POST(req: NextRequest) {
  const raw = await req.text();
  const signature = req.headers.get('x-hub-signature-256') || '';
  const expected = 'sha256=' + crypto.createHmac('sha256', env.appSecret).update(raw).digest('hex');
  if (!safeEqual(signature, expected)) {
    console.warn('[webhook] rejected: invalid signature');
    return new NextResponse('Invalid signature', { status: 401 });
  }

  let payload: any;
  try {
    payload = JSON.parse(raw);
  } catch {
    return new NextResponse('Bad JSON', { status: 400 });
  }

  if (payload.object === 'whatsapp_business_account') {
    const changes = (payload.entry ?? []).flatMap((e: any) => e.changes ?? []).filter((c: any) => c.field === 'messages');
    await connectDB();
    // Delivery statuses and customer messages (self-service menu); handled in the background so Meta gets a quick answer.
    void Promise.allSettled(changes.flatMap((c: any) => [handleWhatsAppStatuses(c.value), handleWhatsAppMessages(c.value)])).then((rs) =>
      rs.forEach((r) => r.status === 'rejected' && console.error('[whatsapp] webhook handling failed', r.reason)),
    );
    return NextResponse.json({ received: changes.length });
  }

  const pings: any[] = [];
  if (payload.object === 'page') {
    for (const entry of payload.entry ?? []) {
      for (const change of entry.changes ?? []) {
        if (change.field === 'leadgen' && change.value?.leadgen_id) pings.push(change.value);
      }
    }
  }

  console.log(`[webhook] received ${pings.length} lead(s): ${pings.map((p) => `${p.leadgen_id} (page ${p.page_id})`).join(', ') || payload.object}`);
  if (pings.length) {
    await connectDB();
    // Answer Meta quickly; fetch lead details in the background. Failures are retried by /api/leads/sync.
    void Promise.allSettled(pings.map((p) => processLeadgenPing(p))).then((rs) =>
      rs.forEach((r) => r.status === 'rejected' && console.error('[webhook] lead save failed', r.reason)),
    );
  }
  return NextResponse.json({ received: pings.length });
}
