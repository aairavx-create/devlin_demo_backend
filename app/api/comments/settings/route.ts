import { NextResponse } from 'next/server';
import { route } from '@/lib/http';
import { listSettings } from '@/services/comments/admin';

export const dynamic = 'force-dynamic';

// Bot settings for every connected Page (Pages without a row show the default: shadow).
export const GET = route(async () => NextResponse.json({ pages: await listSettings() }));
