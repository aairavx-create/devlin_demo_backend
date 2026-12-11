import { NextResponse } from 'next/server';
import { HttpError, readJson, route } from '@/lib/http';
import { setPageExcluded } from '@/services/pages';

export const dynamic = 'force-dynamic';

// POST { excluded: true } removes the Page from Devlin (kept for lead history); { excluded: false } restores it.
export const POST = route<{ params: { pageId: string } }>(async (req, { params }) => {
  const { excluded } = await readJson<{ excluded?: boolean }>(req);
  if (typeof excluded !== 'boolean') throw new HttpError(400, 'excluded must be true or false');
  return NextResponse.json(await setPageExcluded(params.pageId, excluded));
});
