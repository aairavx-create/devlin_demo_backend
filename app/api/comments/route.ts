import { NextResponse } from 'next/server';
import { intParam, route } from '@/lib/http';
import { listComments } from '@/services/comments/admin';

export const dynamic = 'force-dynamic';

// GET ?view=needs_reply (default) | bot | all  &pageId=...  &limit=...
export const GET = route(async (req) => {
  const q = req.nextUrl.searchParams;
  return NextResponse.json(
    await listComments(q.get('view') || 'needs_reply', q.get('pageId'), intParam(q.get('limit'), 100, 1, 500)),
  );
});
