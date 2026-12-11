import { NextResponse } from 'next/server';
import { readJson, route } from '@/lib/http';
import { updateSettings } from '@/services/comments/admin';

export const dynamic = 'force-dynamic';

// PATCH { mode?: "off" | "shadow" | "suggest" | "auto", maxPerHour?, holdingReply?, hideSpam? }
export const PATCH = route<{ params: { pageId: string } }>(async (req, { params }) =>
  NextResponse.json(await updateSettings(params.pageId, await readJson(req))),
);
