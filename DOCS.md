# Follower Sentinel

Follower Sentinel is a production-ready X bot that monitors configured X accounts and publishes a short public X post when a newly detected follower is important.

It only supports X. It does not use AI services and does not include Telegram, Discord, WhatsApp, Instagram, or other platform integrations.

## Public behavior

The bot runs continuously as one Node.js process. It does not expose chat commands.

Automated behavior:

1) Resolve monitored X usernames from MONITORED_X_USERNAMES.
2) Poll each monitored account's followers through the CookMyBots X Gateway.
3) Save the first fetched follower page as a baseline without posting.
4) On later cycles, save newly detected followers.
5) Evaluate new followers against importance rules.
6) Publish one concise public X post for important new followers.
7) Summarize bursts instead of posting many alerts.
8) Persist duplicate-prevention records in MongoDB.

## Environment variables

Required:

1) COOKMYBOTS_X_ENDPOINT
CookMyBots X Gateway base endpoint. The bot sends all X operations to POST {COOKMYBOTS_X_ENDPOINT}/proxy.

2) COOKMYBOTS_X_KEY
CookMyBots X Gateway secret key. It is sent as Authorization: Bearer COOKMYBOTS_X_KEY and is never logged.

3) MONGODB_URI
MongoDB connection string for monitored accounts, follower snapshots, known followers, announcements, poll runs, and backoff state.

4) MONITORED_X_USERNAMES
Comma-separated usernames to monitor. Leading @ is optional. Empty entries are ignored.

Optional with safe fallbacks:

1) POLL_INTERVAL_MS
Default: 600000. The effective polling interval is clamped so it is never below MIN_POLL_INTERVAL_MS.

2) MIN_POLL_INTERVAL_MS
Default: 600000. This prevents unsafe high-frequency polling.

3) IMPORTANT_FOLLOWER_MIN_COUNT
Default: 10000. New followers at or above this public follower count are important.

4) IMPORTANT_BIO_KEYWORDS
Default: crypto,web3,ai,founder,investor,trader,developer. A new follower is important if their public bio contains any configured keyword.

5) IMPORTANT_USERNAMES
Default: empty. Comma-separated exact usernames that are always important, case-insensitive.

## X gateway behavior

All X operations go through the CookMyBots X Gateway proxy:

POST {COOKMYBOTS_X_ENDPOINT}/proxy

The bot uses the gateway to:

1) Resolve usernames to X user IDs.
2) Fetch bounded follower pages for monitored user IDs.
3) Create public X posts.

The bot never calls api.x.com or api.twitter.com directly and never manages X OAuth tokens.

## Polling behavior

The polling loop is a single async loop with sleep after each cycle. There is no setInterval overlap.

Default polling is every 10 minutes. If POLL_INTERVAL_MS is configured lower than MIN_POLL_INTERVAL_MS, the bot uses MIN_POLL_INTERVAL_MS.

Each account fetches only a small bounded follower window per cycle. This avoids scanning massive follower lists and keeps gateway usage controlled.

## Baseline behavior

On first startup, or when a newly configured monitored account is resolved for the first time, the bot saves the fetched followers as a baseline and does not announce them.

Only followers first seen after the baseline can trigger public posts.

## Importance rules

A new follower is important if at least one rule matches:

1) The follower username exactly matches IMPORTANT_USERNAMES, case-insensitive.
2) The follower public follower count is greater than or equal to IMPORTANT_FOLLOWER_MIN_COUNT.
3) The follower bio contains a keyword from IMPORTANT_BIO_KEYWORDS, case-insensitive.

If no rule matches, the follower is saved but no public post is created.

## Duplicate prevention

MongoDB enforces uniqueness for:

1) One known follower record per monitored account and follower ID.
2) One announcement record per monitored account, follower ID, and announcement type.

This prevents duplicate alerts across restarts, retries, and repeated poll cycles.

Failed posts are not marked as posted. They remain retryable with backoff state so the bot can retry cautiously without creating local duplicate announcement records.

## MongoDB collections

1) monitored_accounts
Stores configured monitored accounts, resolved X user IDs, baseline status, cursor metadata, active status, and timestamps.

2) known_followers
Stores seen follower records for each monitored account. A unique compound index on monitoredUserId and followerUserId prevents duplicate new-follower detection.

3) follower_snapshots
Stores bounded follower snapshots fetched during baseline and routine cycles.

4) announcements
Stores pending, failed, and posted announcement records. A unique compound index prevents duplicate public alerts.

5) poll_runs
Stores cycle summaries for operations and troubleshooting.

6) gateway_backoff_state
Stores active backoff windows for rate limits, quota limits, payment limits, and temporary gateway errors.

7) bot_state
Stores small service-level metadata such as last startup time.

## Backoff and safety

The bot backs off on:

1) HTTP 402
2) HTTP 429
3) X_GATEWAY_RATE_LIMITED
4) X_GATEWAY_DAILY_LIMITED

Backoff decisions are logged and stored in MongoDB. The bot does not retry quickly in tight loops.

## Setup

1) Install dependencies:

npm install

2) Copy environment sample:

cp .env.sample .env

3) Fill in the required values.

4) Run locally:

npm run dev

5) Run production:

npm run build
npm start

## Render deployment

Use one Node.js service.

Build command:

npm run build

Start command:

npm start

Set the required environment variables in Render. Do not place secrets in source control.

## Troubleshooting

If the bot exits on startup, check that all required env vars are set. Startup logs only print booleans for secret-bearing values.

If no alerts are posted, confirm that baseline completed first. Baseline followers are intentionally not announced.

If posts stop after a gateway error, check logs for backoff state, 402 payment limits, 429 rate limits, or daily gateway limits.

If duplicate alerts appear, inspect the announcements collection and confirm MongoDB indexes were created successfully.

If follower metadata is missing, the X followers endpoint may not have returned public metrics or descriptions for that account or access level.
