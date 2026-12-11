/**
 * Sorts a Facebook comment with plain rules and the FAQ keywords. Fast, free and predictable;
 * the AI fallback (ai.ts) only looks at comments these rules are unsure about.
 */
export type Faq = {
  id: number;
  question: string;
  keywords: string[];
  answer: string;
  autoReply: boolean;
  active: boolean;
};
export type Intent = 'appreciation' | 'faq' | 'question' | 'complaint' | 'spam' | 'other';
export type Decision = { intent: Intent; faqId?: number; confidence: number; source: 'rules' | 'ai' };

const words = (list: string[]) => new RegExp(`\\b(${list.join('|')})\\b`, 'i');

const SPAM = /https?:\/\/|www\.|\b(crypto|forex|dm me|whatsapp me)\b|\bearn\b.*\b(day|week)\b/i;
const COMPLAINT = words([
  'refund', 'cancell?ed', 'never (came|turned up|showed up)', 'disappoint\\w*', 'worst', 'complain\\w*',
  'terrible', 'awful', 'rubbish', 'not happy', 'waste of', 'still waiting',
]);
const QUESTION = /\?|^\s*(how|what|when|where|why|which|who|do|does|did|can|could|is|are|will|would)\b/i;
const THANKS = words([
  'thank\\w*', 'thx', 'ty', 'cheers', 'lovely', 'love(d)?', 'amazing', 'brilliant', 'beautiful', 'stunning',
  'gorgeous', 'fantastic', 'excellent', 'great', 'good (job|work|service|one)', 'nice', 'awesome', 'super',
  'superb', 'wonderful', 'perfect', 'wow', 'cool', 'fab(ulous)?', 'impressive', 'outstanding', 'well done',
  'recommend\\w*', 'so happy', 'congrat\\w*', 'all the best', 'good luck', 'keep it up', 'top (notch|class)',
  'spot on', 'class',
]);
// Emoji-only comments made of kind emoji: hearts, thumbs up, clapping, raised hands, heart eyes,
// fire, 100, sparkles, smile, praying hands, plus skin tones and joiners.
const KIND_EMOJI = new RegExp(
  '^(?:\\s|\\u2764|\\u2665|\\uFE0F|\\u200D|\\u2728|\\u{1F44D}|\\u{1F44F}|\\u{1F64C}|\\u{1F60D}|\\u{1F970}' +
    '|\\u{1F525}|\\u{1F4AF}|\\u{1F60A}|\\u{1F64F}|[\\u{1F49A}-\\u{1F49C}]|[\\u{1F3FB}-\\u{1F3FF}])+$',
  'u',
);

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasPhrase = (text: string, phrase: string) => new RegExp(`\\b${escape(phrase)}\\b`, 'i').test(text);
/** A keyword is a phrase ("twist carpet"), or words that must all appear joined by "+" ("how long + visit"). */
const has = (text: string, keyword: string) =>
  keyword
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean)
    .every((p) => hasPhrase(text, p));

function matchFaq(text: string, faqs: Faq[]) {
  const scored = faqs
    .map((f) => ({ f, hits: f.keywords.filter((k) => k.trim() && has(text, k.trim())) }))
    .filter((x) => x.hits.length > 0)
    .sort((a, b) => b.hits.length - a.hits.length);
  if (!scored.length) return null;
  const [best, next] = scored;
  if (next && next.hits.length === best.hits.length) return { faq: best.f, confidence: 0.6 }; // 2 FAQs fit
  const strong = best.hits.length > 1 || best.hits.some((k) => /[\s+]/.test(k.trim())); // a phrase or word set matched
  return { faq: best.f, confidence: strong ? 0.92 : 0.8 };
}

/** Order matters: complaints win over praise, and a question wins over a thank-you. null = not sure. */
export function classifyByRules(text: string | null | undefined, faqs: Faq[]): Decision | null {
  const t = (text ?? '').trim();
  if (!t) return { intent: 'other', confidence: 1, source: 'rules' }; // photo or sticker only
  if (KIND_EMOJI.test(t)) return { intent: 'appreciation', confidence: 0.95, source: 'rules' };
  if (SPAM.test(t)) return { intent: 'spam', confidence: 0.9, source: 'rules' };
  if (COMPLAINT.test(t)) return { intent: 'complaint', confidence: 0.9, source: 'rules' };
  const m = matchFaq(t, faqs);
  if (m) return { intent: 'faq', faqId: m.faq.id, confidence: m.confidence, source: 'rules' };
  if (QUESTION.test(t)) return { intent: 'question', confidence: 0.7, source: 'rules' };
  if (THANKS.test(t)) return { intent: 'appreciation', confidence: 0.9, source: 'rules' };
  return null;
}
