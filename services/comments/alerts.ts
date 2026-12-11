/**
 * WhatsApp alerts to staff about comments that need a person. Staff haven't messaged the business
 * number in the last 24 hours, so this must be an approved template (COMMENT_ALERT_TEMPLATE) with
 * 3 body variables: {{1}} reason, {{2}} who wrote it, {{3}} the comment.
 * Needs WhatsApp switched on (WHATSAPP_CONFIRMATIONS_ENABLED) and COMMENT_BOT_STAFF_PHONES.
 */
import { cfg, post, toWhatsAppNumber } from '@/chatbot/whatsapp';

const REASON = {
  complaint: 'a complaint',
  question: 'a question the bot cannot answer',
  token: 'Facebook is disconnected, please reconnect the Page',
} as const;
export type AlertReason = keyof typeof REASON;

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

export async function alertStaff(c: { fromName?: string | null; message?: string | null }, why: AlertReason) {
  const phones = (process.env.COMMENT_BOT_STAFF_PHONES || '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (!phones.length || !cfg.enabled) return;
  const template = process.env.COMMENT_ALERT_TEMPLATE?.trim() || 'devlin_comment_alert';
  for (const phone of phones) {
    const to = toWhatsAppNumber(cfg.testRecipient || phone);
    if (!to) continue;
    try {
      await post({
        to,
        type: 'template',
        template: {
          name: template,
          language: { code: cfg.language },
          components: [
            {
              type: 'body',
              parameters: [
                { type: 'text', text: REASON[why] },
                { type: 'text', text: oneLine(c.fromName || 'Someone') },
                { type: 'text', text: oneLine(c.message || '(no text)').slice(0, 200) || '(no text)' },
              ],
            },
          ],
        },
      });
    } catch (err: any) {
      console.error(`[comments] staff alert failed: ${err?.message ?? err}`); // never block the bot
    }
  }
}
