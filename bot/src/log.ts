// Fixed-key logger (spec 006 FR-006, data-model.md LogLine). Only these keys ever reach the output,
// and only as plain strings, so a die value, the permit or the key cannot be logged by accident.
export const LOG_KEYS = ["ts", "level", "tableId", "action", "txHash", "error"] as const;

export type Level = "info" | "warn" | "error";
export type LogFields = { tableId?: bigint; action?: string; txHash?: string; error?: string };

export function formatLine(level: Level, fields: LogFields, now: number = Date.now()): string {
  const out: Record<string, string> = { ts: new Date(now).toISOString(), level };
  if (typeof fields.tableId === "bigint") out.tableId = fields.tableId.toString();
  if (typeof fields.action === "string") out.action = fields.action.slice(0, 40);
  if (typeof fields.txHash === "string" && /^0x[0-9a-fA-F]+$/.test(fields.txHash)) out.txHash = fields.txHash;
  if (typeof fields.error === "string") out.error = fields.error.slice(0, 200);
  return JSON.stringify(out);
}

export function log(level: Level, fields: LogFields): void {
  const line = formatLine(level, fields);
  if (level === "error") console.error(line);
  else console.log(line);
}

/** A short, value-free description of an error: its name and first line only. */
export function errorText(e: unknown): string {
  if (e && typeof e === "object") {
    const o = e as { shortMessage?: unknown; name?: unknown; message?: unknown };
    const msg = typeof o.shortMessage === "string" ? o.shortMessage : typeof o.message === "string" ? o.message : "";
    const name = typeof o.name === "string" ? o.name : "Error";
    return `${name}: ${msg.split("\n")[0] ?? ""}`;
  }
  return String(e);
}
