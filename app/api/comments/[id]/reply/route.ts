import { NextResponse } from 'next/server';
import { HttpError, readJson, route } from '@/lib/http';
import { getComment } from '@/services/comments/admin';
import { deleteReply, postReply } from '@/services/comments';

export const dynamic = 'force-dynamic';
type Ctx = { params: { id: string } };

// POST { text }: staff send the suggested reply, or their own text, as the Page.
export const POST = route<Ctx>(async (req, { params }) => {
  const { text } = await readJson<{ text?: string }>(req);
  const reply = text?.trim();
  if (!reply) throw new HttpError(400, 'text is required');
  if (reply.length > 2000) throw new HttpError(400, 'text is too long');
  const c = await getComment(params.id);
  if (c.replyId && c.status === 'replied') throw new HttpError(409, 'This comment already has a reply');
  await postReply(c, reply, null);
  return NextResponse.json(await getComment(params.id));
});

// DELETE: removes the reply from Facebook (e.g. a wrong bot reply).
export const DELETE = route<Ctx>(async (_req, { params }) => {
  const c = await getComment(params.id);
  if (!c.replyId) throw new HttpError(404, 'No reply to delete');
  await deleteReply(c);
  return NextResponse.json(await getComment(params.id));
});
