---
icon: lucide/bell
---

# Reminders

The installed app can remind you to generate your next diff. A web app can't wake itself up, so the server sends the reminders with [Web Push](https://developer.mozilla.org/en-US/docs/Web/API/Push_API).

## Schedule

`src/lib/utils/reminders.ts` works out the times from the last diff:

| Reminder | When |
|----------|------|
| `day1` | 24 hours later |
| `day2` | 48 hours later |
| `last` | 4 hours before a week is up, when the feeds stop covering everything since the last diff |

They move to between 8:00 and 21:00 local time, and after `last` there are none until the next diff.

## How it works

1. Turning reminders on registers `static/sw-reminders.js`, subscribes to push and sends the subscription to `POST /api/reminders`.
2. The app reports again when it opens, when there's a new diff and when the active profile changes. Reporting the same diff twice changes nothing.
3. A synced profile's id is stored too. When any of its devices, or the CLI, syncs a diff the server doesn't have yet, `/api/profile/[id]/sync` restarts the reminders of them all.
4. The Worker in `src/workers/reminders/` runs every 15 minutes. It moves each due row on to its next reminder, then sends. It retries for 2 hours if the push service is down, and forgets devices that have uninstalled the app.

The endpoint needs no login, because a push address is a secret between the device and its browser's push service. Only addresses at the known push services are accepted, since the Worker sends requests to them.
