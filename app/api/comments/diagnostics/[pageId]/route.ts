import { NextResponse } from 'next/server';
import { route } from '@/lib/http';
import { diagnosePage } from '@/services/comments';

export const dynamic = 'force-dynamic';

// Webhook subscription, token permissions and the latest comments Meta lets us read, for one Page.
export const GET = route<{ params: { pageId: string } }>(async (_req, { params }) =>
  NextResponse.json(await diagnosePage(params.pageId)),
);
