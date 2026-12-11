import { NextResponse } from 'next/server';
import { HttpError, readJson, route } from '@/lib/http';
import { deleteFaq, updateFaq } from '@/services/comments/admin';

export const dynamic = 'force-dynamic';
type Ctx = { params: { id: string } };

const faqId = (raw: string) => {
  const id = Number(raw);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(400, 'Invalid FAQ id');
  return id;
};

export const PATCH = route<Ctx>(async (req, { params }) =>
  NextResponse.json(await updateFaq(faqId(params.id), await readJson(req))),
);

export const DELETE = route<Ctx>(async (_req, { params }) => NextResponse.json(await deleteFaq(faqId(params.id))));
