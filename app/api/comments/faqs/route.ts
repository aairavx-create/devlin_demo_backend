import { NextResponse } from 'next/server';
import { readJson, route } from '@/lib/http';
import { createFaq, listFaqs } from '@/services/comments/admin';

export const dynamic = 'force-dynamic';

export const GET = route(async () => NextResponse.json({ faqs: await listFaqs() }));

// POST { question, keywords: string[] | "a, b", answer, autoReply?, active? }
export const POST = route(async (req) => NextResponse.json(await createFaq(await readJson(req)), { status: 201 }));
