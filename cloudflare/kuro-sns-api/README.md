# KURO SNS API Worker

This directory keeps the source module synchronized with the deployed Cloudflare Worker `kuro-sns-api`.

- Entry module: `worker.js`
- Chat and group data binding: `DB_GROUP`
- Direct-message data binding: `DB_DM`
- Social/profile-related data binding: `DB_SOCIAL`
- Realtime delivery: `REALTIME` Durable Object namespace

Keep the existing Cloudflare bindings and secrets configured on the Worker when deploying updates. Secret values are intentionally not stored in this repository. The Worker is deployed in the KURO SNS primary Cloudflare account; the separate gateway Worker is not the application API.

Group member management uses the `group_members` and `group_invites` tables in `DB_GROUP`. The `GET /followed-users` endpoint supplies the complete follow-based candidate list used by group creation and member invitations. Membership changes also notify the affected user's other active sessions.


## Data retention

The daily Cron Trigger on `kuro-sns-api` runs the bounded retention sweep at 03:17 UTC (12:17 JST):
- Posts, replies and their complete threads: 30 days.
- Direct messages, group messages and community messages: 30 days.
- Manually deleted chat messages: physically removed 30 days after deletion.
- Pinned and bookmarked content does not extend retention.
- Notifications and stories: 30 days, including story views and reactions.

The sweep is bounded to 20 post roots and 200 messages per chat type per run, then continues on the next day. Related reactions, read receipts, pins, bookmarks, comments, polls and edit records are removed with their source content.

### Cloudinary uploads

- New user media uploads are placed in `kurosns/user-media-30d` and tagged `kurosns_retention_30d`.
- The Worker records each uploaded `public_id` and resource type in `DB_SOCIAL.kurosns_media_retention_queue`, with an expiry timestamp 30 days after upload.
- When expiring posts, replies, stories, direct messages, group messages or community messages are removed, their Cloudinary URLs are also added to the cleanup queue.
- Shared sticker catalogue assets under `kurosns/stickers/` are deliberately excluded.
- The daily Cron deletes queued image/video/raw assets using the Cloudinary Admin API and removes queue rows only after Cloudinary confirms deletion. Failed deletions stay queued for retry.
- The Worker needs two Cloudflare secret bindings: `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET`. Configure these in the `kuro-sns-api` Worker Settings → Variables and Secrets, using the API key and secret from the Cloudinary console. Do not commit these values or send them in chat.
