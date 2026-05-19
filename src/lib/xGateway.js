import { bodySnippet, log, safeErr } from "./logger.js";

function trimSlash(value) {
  let out = String(value || "");
  while (out.endsWith("/")) out = out.slice(0, -1);
  return out;
}

function normalizeHeaders(response, json) {
  return {
    ...(json?.headers || {}),
    retryAfter: json?.headers?.retryAfter || response.headers.get("retry-after") || "",
    rateLimitReset: json?.headers?.rateLimitReset || response.headers.get("x-rate-limit-reset") || "",
    rateLimitRemaining: json?.headers?.rateLimitRemaining || response.headers.get("x-rate-limit-remaining") || "",
    rateLimitLimit: json?.headers?.rateLimitLimit || response.headers.get("x-rate-limit-limit") || ""
  };
}

function readGatewayError(json, fallbackText) {
  if (typeof json?.error?.message === "string") return json.error.message;
  if (typeof json?.message === "string") return json.message;
  if (typeof json?.error === "string") return json.error;
  return fallbackText || "X gateway request failed";
}

function readGatewayCode(json) {
  if (typeof json?.error?.code === "string") return json.error.code;
  if (typeof json?.code === "string") return json.code;
  if (typeof json?.error === "string") return json.error;
  return "";
}

async function readJson(response) {
  const text = await response.text().catch(() => "");
  try {
    return { text, json: text ? JSON.parse(text) : null };
  } catch {
    return { text, json: null };
  }
}

export function isBackoffResponse(result) {
  const status = Number(result?.status || 0);
  const code = String(result?.errorCode || result?.error || "").toUpperCase();
  const message = String(result?.errorMessage || "").toUpperCase();

  return (
    status === 402 ||
    status === 429 ||
    code === "X_GATEWAY_RATE_LIMITED" ||
    code === "X_GATEWAY_DAILY_LIMITED" ||
    message.includes("X_GATEWAY_RATE_LIMITED") ||
    message.includes("X_GATEWAY_DAILY_LIMITED")
  );
}

export async function xProxy(cfg, path, { method = "GET", query, body, headers, feature = "x" } = {}) {
  const endpoint = trimSlash(cfg.COOKMYBOTS_X_ENDPOINT || "");
  const key = String(cfg.COOKMYBOTS_X_KEY || "");
  const finalPath = String(path || "");
  const finalMethod = String(method || "GET").toUpperCase();

  log.info("x gateway call start", {
    platform: "x",
    feature,
    method: finalMethod,
    path: finalPath
  });

  if (!endpoint || !key) {
    const result = {
      ok: false,
      status: 412,
      data: null,
      headers: {},
      errorCode: "X_NOT_CONFIGURED",
      errorMessage: "COOKMYBOTS_X_ENDPOINT and COOKMYBOTS_X_KEY are required"
    };

    log.error("x gateway call failure", {
      platform: "x",
      feature,
      method: finalMethod,
      path: finalPath,
      status: result.status,
      error: result.errorMessage
    });

    return result;
  }

  if (!finalPath.startsWith("/2/")) {
    throw new Error("X gateway path must start with /2/");
  }

  const started = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60_000);

  try {
    const response = await fetch(`${endpoint}/proxy`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        path: finalPath,
        method: finalMethod,
        query: query || undefined,
        body: finalMethod === "GET" || finalMethod === "HEAD" ? undefined : body,
        headers: headers || undefined
      })
    });

    const { text, json } = await readJson(response);
    const status = Number(json?.status || response.status || 0);
    const ok = response.ok && json?.ok !== false && status < 400;
    const result = {
      ok,
      status,
      data: json?.data ?? json,
      headers: normalizeHeaders(response, json),
      errorCode: ok ? "" : readGatewayCode(json),
      errorMessage: ok ? "" : readGatewayError(json, text),
      rawText: text
    };

    if (ok) {
      log.info("x gateway call success", {
        platform: "x",
        feature,
        method: finalMethod,
        path: finalPath,
        status,
        ms: Date.now() - started
      });
    } else {
      log.warn("x gateway call failure", {
        platform: "x",
        feature,
        method: finalMethod,
        path: finalPath,
        status,
        errorCode: result.errorCode,
        error: result.errorMessage,
        retryAfter: result.headers.retryAfter || "",
        rateLimitReset: result.headers.rateLimitReset || "",
        body: bodySnippet(json || text)
      });
    }

    return result;
  } catch (err) {
    const error = safeErr(err);
    log.error("x gateway call failure", {
      platform: "x",
      feature,
      method: finalMethod,
      path: finalPath,
      error
    });

    return {
      ok: false,
      status: 0,
      data: null,
      headers: {},
      errorCode: "NETWORK_ERROR",
      errorMessage: error,
      rawText: ""
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function resolveUsername(cfg, username) {
  return xProxy(cfg, `/2/users/by/username/${encodeURIComponent(username)}`, {
    method: "GET",
    query: {
      "user.fields": "id,name,username,description,public_metrics,verified,created_at"
    },
    feature: "resolve_username"
  });
}

export async function fetchFollowersPage(cfg, userId, { paginationToken = "", maxResults = 10 } = {}) {
  const boundedMax = Math.max(1, Math.min(Number(maxResults || 10), 10));

  return xProxy(cfg, `/2/users/${encodeURIComponent(userId)}/followers`, {
    method: "GET",
    query: {
      max_results: boundedMax,
      pagination_token: paginationToken || undefined,
      "user.fields": "id,name,username,description,public_metrics,verified,created_at"
    },
    feature: "fetch_followers"
  });
}

export async function createPublicPost(cfg, text) {
  return xProxy(cfg, "/2/tweets", {
    method: "POST",
    body: {
      text: String(text || "").slice(0, 280)
    },
    feature: "create_public_post"
  });
}
