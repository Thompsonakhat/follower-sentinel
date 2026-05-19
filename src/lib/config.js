function parseNumber(value, fallback) {
  const n = Number(value || fallback);
  return Number.isFinite(n) ? n : fallback;
}

function parseCsv(value) {
  return String(value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeUsername(value) {
  return String(value || "")
    .trim()
    .replace(/^@+/, "")
    .trim();
}

function normalizeUsernameList(value) {
  const seen = new Set();
  const out = [];

  for (const item of parseCsv(value)) {
    const username = normalizeUsername(item);
    const key = username.toLowerCase();

    if (!username || seen.has(key)) continue;
    seen.add(key);
    out.push(username);
  }

  return out;
}

export function loadConfig() {
  const minPollIntervalMs = Math.max(60_000, parseNumber(process.env.MIN_POLL_INTERVAL_MS || "600000", 600_000));
  const requestedPollIntervalMs = parseNumber(process.env.POLL_INTERVAL_MS || "600000", 600_000);

  return {
    COOKMYBOTS_X_ENDPOINT: process.env.COOKMYBOTS_X_ENDPOINT || "",
    COOKMYBOTS_X_KEY: process.env.COOKMYBOTS_X_KEY || "",
    MONGODB_URI: process.env.MONGODB_URI || "",

    MONITORED_X_USERNAMES: normalizeUsernameList(process.env.MONITORED_X_USERNAMES || ""),
    POLL_INTERVAL_MS: Math.max(minPollIntervalMs, requestedPollIntervalMs),
    MIN_POLL_INTERVAL_MS: minPollIntervalMs,

    IMPORTANT_FOLLOWER_MIN_COUNT: Math.max(
      0,
      parseNumber(process.env.IMPORTANT_FOLLOWER_MIN_COUNT || "10000", 10_000)
    ),
    IMPORTANT_BIO_KEYWORDS: parseCsv(
      process.env.IMPORTANT_BIO_KEYWORDS || "crypto,web3,ai,founder,investor,trader,developer"
    ).map((item) => item.toLowerCase()),
    IMPORTANT_USERNAMES: normalizeUsernameList(process.env.IMPORTANT_USERNAMES || "").map((item) => item.toLowerCase()),

    FOLLOWERS_MAX_RESULTS: 10,
    FOLLOWER_PAGES_PER_CYCLE: 2,
    POST_RETRY_LIMIT: 5
  };
}

export function assertRequiredConfig(cfg) {
  const missing = [];

  if (!cfg.COOKMYBOTS_X_ENDPOINT) missing.push("COOKMYBOTS_X_ENDPOINT");
  if (!cfg.COOKMYBOTS_X_KEY) missing.push("COOKMYBOTS_X_KEY");
  if (!cfg.MONGODB_URI) missing.push("MONGODB_URI");
  if (!cfg.MONITORED_X_USERNAMES.length) missing.push("MONITORED_X_USERNAMES");

  if (missing.length) {
    throw new Error(`Missing required env vars: ${missing.join(", ")}. Configure them in your environment before starting.`);
  }
}
