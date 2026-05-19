import { log, safeErr } from "../lib/logger.js";

const COLLECTIONS = {
  accounts: "monitored_accounts",
  followers: "known_followers",
  snapshots: "follower_snapshots",
  announcements: "announcements",
  pollRuns: "poll_runs",
  backoff: "gateway_backoff_state",
  state: "bot_state"
};

function stripImmutable(obj) {
  const out = { ...(obj || {}) };
  delete out._id;
  delete out.createdAt;
  return out;
}

function isDuplicate(err) {
  return Number(err?.code || 0) === 11000;
}

async function critical(collection, operation, fn) {
  try {
    return await fn();
  } catch (err) {
    log.error("db operation failure", {
      collection,
      operation,
      error: safeErr(err)
    });
    throw err;
  }
}

export async function upsertMonitoredAccount(db, account) {
  const now = new Date();
  const mutable = stripImmutable({
    username: account.username,
    usernameLower: account.usernameLower,
    userId: account.userId,
    name: account.name || "",
    description: account.description || "",
    publicMetrics: account.publicMetrics || {},
    active: true,
    lastResolvedAt: now,
    updatedAt: now
  });

  await critical(COLLECTIONS.accounts, "upsertMonitoredAccount", () =>
    db.collection(COLLECTIONS.accounts).updateOne(
      { userId: account.userId },
      {
        $setOnInsert: {
          createdAt: now,
          baselineComplete: false
        },
        $set: mutable
      },
      { upsert: true }
    )
  );
}

export async function deactivateUnconfiguredAccounts(db, usernameLowers) {
  const now = new Date();

  await critical(COLLECTIONS.accounts, "deactivateUnconfiguredAccounts", () =>
    db.collection(COLLECTIONS.accounts).updateMany(
      { usernameLower: { $nin: usernameLowers } },
      {
        $set: {
          active: false,
          updatedAt: now
        }
      }
    )
  );
}

export async function listActiveAccounts(db) {
  return critical(COLLECTIONS.accounts, "listActiveAccounts", () =>
    db.collection(COLLECTIONS.accounts).find({ active: true }).sort({ usernameLower: 1 }).toArray()
  );
}

export async function markAccountBaselineComplete(db, account, cursorMeta = {}) {
  const now = new Date();

  await critical(COLLECTIONS.accounts, "markAccountBaselineComplete", () =>
    db.collection(COLLECTIONS.accounts).updateOne(
      { userId: account.userId },
      {
        $set: {
          baselineComplete: true,
          baselineCompletedAt: now,
          cursorMeta,
          lastSuccessfulPollAt: now,
          updatedAt: now
        }
      }
    )
  );
}

export async function updateAccountCheckpoint(db, account, cursorMeta = {}) {
  const now = new Date();

  await critical(COLLECTIONS.accounts, "updateAccountCheckpoint", () =>
    db.collection(COLLECTIONS.accounts).updateOne(
      { userId: account.userId },
      {
        $set: {
          cursorMeta,
          lastSuccessfulPollAt: now,
          lastError: "",
          updatedAt: now
        }
      }
    )
  );
}

export async function markAccountPollError(db, account, message) {
  const now = new Date();

  await critical(COLLECTIONS.accounts, "markAccountPollError", () =>
    db.collection(COLLECTIONS.accounts).updateOne(
      { userId: account.userId },
      {
        $set: {
          lastError: String(message || "").slice(0, 500),
          updatedAt: now
        }
      }
    )
  );
}

export async function saveKnownFollower(db, { account, follower, baseline, pollRunId }) {
  const now = new Date();
  const doc = {
    monitoredUserId: String(account.userId),
    monitoredUsername: String(account.username || ""),
    followerUserId: String(follower.id),
    followerUsername: String(follower.username || ""),
    followerUsernameLower: String(follower.username || "").toLowerCase(),
    followerName: String(follower.name || ""),
    followerDescription: String(follower.description || ""),
    followerPublicMetrics: follower.public_metrics || follower.publicMetrics || {},
    baseline: Boolean(baseline),
    pollRunId,
    firstSeenAt: now,
    updatedAt: now
  };

  try {
    await db.collection(COLLECTIONS.followers).insertOne(doc);
    return { inserted: true, doc };
  } catch (err) {
    if (isDuplicate(err)) return { inserted: false, doc: null };

    log.error("db operation failure", {
      collection: COLLECTIONS.followers,
      operation: "saveKnownFollower",
      error: safeErr(err)
    });
    throw err;
  }
}

export async function markKnownFollowerImportant(db, { account, follower, reasons }) {
  const now = new Date();

  await critical(COLLECTIONS.followers, "markKnownFollowerImportant", () =>
    db.collection(COLLECTIONS.followers).updateOne(
      {
        monitoredUserId: String(account.userId),
        followerUserId: String(follower.id)
      },
      {
        $set: {
          importanceReasons: reasons,
          important: true,
          updatedAt: now
        }
      }
    )
  );
}

