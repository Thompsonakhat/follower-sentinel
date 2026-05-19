import { MongoClient } from "mongodb";
import { log, safeErr } from "../lib/logger.js";

let client = null;
let db = null;

export async function connectDb(mongoUri) {
  if (db) return db;

  try {
    client = new MongoClient(mongoUri, {
      maxPoolSize: 5,
      ignoreUndefined: true
    });

    await client.connect();
    db = client.db();

    log.info("db connected", { mongodbUriSet: Boolean(mongoUri) });
    return db;
  } catch (err) {
    log.error("db connect failure", {
      collection: "n/a",
      operation: "connect",
      error: safeErr(err)
    });
    throw err;
  }
}

export async function closeDb() {
  if (!client) return;

  await client.close();
  client = null;
  db = null;
  log.info("db connection closed");
}

export async function ensureIndexes(database) {
  try {
    await database.collection("monitored_accounts").createIndex({ usernameLower: 1 }, { unique: true });
    await database.collection("monitored_accounts").createIndex({ userId: 1 }, { unique: true });
    await database.collection("known_followers").createIndex(
      { monitoredUserId: 1, followerUserId: 1 },
      { unique: true }
    );
    await database.collection("known_followers").createIndex({ monitoredUserId: 1, firstSeenAt: -1 });
    await database.collection("follower_snapshots").createIndex({ monitoredUserId: 1, createdAt: -1 });
    await database.collection("announcements").createIndex(
      { monitoredUserId: 1, followerUserId: 1, type: 1 },
      { unique: true }
    );
    await database.collection("announcements").createIndex({ status: 1, retryAfterAt: 1 });
    await database.collection("poll_runs").createIndex({ startedAt: -1 });
    await database.collection("gateway_backoff_state").createIndex({ scope: 1 }, { unique: true });
    await database.collection("bot_state").createIndex({ key: 1 }, { unique: true });

    log.info("db indexes ready");
  } catch (err) {
    log.error("db index failure", {
      collection: "multiple",
      operation: "ensureIndexes",
      error: safeErr(err)
    });
    throw err;
  }
}
