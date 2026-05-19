import { createPublicPost, fetchFollowersPage, isBackoffResponse, resolveUsername } from "../lib/xGateway.js";
import { bodySnippet, log, safeErr } from "../lib/logger.js";
import {
  createPollRun,
  deactivateUnconfiguredAccounts,
  findRetryableAnnouncements,
  finishPollRun,
  getActiveBackoff,
  listActiveAccounts,
  markAccountBaselineComplete,
  markAccountPollError,
  markAnnouncementsFailed,
  markAnnouncementsPosted,
  markKnownFollowerImportant,
  reserveAnnouncement,
  saveFollowerSnapshot,
  saveKnownFollower,
  setBackoff,
  setBotState,
  updateAccountCheckpoint,
  upsertMonitoredAccount
} from "../db/repositories.js";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatHandle(username) {
  const clean = String(username || "").replace(/^@+/, "");
  return clean ? `@${clean}` : "the monitored account";
}

function formatCount(value) {
  const n = Number(value || 0);
  return Number.isFinite(n) ? n.toLocaleString("en-US") : "0";
}

function followerCount(follower) {
  return Number(follower?.public_metrics?.followers_count || follower?.publicMetrics?.followers_count || 0);
}

function followerDescription(follower) {
  return String(follower?.description || "");
}

function evaluateImportance(cfg, follower) {
  const reasons = [];
  const usernameLower = String(follower?.username || "").toLowerCase();

  if (usernameLower && cfg.IMPORTANT_USERNAMES.includes(usernameLower)) {
    reasons.push({
      type: "watchlist_username",
      label: "watchlist match",
      detail: `${formatHandle(follower.username)} is on the configured important username list`
    });
  }

  const count = followerCount(follower);
  if (count >= cfg.IMPORTANT_FOLLOWER_MIN_COUNT) {
    reasons.push({
      type: "follower_count_threshold",
      label: "large audience",
      detail: `${formatCount(count)} followers meets the configured threshold`
    });
  }

  const bio = followerDescription(follower).toLowerCase();
  const keyword = cfg.IMPORTANT_BIO_KEYWORDS.find((item) => item && bio.includes(item.toLowerCase()));
  if (keyword) {
    reasons.push({
      type: "bio_keyword",
      label: "profile keyword",
      detail: `profile mentions "${keyword}"`
    });
  }

  return reasons;
}

function reasonText(reasons) {
  const first = Array.isArray(reasons) ? reasons[0] : null;
  return first?.detail || first?.label || "matched configured importance rules";
}

function composeSinglePost(account, follower, reasons) {
  const text = `New notable follower: ${formatHandle(follower.username)} now follows ${formatHandle(account.username)}. Reason: ${reasonText(reasons)}.`;
  return text.slice(0, 280);
}

function composeSummaryPost(account, announcements) {
  const handles = announcements
    .slice(0, 3)
    .map((item) => formatHandle(item.followerUsername))
    .join(", ");
  const extra = announcements.length > 3 ? ` and ${announcements.length - 3} more` : "";
  const reasonLabels = [...new Set(announcements.flatMap((item) => (item.reasons || []).map((reason) => reason.label || reason.type)).filter(Boolean))]
    .slice(0, 3)
    .join(", ");

  const text = `Follower update for ${formatHandle(account.username)}: ${handles}${extra} notable account${announcements.length === 1 ? "" : "s"} followed. Reasons: ${reasonLabels || "configured importance rules"}.`;
  return text.slice(0, 280);
}

function computeBackoffMs(result, cfg) {
  const status = Number(result?.status || 0);
  const code = String(result?.errorCode || "").toUpperCase();
  const retryAfter = Number(result?.headers?.retryAfter || 0);
  const reset = Number(result?.headers?.rateLimitReset || 0);

  if (code === "X_GATEWAY_DAILY_LIMITED") return 6 * 60 * 60 * 1000;
  if (status === 402) return 60 * 60 * 1000;
  if (retryAfter && Number.isFinite(retryAfter)) return Math.max(retryAfter * 1000, cfg.MIN_POLL_INTERVAL_MS);

  if (reset && Number.isFinite(reset)) {
    const waitMs = reset * 1000 - Date.now() + 2_000;
    return Math.max(waitMs, cfg.MIN_POLL_INTERVAL_MS);
  }

  if (status === 429 || code === "X_GATEWAY_RATE_LIMITED") return Math.max(30 * 60 * 1000, cfg.MIN_POLL_INTERVAL_MS);
  return Math.max(cfg.MIN_POLL_INTERVAL_MS, 10 * 60 * 1000);
}

async function applyBackoff(db, scope, result, cfg, context) {
  if (!isBackoffResponse(result)) return false;

  const backoffMs = computeBackoffMs(result, cfg);
  const backoffUntil = new Date(Date.now() + backoffMs);
  const reason = result.errorMessage || result.errorCode || `HTTP ${result.status}`;

  await setBackoff(db, {
    scope,
    reason,
    code: result.errorCode || String(result.status || ""),
    backoffUntil,
    meta: {
      status: result.status || 0,
      context,
      retryAfter: result.headers?.retryAfter || "",
      rateLimitReset: result.headers?.rateLimitReset || ""
    }
  });

  log.warn("gateway backoff set", {
    scope,
    reason,
    backoffUntil: backoffUntil.toISOString(),
    context
  });

  return true;
}

