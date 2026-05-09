import type { AuditLogger } from "./audit/auditLogger.js";

interface WatchdogDeps {
  audit: AuditLogger;
  stopMission: () => Promise<void>;
  closeRemoteConnection: () => Promise<void>;
  emergencyStop: () => Promise<void>;
}

export function installWatchdog(deps: WatchdogDeps): void {
  let shuttingDown = false;

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;

    deps.audit.log("watchdog_signal", { signal });
    try {
      await deps.stopMission();
      await deps.closeRemoteConnection();
    } catch (error) {
      deps.audit.log("watchdog_cleanup_error", {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    if (signal === "SIGINT" || signal === "SIGTERM") {
      try {
        await deps.emergencyStop();
      } catch (error) {
        deps.audit.log("watchdog_emergency_stop_error", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    deps.audit.log("watchdog_shutdown_complete");
    deps.audit.flush();
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });

  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
}
