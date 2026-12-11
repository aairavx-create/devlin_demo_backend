import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { safeEqual } from '@/lib/crypto';
import { connectDB } from '@/lib/db';
import { env } from '@/lib/env';
import { processLeadgenPing } from '@/services/leads';
import { handleWhatsAppStatuses } from '@/chatbot/whatsapp';
import { handleWhatsAppMessages } from '@/chatbot/whatsappMenu';
import { handleCommentChange } from '@/services/comments';

export const dynamic = 'force-dynamic';

// Meta's subscription handshake
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  if (q.get('hub.mode') === 'subscribe' && safeEqual(q.get('hub.verify_token') || '', env.webhookVerifyToken)) {
    return new NextResponse(q.get('hub.challenge') || '', { status: 200 });
  }
  return new NextResponse('Forbidden', { status: 403 });
}

/** Comments on Page posts: { object: "page", entry: [{ id, changes: [{ field: "feed", value: { item: "comment", ... } }] }] } */
function commentEvents(payload: any): { pageId: string; value: any }[] {
  if (payload.object !== 'page') return [];
  return (payload.entry ?? []).flatMap((e: any) =>
    (e.changes ?? [])
      .filter((c: any) => c.field === 'feed' && c.value?.item === 'comment')
      .map((c: any) => ({ pageId: String(e.id), value: c.value })),
  );
}

// Leadgen pings:{ object: "page", entry: [{ changes: [{ field: "leadgen", value: {...} }] }] }
// WhatsApp:      { object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { statuses | messages } }] }] }
export async function POST(req: NextRequest) {
  const raw = await req.text();
  const signature = req.headers.get('x-hub-signature-256') || '';
  // META_PREVIOUS_APP_SECRETS (comma separated) keeps webhooks from a previous Meta app working while moving
  // to a new one (e.g. a WhatsApp account still linked to the old app). Remove it once the move is done.
  const secrets = [env.appSecret, ...(process.env.META_PREVIOUS_APP_SECRETS ?? '').split(',').map((x) => x.trim()).filter(Boolean)];
  const valid = secrets.some((secret) =>
    safeEqual(signature, 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex')),
  );
  if (!valid) {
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

  const comments = commentEvents(payload);
  if (comments.length) {
    console.log(`[webhook] received ${comments.length} comment event(s)`);
    await connectDB();
    // Answer Meta at once; save, decide and reply in the background. The catch-up job retries failures.
    void Promise.allSettled(comments.map((x) => handleCommentChange(x.pageId, x.value))).then((rs) =>
      rs.forEach((r) => r.status === 'rejected' && console.error('[comments] webhook handling failed', r.reason)),
    );
    if (!pings.length) return NextResponse.json({ received: comments.length });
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