async function syncMonitoredAccounts(cfg, db) {
  const configuredLower = cfg.MONITORED_X_USERNAMES.map((item) => item.toLowerCase());
  let resolved = 0;

  for (const username of cfg.MONITORED_X_USERNAMES) {
    const result = await resolveUsername(cfg, username);

    if (!result.ok) {
      await applyBackoff(db, "global", result, cfg, { operation: "resolveUsername", username });
      log.warn("monitored account resolve failed", {
        username,
        status: result.status,
        error: result.errorMessage,
        body: bodySnippet(result.data || result.rawText)
      });
      continue;
    }

    const user = result.data?.data || result.data;
    if (!user?.id) {
      log.warn("monitored account resolve returned no user id", { username });
      continue;
    }

    await upsertMonitoredAccount(db, {
      username: user.username || username,
      usernameLower: String(user.username || username).toLowerCase(),
      userId: String(user.id),
      name: user.name || "",
      description: user.description || "",
      publicMetrics: user.public_metrics || {}
    });
    resolved += 1;
  }

  await deactivateUnconfiguredAccounts(db, configuredLower);

  if (!resolved) {
    throw new Error("No monitored X usernames could be resolved through the CookMyBots X Gateway");
  }

  log.info("monitored accounts synced", {
    configured: cfg.MONITORED_X_USERNAMES.length,
    resolved
  });
}

async function fetchBoundedFollowers(cfg, db, account) {
  const followers = [];
  let paginationToken = "";
  let cursorMeta = {};

  for (let page = 0; page < cfg.FOLLOWER_PAGES_PER_CYCLE; page += 1) {
    const result = await fetchFollowersPage(cfg, account.userId, {
      paginationToken,
      maxResults: cfg.FOLLOWERS_MAX_RESULTS
    });

    if (!result.ok) {
      await applyBackoff(db, `account:${account.userId}:followers`, result, cfg, {
        operation: "fetchFollowers",
        username: account.username,
        page
      });
      throw new Error(result.errorMessage || `Follower fetch failed with status ${result.status}`);
    }

    const pageFollowers = Array.isArray(result.data?.data) ? result.data.data : [];
    followers.push(...pageFollowers.filter((item) => item?.id));

    cursorMeta = {
      lastFetchedAt: new Date().toISOString(),
      lastResultCount: pageFollowers.length,
      nextToken: result.data?.meta?.next_token || "",
      resultCount: result.data?.meta?.result_count || pageFollowers.length
    };

    paginationToken = result.data?.meta?.next_token || "";
    if (!paginationToken) break;
  }

  return { followers, cursorMeta };
}

async function publishPendingAnnouncements(cfg, db, account) {
  const pending = await findRetryableAnnouncements(db, account, 10);
  if (!pending.length) return { attempted: 0, posted: 0, failed: 0 };

  const text = pending.length === 1 ? pending[0].postText : composeSummaryPost(account, pending);

  log.info("public post attempt", {
    account: account.username,
    announcementCount: pending.length
  });

  const result = await createPublicPost(cfg, text);

  if (result.ok) {
    const postId = result.data?.data?.id || result.data?.id || "";
    await markAnnouncementsPosted(db, pending, postId);

    log.info("public post success", {
      account: account.username,
      announcementCount: pending.length,
      postId: postId || null
    });

    return { attempted: 1, posted: 1, failed: 0 };
  }

  const retryAfterAt = new Date(Date.now() + computeBackoffMs(result, cfg));
  await markAnnouncementsFailed(db, pending, result.errorMessage || "post failed", retryAfterAt);
  await applyBackoff(db, "posting", result, cfg, { operation: "createPublicPost", account: account.username });

  log.warn("public post failure", {
    account: account.username,
    announcementCount: pending.length,
    status: result.status,
    error: result.errorMessage,
    retryAfterAt: retryAfterAt.toISOString()
  });

  return { attempted: 1, posted: 0, failed: 1 };
}

