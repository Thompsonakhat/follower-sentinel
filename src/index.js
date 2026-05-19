import "dotenv/config";

function bootErr(err) {
  return err?.response?.data?.error?.message || err?.response?.data?.message || err?.message || String(err);
}

process.on("unhandledRejection", (err) => {
  console.error("[fatal] unhandled rejection", { error: bootErr(err) });
  process.exit(1);
});

process.on("uncaughtException", (err) => {
  console.error("[fatal] uncaught exception", { error: bootErr(err) });
  process.exit(1);
});

async function boot() {
  try {
    console.log("[boot] Follower Sentinel starting");

    const { loadConfig, assertRequiredConfig } = await import(new URL("./lib/config.js", import.meta.url));
    const { log } = await import(new URL("./lib/logger.js", import.meta.url));
    const { connectDb, closeDb, ensureIndexes } = await import(new URL("./db/connection.js", import.meta.url));
    const { startMonitorService } = await import(new URL("./services/monitorService.js", import.meta.url));

    const cfg = loadConfig();

    log.info("boot env sanity", {
      platform: "x",
      cookmybotsXEndpointSet: Boolean(cfg.COOKMYBOTS_X_ENDPOINT),
      cookmybotsXKeySet: Boolean(cfg.COOKMYBOTS_X_KEY),
      mongodbUriSet: Boolean(cfg.MONGODB_URI),
      monitoredUsernamesSet: cfg.MONITORED_X_USERNAMES.length > 0,
      pollIntervalMs: cfg.POLL_INTERVAL_MS,
      minPollIntervalMs: cfg.MIN_POLL_INTERVAL_MS
    });

    assertRequiredConfig(cfg);

    const db = await connectDb(cfg.MONGODB_URI);
    await ensureIndexes(db);

    const shutdown = async (signal) => {
      log.info("shutdown requested", { signal });
      await closeDb();
      process.exit(0);
    };

    process.once("SIGTERM", () => {
      shutdown("SIGTERM").catch((err) => {
        console.error("[shutdown] failed", { error: bootErr(err) });
        process.exit(1);
      });
    });

    process.once("SIGINT", () => {
      shutdown("SIGINT").catch((err) => {
        console.error("[shutdown] failed", { error: bootErr(err) });
        process.exit(1);
      });
    });

    await startMonitorService(cfg, db);
  } catch (err) {
    const message = bootErr(err);
    console.error("[boot] failed", { error: message });

    if (err?.code === "ERR_MODULE_NOT_FOUND") {
      console.error("[boot] module not found; check that all src imports exist and include .js extensions");
    }

    process.exit(1);
  }
}

boot();
