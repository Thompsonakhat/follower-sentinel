# Follower Sentinel

Follower Sentinel is an X-only Node.js ES module bot that monitors configured X accounts and posts a short public alert when an important new follower is detected.

All X operations go through the CookMyBots X Gateway. MongoDB stores monitored accounts, known followers, follower snapshots, announcements, poll runs, and backoff state.

## Run

npm install
npm run dev

## Production

npm run build
npm start

## Required env vars

See .env.sample for all required and optional settings.
