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

The API Worker has a daily Cron Trigger at 03:17 UTC (12:17 JST). It removes:
- Posts and complete reply threads older than 365 days, unless any item in the thread is saved.
- Direct, group and community messages older than 180 days.
- Manually deleted chat messages 30 days after their deletion timestamp.
- Expired stories after 24 hours, including story views and reactions.
- Notifications older than 30 days.

Pinned chat messages are excluded from age-based cleanup. The sweep is bounded to 20 post roots and 200 messages per chat type per run. It deletes related reactions, read receipts, pins, comments and edit records before deleting source rows.
