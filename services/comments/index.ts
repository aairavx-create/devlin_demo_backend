/**
 * Facebook comment bot. Comments arrive by webhook (field "feed") or the catch-up job, are saved once,
 * sorted (rules first, optional AI), and then, depending on the Page's mode:
 *   off     -> nothing
 *   shadow  -> decide and log only (default for a Page with no settings row)
 *   suggest -> staff see the suggested reply in the dashboard and send it
 *   auto    -> thank-you comments and confident FAQ matches get a reply as the Page
 * Complaints and unknown questions always go to staff. Only approved text is ever posted.
 */
import { sql } from '@/lib/db';
import { graph, GraphError, type Paged } from '@/lib/graph';
import { getConnectedPages, getPageWithToken } from '@/services/pages';
import { classifyByRules, type Decision, type Faq } from './rules';
import { classifyWithAI } from './ai';
import { fillName, HOLDING_REPLY, pickThankYou } from './templates';
import { alertStaff } from './alerts';

export type BotMode = 'off' | 'shadow' | 'suggest' | 'auto';
export type BotSettings = { pageId: string; mode: BotMode; maxPerHour: number; holdingReply: boolean; hideSpam: boolean };
export type CommentRow = {
  commentId: string;
  pageId: string;
  postId: string;
  parentId: string | null;
  fromId: string | null;
  fromName: string | null;
  message: string | null;
  createdTime: Date | null;
  intent: string | null;
  faqId: number | null;
  confidence: number | null;
  status: string;
  replyText: string | null;
  replyId: string | null;
  templateId: number | null;
  error: string | null;
  attempts: number;
  receivedAt: Date;
  repliedAt: Date | null;
};
export type IncomingComment = {
  pageId: string;
  commentId: string;
  postId: string;
  parentId?: string | null;
  fromId?: string | null;
  fromName?: string | null;
  message?: string | null;
  createdTime: Date;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const AUTO_CONFIDENCE = 0.85;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const delayMs = () => Math.max(0, Number(process.env.REPLY_DELAY_SECONDS) || 0) * 1000;

export async function getSettings(pageId: string): Promise<BotSettings> {
  const [s] = await sql<BotSettings[]>`
    select page_id, mode, max_per_hour, holding_reply, hide_spam
    from devlin.comment_bot_settings where page_id = ${pageId}`;
  return s ?? { pageId, mode: 'shadow', maxPerHour: 60, holdingReply: false, hideSpam: false };
}

/** One webhook change with field "feed" and item "comment". */
export async function handleCommentChange(pageId: string, v: any) {
  if (!v?.comment_id) return;
  if (v.verb === 'add') {
    return saveAndHandle({
      pageId,
      commentId: v.comment_id,
      postId: v.post_id,
      parentId: v.parent_id,
      fromId: v.from?.id,
      fromName: v.from?.name,
      message: v.message,
      createdTime: new Date((Number(v.created_time) || Date.now() / 1000) * 1000),
    });
  }
  if (v.verb === 'edited') {
    await sql`update devlin.fb_comments set message = ${v.message ?? ''} where comment_id = ${v.comment_id}`;
  } else if (v.verb === 'remove') {
    await sql`update devlin.fb_comments set status = 'deleted' where comment_id = ${v.comment_id}`;
  }
}

/** Saves a comment once (webhook or catch-up job). A comment saved before is ignored. */
export async function saveAndHandle(c: IncomingComment) {
  const [row] = await sql`
    insert into devlin.fb_comments
      (comment_id, page_id, post_id, parent_id, from_id, from_name, message, created_time)
    values (${c.commentId}, ${c.pageId}, ${c.postId}, ${c.parentId ?? null}, ${c.fromId ?? null},
            ${c.fromName ?? null}, ${c.message ?? ''}, ${c.createdTime})
    on conflict (comment_id) do nothing
    returning comment_id`;
  if (row) await handleComment(c.commentId);
}

export async function handleComment(commentId: string) {
  const [c] = await sql<CommentRow[]>`select * from devlin.fb_comments where comment_id = ${commentId}`;
  if (!c) return;
  const s = await getSettings(c.pageId);
  const set = (status: string, extra: Record<string, unknown> = {}) =>
    sql`update devlin.fb_comments set ${sql({ status, ...extra } as Record<string, any>)} where comment_id = ${commentId}`;

  // 1. Never answer: our own replies (this also stops loops), old comments, a switched-off bot.
  if (c.fromId && c.fromId === c.pageId) return set('skipped', { error: 'own comment' });
  // Meta can hide the author (app in development / standard access), so also recognise our own replies by id.
  const [ours] = await sql`select 1 from devlin.fb_comments where reply_id = ${commentId} limit 1`;
  if (ours) return set('skipped', { error: 'own reply' });
  if (c.createdTime && Date.now() - new Date(c.createdTime).getTime() > DAY_MS) {
    return set('skipped', { error: 'older than 24 hours' });
  }
  if (s.mode === 'off') return set('skipped', { error: 'bot is off' });
  const [pg] = await sql<{ excluded: boolean }[]>`select excluded from devlin.pages where page_id = ${c.pageId}`;
  if (pg?.excluded) return set('skipped', { error: 'page removed from Devlin' });

  // 2. Decide: rules first, AI only when the rules are unsure.
  const faqs = await sql<Faq[]>`select * from devlin.faqs where active order by id`;
  let d: Decision | null = classifyByRules(c.message, faqs);
  if (!d || d.confidence < AUTO_CONFIDENCE) d = (await classifyWithAI(c.message, faqs)) ?? d;
  const decision: Decision = d ?? { intent: 'other', confidence: 0, source: 'rules' };
  await set('received', { intent: decision.intent, faqId: decision.faqId ?? null, confidence: decision.confidence });

  // 3. Choose the reply text. Only approved text is ever used.
  const topLevel = !c.parentId || c.parentId === c.postId;
  const faq = faqs.find((f) => f.id === decision.faqId);
  let text: string | null = null;
  let templateId: number | null = null;
  let auto = false;
  if (decision.intent === 'appreciation') {
    const t = await pickThankYou(c.postId);
    text = fillName(t.text, c.fromName);
    templateId = t.templateId;
    auto = true;
  } else if (decision.intent === 'faq' && faq) {
    text = faq.answer;
    auto = faq.autoReply && decision.confidence >= AUTO_CONFIDENCE;
  } else if (decision.intent === 'spam') {
    if (s.hideSpam && s.mode === 'auto') {
      await hideComment(c).catch((err) => console.warn(`[comments] could not hide ${commentId}: ${err.message}`));
    }
    return set('skipped', { error: 'spam' });
  }

  // 4. Act according to the Page's mode.
  if (s.mode === 'shadow') {
    console.log(`[comments] shadow ${commentId}: ${decision.intent} (${decision.confidence}) via ${decision.source}`);
    return set('shadow', { replyText: text });
  }
  const held = text && auto && topLevel && s.mode === 'auto' ? await limitReason(c, s, decision) : 'not auto';
  if (text && held === null) {
    if (delayMs()) await sleep(delayMs());
    return postReply(c, text, templateId);
  }
  // staff send it from the dashboard; keep the reason it was held back
  if (text) return set('suggested', { replyText: text, error: held === 'not auto' ? null : held });
  await set('escalated');
  if (decision.intent === 'complaint' || decision.intent === 'question') await alertStaff(c, decision.intent);
  if (decision.intent === 'question' && s.holdingReply && s.mode === 'auto' && topLevel) {
    await postReply(c, HOLDING_REPLY, null, 'escalated').catch(() => undefined);
  }
}

/**
 * Why an automatic reply should be held back, or null to send it.
 * Page hourly cap; per person per post: at most 5 bot replies, the same FAQ answer only once,
 * and one thank-you per 10 minutes.
 */
async function limitReason(c: CommentRow, s: BotSettings, d: Decision): Promise<string | null> {
  const [r] = await sql<{ lastHour: number; samePerson: number; sameFaq: number; recentThanks: number }[]>`
    select count(*) filter (where replied_at > now() - interval '1 hour')::int as last_hour,
           count(*) filter (where post_id = ${c.postId} and from_id = ${c.fromId})::int as same_person,
           count(*) filter (where post_id = ${c.postId} and from_id = ${c.fromId}
                            and faq_id is not distinct from ${d.faqId ?? null} and intent = 'faq')::int as same_faq,
           count(*) filter (where post_id = ${c.postId} and from_id = ${c.fromId} and intent = 'appreciation'
                            and replied_at > now() - interval '10 minutes')::int as recent_thanks
    from devlin.fb_comments
    where page_id = ${c.pageId} and reply_id is not null and comment_id <> ${c.commentId}`;
  if (r.lastHour >= s.maxPerHour) {
    console.warn(`[comments] hourly limit (${s.maxPerHour}) reached for page ${c.pageId}`);
    return `hourly limit of ${s.maxPerHour} replies reached`;
  }
  if (!c.fromId) return null;
  let why: string | null = null;
  if (r.samePerson >= 5) why = 'already replied 5 times to this person on this post';
  else if (d.intent === 'faq' && r.sameFaq > 0) why = 'this person already got this answer on this post';
  else if (d.intent === 'appreciation' && r.recentThanks > 0) why = 'already thanked this person on this post in the last 10 minutes';
  if (why) console.log(`[comments] held ${c.commentId}: ${why}`);
  return why;
}

/** Posts a reply under the comment as the Page. Also used by the dashboard's Send button. */
export async function postReply(c: CommentRow, text: string, templateId: number | null, status = 'replied') {
  try {
    const { token } = await getPageWithToken(c.pageId);
    const res = await graph<{ id: string }>(`${c.commentId}/comments`, { method: 'POST', token, params: { message: text } });
    await sql`
      update devlin.fb_comments
      set status = ${status}, reply_id = ${res.id}, reply_text = ${text}, template_id = ${templateId},
          replied_at = now(), error = null
      where comment_id = ${c.commentId}`;
    console.log(`[comments] replied to ${c.commentId}`);
  } catch (err: any) {
    await sql`
      update devlin.fb_comments
      set status = 'failed', reply_text = ${text}, error = ${String(err?.message ?? err).slice(0, 500)},
          attempts = attempts + 1
      where comment_id = ${c.commentId}`;
    if (err instanceof GraphError && err.details?.code === 190) await alertStaff(c, 'token');
    throw err;
  }
}

async function hideComment(c: CommentRow) {
  const { token } = await getPageWithToken(c.pageId);
  await graph(c.commentId, { method: 'POST', token, params: { is_hidden: true } });
}

/** Removes a reply from Facebook (e.g. a wrong bot reply). */
export async function deleteReply(c: CommentRow) {
  if (!c.replyId) return;
  const { token } = await getPageWithToken(c.pageId);
  await graph(c.replyId, { method: 'DELETE', token });
  await sql`update devlin.fb_comments set status = 'reply_deleted', reply_id = null where comment_id = ${c.commentId}`;
}

// ---------------- Fast poll ----------------
// Until the Meta app has Advanced Access and is Live, Meta only sends comment webhooks for people with a
// role on the app. This poll gets everyone else's comments within ~COMMENTS_POLL_SECONDS, for Pages in
// suggest or auto mode, with ONE Graph call per Page per run (comments are expanded inside the feed call)
// to stay well inside Meta's per-Page rate limits.

const RATE_LIMIT_CODES = new Set([4, 17, 32, 613, 80001]);
const pollBackoff = new Map<string, number>(); // pageId -> time the Page may be polled again

export async function pollComments() {
  const live = await sql<{ pageId: string }[]>`
    select s.page_id from devlin.comment_bot_settings s
    join devlin.pages p on p.page_id = s.page_id
    where s.mode in ('suggest', 'auto') and p.active and p.has_token and not p.excluded`;
  const since = Date.now() - 2 * 60 * 60 * 1000; // comments from the last 2 hours
  let found = 0;
  for (const { pageId } of live) {
    if ((pollBackoff.get(pageId) ?? 0) > Date.now()) continue;
    try {
      const { token } = await getPageWithToken(pageId);
      const feed = await graph<Paged<any>>(`${pageId}/feed`, {
        token,
        params: {
          limit: 10,
          fields:
            'id,updated_time,comments.filter(stream).order(reverse_chronological).limit(15)' +
            '{id,message,created_time,from{id,name},parent{id}}',
        },
      });
      for (const post of feed.data ?? []) {
        if (!post.updated_time || Date.parse(post.updated_time) < since) continue;
        for (const cm of post.comments?.data ?? []) {
          if (Date.parse(cm.created_time) < since) continue;
          const [seen] = await sql`select 1 from devlin.fb_comments where comment_id = ${cm.id}`;
          if (seen) continue;
          found++;
          await saveAndHandle({
            pageId,
            commentId: cm.id,
            postId: post.id,
            parentId: cm.parent?.id ?? post.id,
            fromId: cm.from?.id,
            fromName: cm.from?.name,
            message: cm.message,
            createdTime: new Date(cm.created_time),
          }).catch((err) => console.warn(`[comments] poll ${cm.id} failed: ${err.message}`));
        }
      }
    } catch (err: any) {
      if (err instanceof GraphError && RATE_LIMIT_CODES.has(err.details?.code ?? -1)) {
        pollBackoff.set(pageId, Date.now() + 15 * 60_000);
        console.warn(`[comments] Meta rate limit for page ${pageId}; polling paused 15 min (${err.message})`);
      } else {
        console.warn(`[comments] poll for page ${pageId} failed: ${err.message}`);
      }
    }
  }
  if (found) console.log(`[comments] poll found ${found} new comment(s)`);
  return found;
}

/**
 * Catch-up job: saves comments the webhook missed, then retries comments left half-way by a restart and
 * failed replies (at most 3 tries). A post's updated_time moves when someone comments, so this checks
 * every recent-activity post however old the post itself is. Returns how many comments were new or retried.
 */
export async function catchUpComments() {
  const since = Date.now() - 2 * DAY_MS;
  let found = 0;
  for (const { page, token } of await getConnectedPages()) {
    try {
      const posts = await graph<Paged<{ id: string; updated_time?: string }>>(`${page.pageId}/feed`, {
        token,
        params: { fields: 'id,updated_time', limit: 50 },
      });
      const active = (posts.data ?? []).filter((p) => p.updated_time && Date.parse(p.updated_time) > since);
      for (const p of active) {
        const list = await graph<Paged<any>>(`${p.id}/comments`, {
          token,
          params: {
            filter: 'stream',
            order: 'reverse_chronological',
            limit: 50,
            fields: 'id,message,created_time,from{id,name},parent{id}',
          },
        });
        for (const cm of list.data ?? []) {
          if (Date.parse(cm.created_time) < since) continue;
          const [seen] = await sql`select 1 from devlin.fb_comments where comment_id = ${cm.id}`;
          if (seen) continue;
          found++;
          await saveAndHandle({
            pageId: page.pageId,
            commentId: cm.id,
            postId: p.id,
            parentId: cm.parent?.id ?? p.id,
            fromId: cm.from?.id,
            fromName: cm.from?.name,
            message: cm.message,
            createdTime: new Date(cm.created_time),
          }).catch((err) => console.warn(`[comments] catch-up ${cm.id} failed: ${err.message}`));
        }
      }
    } catch (err: any) {
      console.warn(`[comments] catch-up for page ${page.name ?? page.pageId} failed: ${err.message}`);
    }
  }
  if (found) console.log(`[comments] catch-up found ${found} comment(s) the webhook missed`);
  const stuck = await sql<{ commentId: string }[]>`
    select comment_id from devlin.fb_comments
    where (status = 'received' and received_at < now() - interval '5 minutes')
       or (status = 'failed' and attempts < 3 and received_at > now() - interval '1 day')`;
  for (const x of stuck) await handleComment(x.commentId).catch(() => undefined);
  return found + stuck.length;
}

/**
 * Health check for one Page: what Meta has subscribed, which permissions the Page token has, and the
 * latest comments Meta lets us read. Used to debug "my comment didn't arrive".
 */
export async function diagnosePage(pageId: string) {
  const { page, token } = await getPageWithToken(pageId);
  const out: Record<string, unknown> = { pageId, name: page.name };
  const attempt = async (key: string, fn: () => Promise<unknown>) => {
    try {
      out[key] = await fn();
    } catch (err: any) {
      out[key] = { error: err.message };
    }
  };
  await attempt('subscribedFields', async () => {
    const r = await graph<{ data: { id: string; subscribed_fields?: string[] }[] }>(`${pageId}/subscribed_apps`, { token });
    return r.data.map((a) => ({ appId: a.id, fields: a.subscribed_fields }));
  });
  await attempt('tokenPermissions', async () => {
    const appToken = `${process.env.META_APP_ID}|${process.env.META_APP_SECRET}`;
    const r = await graph<{ data: { scopes?: string[]; is_valid?: boolean; expires_at?: number } }>('debug_token', {
      params: { input_token: token, access_token: appToken },
    });
    const scopes = r.data.scopes ?? [];
    return {
      valid: r.data.is_valid,
      canReadComments: scopes.includes('pages_read_user_content'),
      canReply: scopes.includes('pages_manage_engagement'),
      scopes,
    };
  });
  await attempt('recentComments', async () => {
    const posts = await graph<Paged<{ id: string; updated_time?: string }>>(`${pageId}/feed`, {
      token,
      params: { fields: 'id,updated_time', limit: 5 },
    });
    const latest = [...(posts.data ?? [])].sort((a, b) => Date.parse(b.updated_time ?? '') - Date.parse(a.updated_time ?? ''))[0];
    if (!latest) return [];
    const list = await graph<Paged<any>>(`${latest.id}/comments`, {
      token,
      params: { filter: 'stream', order: 'reverse_chronological', limit: 5, fields: 'id,message,created_time,from{id,name}' },
    });
    return {
      postId: latest.id,
      postUpdated: latest.updated_time,
      comments: (list.data ?? []).map((c: any) => ({
        id: c.id,
        at: c.created_time,
        from: c.from?.name ?? '(hidden by Meta)',
        message: c.message,
      })),
    };
  });
  const [stored] = await sql<{ n: number }[]>`select count(*)::int as n from devlin.fb_comments where page_id = ${pageId}`;
  out.storedComments = stored.n;
  out.settings = await getSettings(pageId);
  return out;
}