export async function saveFollowerSnapshot(db, { account, followers, baseline, cursorMeta, pollRunId }) {
  const now = new Date();

  await critical(COLLECTIONS.snapshots, "saveFollowerSnapshot", () =>
    db.collection(COLLECTIONS.snapshots).insertOne({
      monitoredUserId: String(account.userId),
      monitoredUsername: String(account.username || ""),
      followerIds: followers.map((follower) => String(follower.id)).filter(Boolean),
      count: followers.length,
      baseline: Boolean(baseline),
      cursorMeta,
      pollRunId,
      })
  );
}

export async function reserveAnnouncement(db, { account, follower, reasons, postText }) {
  const now = new Date();

  await critical(COLLECTIONS.announcements, "reserveAnnouncement", () =>
    db.collection(COLLECTIONS.announcements).updateOne(
      {
        monitoredUserId: String(account.userId),
        followerUserId: String(follower.id),
        type: "important_follow"
      },
      {
        $setOnInsert: {
          createdAt: now,
          status: "pending",
          attempts: 0
        },
        $set: {
          monitoredUsername: String(account.username || ""),
          followerUsername: String(follower.username || ""),
          followerName: String(follower.name || ""),
          reasons,
          postText,
          retryAfterAt: now,
          updatedAt: now
        }
      },
      { upsert: true }
    )
  );
}

export async function findRetryableAnnouncements(db, account, limit) {
  const now = new Date();

  return critical(COLLECTIONS.announcements, "findRetryableAnnouncements", () =>
    db.collection(COLLECTIONS.announcements)
      .find({
        monitoredUserId: String(account.userId),
        type: "important_follow",
        status: { $in: ["pending", "failed"] },
        attempts: { $lt: 5 },
        $or: [
          { retryAfterAt: { $exists: false } },
          { retryAfterAt: { $lte: now } }
        ]
      })
      .sort({ })
      .limit(limit)
      .toArray()
  );
}

export async function markAnnouncementsPosted(db, announcements, postId) {
  const ids = announcements.map((item) => item._id);
  const now = new Date();

  await critical(COLLECTIONS.announcements, "markAnnouncementsPosted", () =>
    db.collection(COLLECTIONS.announcements).updateMany(
      { _id: { $in: ids } },
      {
        $set: {
          status: "posted",
          postId: String(postId || ""),
          postedAt: now,
          updatedAt: now
        }
      }
    )
  );
}

export async function markAnnouncementsFailed(db, announcements, error, retryAfterAt) {
  const ids = announcements.map((item) => item._id);
  const now = new Date();

  await critical(COLLECTIONS.announcements, "markAnnouncementsFailed", () =>
    db.collection(COLLECTIONS.announcements).updateMany(
      { _id: { $in: ids } },
      {
        $set: {
          status: "failed",
          lastError: String(error || "").slice(0, 500),
          retryAfterAt,
          updatedAt: now
        },
        $inc: {
          attempts: 1
        }
      }
    )
  );
}

export async function createPollRun(db) {
  const now = new Date();
  const result = await critical(COLLECTIONS.pollRuns, "createPollRun", () =>
    db.collection(COLLECTIONS.pollRuns).insertOne({
      startedAt: now,
      status: "running"
    })
  );

  return String(result.insertedId);
}

export async function finishPollRun(db, pollRunId, summary) {
  const now = new Date();

  await critical(COLLECTIONS.pollRuns, "finishPollRun", () =>
    db.collection(COLLECTIONS.pollRuns).updateOne(
      { _id: pollRunId },
      {
        $set: {
          status: summary?.status || "finished",
          endedAt: now,
          summary: summary || {},
          updatedAt: now
        }
      }
    )
  );
}

export async function getActiveBackoff(db, scope) {
  const now = new Date();

  return critical(COLLECTIONS.backoff, "getActiveBackoff", () =>
    db.collection(COLLECTIONS.backoff).findOne({
      scope,
      backoffUntil: { $gt: now }
    })
  );
}

export async function setBackoff(db, { scope, reason, code, backoffUntil, meta = {} }) {
  const now = new Date();

  await critical(COLLECTIONS.backoff, "setBackoff", () =>
    db.collection(COLLECTIONS.backoff).updateOne(
      { scope },
      {
        $setOnInsert: {
          },
        $set: {
          reason: String(reason || ""),
          code: String(code || ""),
          backoffUntil,
          meta,
          updatedAt: now
        },
        $inc: {
          consecutiveCount: 1
        }
      },
      { upsert: true }
    )
  );
}

export async function setBotState(db, key, value) {
  const now = new Date();

  await critical(COLLECTIONS.state, "setBotState", () =>
    db.collection(COLLECTIONS.state).updateOne(
      { key: String(key) },
      {
        $setOnInsert: {
          },
        $set: {
          value,
          updatedAt: now
        }
      },
      { upsert: true }
    )
  );
}
