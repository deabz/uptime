# Stillup

Website monitoring that runs around the clock. It checks your sites every 5 minutes, emails or texts you when one goes down, and tells you when it's back.

![Dashboard](docs/dashboard.png)

## Features

- **Checks:** websites and APIs (status codes, keywords, JSON rules, custom methods, headers and bodies), TCP ports, DNS records and SSL certificates
- **Fewer false alarms:** a failure is retried before it counts as an outage, and both the number of retries and the gap are configurable
- **Alerts:** email (Resend or SMTP), SMS (Twilio), Discord, Slack, Telegram, browser notifications and signed webhooks, chosen per monitor
- **Won't blame a site for its own problems:** before calling an outage, it checks that this server's own connection works
- **Honest gaps:** if the server was off or asleep, the dashboard says when, and doesn't count it as uptime
- **Incidents:** automatic timelines, notes, causes and downtime
- **Maintenance windows:** quiet alerts, and no effect on uptime
- **Public status pages:** your title, colour and logo
- **Analytics:** uptime for 24 hours to 1 year, response times, causes, and plain-language insights
- **REST API** with read-only or read-write keys, and CSV exports. Docs are at `/docs`

## How it works

```
 Browser ──► Web (Next.js + Hono API) ──► PostgreSQL ◄── Worker ──► your websites
                                              ▲             │
                                              └─ alert queue ┴──► Resend, Twilio, Discord…
                                                            └──► outside heartbeat service
```

| Part | Built with |
| --- | --- |
| Interface | Next.js, React, TypeScript, Tailwind CSS, Motion, Recharts |
| API | Hono, Zod |
| Database | PostgreSQL, Drizzle ORM |
| Worker | Node.js, run on its own or inside the web server |

**Why there's no Redis.** The `monitors` table is the schedule. Workers claim due rows with `FOR UPDATE SKIP LOCKED` and a lease, so several can run at once without doing the same check twice, and a crashed worker's checks are picked up by another. An incident and its alerts are saved in one transaction, so neither can exist without the other. That's harder to guarantee across two databases.

**Why alerts don't repeat.** A unique index allows one open incident per monitor, and every alert has a unique key made of the incident, the event and the channel.

**How uptime is measured.** In seconds up and seconds down, not as a share of checks. An outage counts from its first failed check to its first good one. Maintenance, pauses and any time the worker itself was off are left out.

## Run it locally

You need Node.js 22 or newer and PostgreSQL 14 or newer.

```bash
git clone https://github.com/deabz/uptime.git
cd uptime
npm install
cp .env.example .env      # Windows: copy .env.example .env
npm run keys              # paste the output into .env
```

Create a database called `uptime` and check `DATABASE_URL` in `.env`. Then:

```bash
npm run db:migrate
npm run dev               # the site, on http://localhost:3000
npm run dev:worker        # the checks, in a second terminal
```

No PostgreSQL? This starts one in Docker:

```bash
docker run -d --name uptime-db -p 5432:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=uptime postgres:16-alpine
```

To see an outage without breaking a real site, run `npm run simulator`. It serves pages on port 4010 that fail on request. Local addresses are blocked by default, so add `UNSAFE_TEST_ALLOW_HOSTS=127.0.0.1:4010` to `.env` while you try it.

## Settings

Every variable is listed and explained in [`.env.example`](.env.example). Only `DATABASE_URL`, `APP_URL` and `APP_SECRET` are required. Redis isn't used, so there's nothing to configure for it.

### Email

