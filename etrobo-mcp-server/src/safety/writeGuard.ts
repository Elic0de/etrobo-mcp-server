export function assertReadOnlyOperation(toolName: string): void {
  const blocked = ["write", "update", "delete", "execute", "start", "motor", "stop"];
  if (blocked.some((word) => toolName.toLowerCase().includes(word))) {
    throw new Error(`blocked by read-only safety policy: ${toolName}`);
  }
}

export function assertWriteEnabled(toolName: string): void {
  const enabled = process.env.ETROBO_MCP_ALLOW_WRITE === "1";
  if (!enabled) {
    throw new Error(
      `write operation is disabled: ${toolName}. Set ETROBO_MCP_ALLOW_WRITE=1 to enable.`
    );
  }
}
