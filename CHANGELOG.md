# Changelog

All notable changes to this bot project are recorded here.

## 2026-05-19 16:42:21. UTC
- Request: Build an X bot that monitors one or more X accounts and makes a public post when a new important user follows any monitored account. The bot should use the CookMyBots X Gateway for all X API calls and must never call X …
- Summary: Built the X-only Follower Sentinel service with MongoDB persistence, CookMyBots X Gateway access, safe polling, baseline handling, importance rules, duplicate prevention, backoff, and updated docs/env samples.
- Files: .env.sample, DOCS.md, README.md, package.json, project.json, src/db/connection.js, src/db/repositories.js, src/handlers/onMention.js, src/handlers/onSearchHit.js, src/index.js, src/lib/ai.js, src/lib/config.js, src/lib/db.js, src/lib/logger.js (+8 more)

