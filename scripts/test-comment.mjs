// Sends a signed fake "comment added" webhook to the server, exactly as Meta would.
//   node --env-file=.env.local scripts/test-comment.mjs "How long does a measuring visit take?"
// The fake Page has no bot settings, so it runs in shadow mode and nothing is posted to Facebook.
// Optional env: TEST_PAGE_ID, WEBHOOK_URL (default http://localhost:4000/api/webhooks/meta)
import crypto from 'node:crypto';

const secret = process.env.META_APP_SECRET;
if (!secret) {
  console.error('META_APP_SECRET is missing (run with --env-file=.env.local)');
  process.exit(1);
}
const pageId = process.env.TEST_PAGE_ID || '1234567890';
const now = Math.floor(Date.now() / 1000);
const body = JSON.stringify({
  object: 'page',
  entry: [{
    id: pageId,
    time: now,
    changes: [{
      field: 'feed',
      value: {
        item: 'comment',
        verb: 'add',
        post_id: `${pageId}_111`,
        parent_id: `${pageId}_111`,
        comment_id: `111_${Date.now()}`,
        from: { id: '999', name: 'Sarah Jones' },
        message: process.argv[2] || 'Lovely job, looks amazing!',
        created_time: now,
      },
    }],
  }],
});
const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');
const res = await fetch(process.env.WEBHOOK_URL || 'http://localhost:4000/api/webhooks/meta', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig },
  body,
});
console.log(res.status, await res.text());
