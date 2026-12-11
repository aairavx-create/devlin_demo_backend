/** Staff dashboard side of the comment bot: lists, FAQ editor and per-Page settings. */
import { sql } from '@/lib/db';
import { HttpError } from '@/lib/http';
import { getSettings, type BotMode, type BotSettings, type CommentRow } from './index';
import type { Faq } from './rules';

const VIEWS = {
  needs_reply: ['suggested', 'escalated', 'failed', 'shadow'],
  bot: ['replied', 'shadow'],
} as const;
const MODES: BotMode[] = ['off', 'shadow', 'suggest', 'auto'];

export async function listComments(view: string, pageId: string | null, limit: number) {
  const statuses = VIEWS[view as keyof typeof VIEWS];
  const rows = await sql<CommentRow[]>`
    select * from devlin.fb_comments
    where true
      ${statuses ? sql`and status in ${sql(statuses as unknown as string[])}` : sql``}
      ${pageId && pageId !== 'all' ? sql`and page_id = ${pageId}` : sql``}
    order by received_at desc
    limit ${limit}`;
  const [counts] = await sql<{ needsReply: number; replied: number; total: number }[]>`
    select count(*) filter (where status in ('suggested', 'escalated', 'failed', 'shadow'))::int as needs_reply,
           count(*) filter (where status = 'replied')::int as replied,
           count(*)::int as total
    from devlin.fb_comments where received_at > now() - interval '7 days'`;
  return { comments: rows, last7Days: counts };
}

export async function getComment(commentId: string) {
  const [c] = await sql<CommentRow[]>`select * from devlin.fb_comments where comment_id = ${commentId}`;
  if (!c) throw new HttpError(404, 'Comment not found');
  return c;
}

export async function markDone(commentId: string) {
  await getComment(commentId);
  await sql`update devlin.fb_comments set status = 'done' where comment_id = ${commentId}`;
  return { ok: true };
}

// ---------------- FAQs ----------------

type FaqInput = Partial<Pick<Faq, 'question' | 'keywords' | 'answer' | 'autoReply' | 'active'>>;

function cleanFaq(b: FaqInput, partial: boolean) {
  const out: Record<string, unknown> = {};
  if (b.question !== undefined) out.question = String(b.question).trim();
  if (b.answer !== undefined) out.answer = String(b.answer).trim();
  if (b.keywords !== undefined) {
    const list = Array.isArray(b.keywords) ? b.keywords : String(b.keywords).split(',');
    out.keywords = list.map((k) => String(k).trim().toLowerCase()).filter(Boolean);
  }
  if (b.autoReply !== undefined) out.autoReply = Boolean(b.autoReply);
  if (b.active !== undefined) out.active = Boolean(b.active);
  if (!partial && (!out.question || !out.answer)) throw new HttpError(400, 'question and answer are required');
  if (out.question === '' || out.answer === '') throw new HttpError(400, 'question and answer cannot be empty');
  if (out.answer && String(out.answer).length > 2000) throw new HttpError(400, 'answer is too long');
  return out;
}

export const listFaqs = () => sql<Faq[]>`select * from devlin.faqs order by id`;

export async function createFaq(b: FaqInput) {
  const v = cleanFaq(b, false);
  const [faq] = await sql<Faq[]>`
    insert into devlin.faqs (question, keywords, answer, auto_reply, active)
    values (${v.question as string}, ${(v.keywords as string[]) ?? []}, ${v.answer as string},
            ${(v.autoReply as boolean) ?? true}, ${(v.active as boolean) ?? true})
    returning *`;
  return faq;
}

export async function updateFaq(id: number, b: FaqInput) {
  const v = cleanFaq(b, true);
  if (!Object.keys(v).length) throw new HttpError(400, 'Nothing to update');
  const [faq] = await sql<Faq[]>`
    update devlin.faqs set ${sql({ ...v, updatedAt: new Date() } as Record<string, any>)} where id = ${id} returning *`;
  if (!faq) throw new HttpError(404, 'FAQ not found');
  return faq;
}

export async function deleteFaq(id: number) {
  const [faq] = await sql`delete from devlin.faqs where id = ${id} returning id`;
  if (!faq) throw new HttpError(404, 'FAQ not found');
  return { ok: true };
}

// ---------------- Settings ----------------

export async function listSettings() {
  const pages = await sql<{ pageId: string; name: string | null }[]>`
    select page_id, name from devlin.pages where active and has_token and not excluded order by name`;
  return Promise.all(pages.map(async (p) => ({ ...(await getSettings(p.pageId)), name: p.name })));
}

export async function updateSettings(pageId: string, b: Partial<BotSettings>) {
  const current = await getSettings(pageId);
  if (b.mode !== undefined && !MODES.includes(b.mode)) throw new HttpError(400, `mode must be one of ${MODES.join(', ')}`);
  const max = b.maxPerHour === undefined ? current.maxPerHour : Number(b.maxPerHour);
  if (!Number.isInteger(max) || max < 0 || max > 1000) throw new HttpError(400, 'maxPerHour must be 0 to 1000');
  const next = {
    mode: b.mode ?? current.mode,
    maxPerHour: max,
    holdingReply: b.holdingReply === undefined ? current.holdingReply : Boolean(b.holdingReply),
    hideSpam: b.hideSpam === undefined ? current.hideSpam : Boolean(b.hideSpam),
  };
  await sql`
    insert into devlin.comment_bot_settings (page_id, mode, max_per_hour, holding_reply, hide_spam, updated_at)
    values (${pageId}, ${next.mode}, ${next.maxPerHour}, ${next.holdingReply}, ${next.hideSpam}, now())
    on conflict (page_id) do update set
      mode = excluded.mode, max_per_hour = excluded.max_per_hour, holding_reply = excluded.holding_reply,
      hide_spam = excluded.hide_spam, updated_at = now()`;
  console.log(`[comments] settings for page ${pageId}: ${JSON.stringify(next)}`);
  return { pageId, ...next };
}