**Resend:** create an API key at [resend.com](https://resend.com), verify a domain you own, and set `RESEND_API_KEY` and `EMAIL_FROM`. To show "Delivered" rather than "Sent", add a webhook in Resend to `APP_URL/api/v1/hooks/resend` for the delivered and bounced events, and set `RESEND_WEBHOOK_SECRET`.

**SMTP:** leave `RESEND_API_KEY` empty and set `SMTP_URL`, for example `smtps://you%40gmail.com:app-password@smtp.gmail.com:465`. Write `@` in the username as `%40`.

### SMS

Create a [Twilio](https://www.twilio.com) account and set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_FROM`. Each text is charged by Twilio. Trial accounts can only text numbers you've verified with Twilio. `SMS_DAILY_LIMIT_PER_USER`, `SMS_DAILY_LIMIT_TOTAL` and `SMS_ALLOWED_PREFIXES` (such as `+44`) cap what can be spent. Set both before you open sign-ups to the public.

### Everything else

Discord, Slack, Telegram and webhooks are set up in the app, under Notifications. Browser notifications need the VAPID keys from `npm run keys`, and HTTPS.

## Deploy

The worker has to run all the time. A host that sleeps when idle can't monitor anything, and GitHub Pages can't run this at all.

### A server with Docker

In `.env`, set the values above, plus `POSTGRES_PASSWORD` (letters and numbers only), `DOMAIN` and `APP_URL=https://your-domain`. Point the domain at the server, then:

```bash
docker compose --profile https up -d --build
```

That runs the site, worker, database and HTTPS. Migrations apply on start. Update with `git pull` and the same command.

### Render

1. In Render, choose **New > Blueprint** and pick this repository. [`render.yaml`](render.yaml) describes the service and database.
2. Fill in the values it asks for. Set `APP_URL` to the address Render gives you, with no trailing slash.

These are paid plans, for the reason above. Later pushes to `main` deploy once CI passes.

### Anywhere else

Build the Dockerfile. Run the image as it is for the site, and with `node dist/index.cjs` for the worker. To run both in one container, set `RUN_WORKER_IN_WEB=true`.

**Hosts that sleep.** On a free plan that sleeps when idle, nothing is checked while it sleeps. Settings > System shows how long it was off. Use an always-on plan, or have an outside monitor request `/api/health` every 5 minutes.

If sign-in limits trigger for everyone at once, `TRUSTED_PROXY_HOPS` is wrong for your host: it should be the number of proxies in front of the app. Settings > "Where you're logged in" should show your own address. Render is detected automatically.

## Monitor the monitor

Nothing can report its own death, so use something outside this server:

- **Heartbeat (best):** create a check at [healthchecks.io](https://healthchecks.io) with a 1-minute period and 3-minute grace, and set `HEARTBEAT_URL`. The worker stops checking in if its loops stall, not just if it exits.
- **Health page:** `/api/health` returns 503 if no worker is running, checks are overdue or alerts are stuck. Point any outside monitor at it.
- **GitHub:** set the repository variable `HEALTH_URL` and the Watchdog workflow checks it every 15 minutes or so, and fails if it's unhealthy.

## Tests

```bash
npm test                              # needs PostgreSQL
npm run build && npm run test:e2e     # also needs Chrome or Chromium
npm run test:features                 # every page and setting, in a browser (about 15 minutes)
```

Tests create and delete their own databases, `uptime_test` and `uptime_e2e`. Set `TEST_DATABASE_ADMIN_URL` if yours isn't `postgres:postgres@127.0.0.1:5432`, and `CHROMIUM_PATH` to your browser.

The end-to-end test runs the production build in a real browser: sign up, confirm an email, add a phone, add a monitor, close the browser, break the site, and check that one down alert and one recovery alert go out. Resend and Twilio are replaced by a local server that records the requests. No test sends a real email or text.

## Security

- **SSRF:** every address is resolved once, every result is checked, and the connection goes to exactly the address that was checked, which also stops DNS rebinding. Redirects are checked again. Private, local, reserved and cloud metadata addresses are refused.
- **Accounts:** Argon2id passwords, hashed session and API tokens, HttpOnly SameSite cookies, origin checks, and rate limits.
- **Supabase:** row-level security is on for every table, so nothing can be read through Supabase's public web API.
- **Scripts:** every page carries a one-time nonce, so injected scripts can't run.
- **Stored secrets:** custom headers and channel settings are encrypted with AES-256-GCM, and header values are never sent back to the browser.
- **Hosted databases:** `DATABASE_SSL=true` encrypts the connection but doesn't verify the server's certificate, because many providers use their own authority.

## Troubleshooting

| Problem | Try |
| --- | --- |
| "Request blocked: it didn't come from this site" | `APP_URL` must match the address in your browser exactly, including `http` or `https` |
| Monitors stay on "Waiting" | The worker isn't running. Check `/api/health` |
| Alerts show as failed | The provider's reason is under Notifications, in the alert log |
| "Local and internal hostnames can't be monitored" | That's the SSRF protection. Only public addresses can be checked |
| Worker can't reach a hosted database | Set `DATABASE_SSL=true`, and use the provider's pooled IPv4 address if there is one |

## Limits

- All checks come from wherever the worker runs. Each result records a region name, but checking one site from several places isn't built.
- Status pages live at `/s/your-page`. Custom domains aren't built.
- Maintenance windows are one-off, not repeating.

## Project layout

```
src/app            pages and the API entry point
src/components     interface
src/server/api     REST API
src/server/engine  checks, SSRF protection, up/down decisions, recording
src/server/notify  message templates, providers and the alert queue
src/server/worker.ts  scheduler, heartbeat and clean-up
drizzle            database migrations
tests              unit, integration and end-to-end tests
```
