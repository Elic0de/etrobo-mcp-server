import fs from "node:fs";
import path from "node:path";

export interface AuditEvent {
  event: string;
  at: string;
  [key: string]: unknown;
}

export class AuditLogger {
  private readonly logPath: string;

  constructor(repoRoot: string) {
    const dir = path.join(repoRoot, "logs", "mcp");
    fs.mkdirSync(dir, { recursive: true });
    this.logPath = path.join(dir, "audit.log");
  }

  log(event: string, details: Record<string, unknown> = {}): void {
    const record: AuditEvent = {
      event,
      at: new Date().toISOString(),
      ...details,
    };
    fs.appendFileSync(this.logPath, `${JSON.stringify(record)}\n`, "utf-8");
  }

  flush(): void {
    // appendFileSync is synchronous; kept for watchdog contract.
  }

  get path(): string {
    return this.logPath;
  }
}
