import { NextResponse } from 'next/server';
import { HttpError, readJson, route } from '@/lib/http';
import { markDone } from '@/services/comments/admin';

export const dynamic = 'force-dynamic';

// PATCH { status: "done" }: handled outside the bot (e.g. answered by phone or in Business Suite).
export const PATCH = route<{ params: { id: string } }>(async (req, { params }) => {
  const { status } = await readJson<{ status?: string }>(req);
  if (status !== 'done') throw new HttpError(400, 'Only status "done" can be set');
  return NextResponse.json(await markDone(params.id));
});
