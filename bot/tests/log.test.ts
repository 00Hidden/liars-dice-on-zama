import { describe, expect, it } from "vitest";
import { formatLine, LOG_KEYS } from "../src/log";

describe("logger (FR-006)", () => {
  it("keeps only the LogLine keys", () => {
    const line = JSON.parse(
      formatLine("info", { tableId: 7n, action: "bid", txHash: "0xabc", dice: [1, 2, 3] } as never, 1000),
    ) as Record<string, unknown>;
    expect(Object.keys(line).sort()).toEqual(["action", "level", "tableId", "ts", "txHash"]);
    expect(line.tableId).toBe("7");
    for (const k of Object.keys(line)) expect(LOG_KEYS).toContain(k);
  });

  it("cuts long errors to 200 characters", () => {
    const line = JSON.parse(formatLine("error", { error: "x".repeat(500) }, 1)) as { error: string };
    expect(line.error.length).toBe(200);
  });

  it("only accepts strings for action and error", () => {
    const line = JSON.parse(formatLine("info", { action: { face: 6 } } as never, 1)) as Record<string, unknown>;
    expect(line.action).toBeUndefined();
  });
});