async function processAccount(cfg, db, account, pollRunId) {
  const summary = {
    followersFetched: 0,
    newFollowers: 0,
    importantFollowers: 0,
    postsAttempted: 0,
    postsSucceeded: 0,
    postsFailed: 0,
    baseline: false
  };

  const accountBackoff = await getActiveBackoff(db, `account:${account.userId}:followers`);
  if (accountBackoff) {
    log.warn("account polling skipped due to backoff", {
      account: account.username,
      backoffUntil: accountBackoff.backoffUntil?.toISOString?.() || String(accountBackoff.backoffUntil),
      reason: accountBackoff.reason || ""
    });
    return summary;
  }

  try {
    const { followers, cursorMeta } = await fetchBoundedFollowers(cfg, db, account);
    summary.followersFetched = followers.length;

    await saveFollowerSnapshot(db, {
      account,
      followers,
      baseline: !account.baselineComplete,
      cursorMeta,
      pollRunId
    });

    if (!account.baselineComplete) {
      for (const follower of followers) {
        await saveKnownFollower(db, { account, follower, baseline: true, pollRunId });
      }

      await markAccountBaselineComplete(db, account, cursorMeta);
      summary.baseline = true;

      log.info("baseline completed without announcements", {
        account: account.username,
        followersSaved: followers.length
      });

      return summary;
    }

    for (const follower of followers) {
      const saved = await saveKnownFollower(db, { account, follower, baseline: false, pollRunId });
      if (!saved.inserted) continue;

      summary.newFollowers += 1;
      const reasons = evaluateImportance(cfg, follower);
      if (!reasons.length) continue;

      summary.importantFollowers += 1;
      await markKnownFollowerImportant(db, { account, follower, reasons });
      await reserveAnnouncement(db, {
        account,
        follower,
        reasons,
        postText: composeSinglePost(account, follower, reasons)
      });
    }

    await updateAccountCheckpoint(db, account, cursorMeta);

    const postSummary = await publishPendingAnnouncements(cfg, db, account);
    summary.postsAttempted += postSummary.attempted;
    summary.postsSucceeded += postSummary.posted;
    summary.postsFailed += postSummary.failed;

    log.info("account poll complete", {
      account: account.username,
      ...summary
    });

    return summary;
  } catch (err) {
    const error = safeErr(err);
    await markAccountPollError(db, account, error);
    log.error("account poll failure", {
      account: account.username,
      error
    });
    throw err;
  }
}

async function runCycle(cfg, db, cycleNumber) {
  const pollRunId = await createPollRun(db);
  const summary = {
    cycleNumber,
    accountsProcessed: 0,
    accountsFailed: 0,
    followersFetched: 0,
    newFollowers: 0,
    importantFollowers: 0,
    postsAttempted: 0,
    postsSucceeded: 0,
    postsFailed: 0,
    baselinesCompleted: 0,
    status: "finished"
  };

  const globalBackoff = await getActiveBackoff(db, "global");
  const postingBackoff = await getActiveBackoff(db, "posting");

  if (globalBackoff) {
    log.warn("polling cycle skipped due to global backoff", {
      backoffUntil: globalBackoff.backoffUntil?.toISOString?.() || String(globalBackoff.backoffUntil),
      reason: globalBackoff.reason || ""
    });
    summary.status = "skipped_backoff";
    await finishPollRun(db, pollRunId, summary);
    return summary;
  }

  if (postingBackoff) {
    log.warn("posting is in backoff; follower polling will continue without retrying posts", {
      backoffUntil: postingBackoff.backoffUntil?.toISOString?.() || String(postingBackoff.backoffUntil),
      reason: postingBackoff.reason || ""
    });
  }

  const accounts = await listActiveAccounts(db);

  for (const account of accounts) {
    try {
      const accountSummary = await processAccount(cfg, db, account, pollRunId);
      summary.accountsProcessed += 1;
      summary.followersFetched += accountSummary.followersFetched;
      summary.newFollowers += accountSummary.newFollowers;
      summary.importantFollowers += accountSummary.importantFollowers;
      summary.postsAttempted += accountSummary.postsAttempted;
      summary.postsSucceeded += accountSummary.postsSucceeded;
      summary.postsFailed += accountSummary.postsFailed;
      summary.baselinesCompleted += accountSummary.baseline ? 1 : 0;
    } catch {
      summary.accountsFailed += 1;
    }

    await sleep(500);
  }

  await finishPollRun(db, pollRunId, summary);
  return summary;
}

function logMemory() {
  const memory = process.memoryUsage();
  log.info("memory usage", {
    rssMB: Math.round(memory.rss / 1e6),
    heapUsedMB: Math.round(memory.heapUsed / 1e6)
  });
}

export async function startMonitorService(cfg, db) {
  await setBotState(db, "lastStartupAt", new Date().toISOString());
  await syncMonitoredAccounts(cfg, db);

  log.info("polling loop start", {
    pollIntervalMs: cfg.POLL_INTERVAL_MS,
    monitoredAccounts: cfg.MONITORED_X_USERNAMES.length
  });

  let running = false;
  let cycleNumber = 0;
  let lastMemoryLogAt = 0;

  while (true) {
    if (running) {
      log.warn("polling cycle skipped because previous cycle is still running");
      await sleep(cfg.POLL_INTERVAL_MS);
      continue;
    }

    running = true;
    cycleNumber += 1;
    const started = Date.now();

    log.info("polling cycle start", { cycleNumber });

    try {
      const summary = await runCycle(cfg, db, cycleNumber);
      log.info("polling cycle end", {
        cycleNumber,
        ms: Date.now() - started,
        ...summary
      });
    } catch (err) {
      log.error("polling cycle failure", {
        cycleNumber,
        error: safeErr(err)
      });
    } finally {
      running = false;
    }

    if (Date.now() - lastMemoryLogAt > 60_000) {
      logMemory();
      lastMemoryLogAt = Date.now();
    }

    await sleep(cfg.POLL_INTERVAL_MS);
  }
}
