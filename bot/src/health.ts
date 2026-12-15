// /health (spec 006 FR-004, contracts/bot-service.md): Node's own http server, no framework.
import { createServer, type Server } from "node:http";
import type { Address } from "viem";
import type { Drip } from "./drip";
import { UNIT } from "./config";

/** 0.05 ETH for gas (research R6). */
import { parseSubmission, type Relay } from "./relay";
import type { TableView } from "./core";

export const MIN_ETH = 5n * 10n ** 16n;
/** One top stake (research R7). */
export const MIN_TOKENS = 100n * UNIT;
/** A pass may wait for a transaction and a decryption; longer than this means the loop is stuck. */
export const STALL_SECONDS = 240;

export type HealthInput = {
  address: Address;
  lastLoopAt: number;
  lastLoopOk: boolean;
  eth: bigint | null;
  tokens: bigint | null;
  activeTables: number;
};

export type Health = { ok: boolean; address: Address; reasons: string[]; activeTables: number; lastLoopAt: number };

export function healthOf(s: HealthInput, now: number): Health {
  const reasons: string[] = [];
  if (now - s.lastLoopAt > STALL_SECONDS) reasons.push("loop-stalled");
  if (s.eth === null || s.eth < MIN_ETH) reasons.push("low-eth");
  if (s.tokens === null || s.tokens < MIN_TOKENS) reasons.push("low-tokens");
  if (!s.lastLoopOk) reasons.push("rpc-error");
  return { ok: reasons.length === 0, address: s.address, reasons, activeTables: s.activeTables, lastLoopAt: s.lastLoopAt };
}

export function serveHealth(
  port: number,
  allowedOrigins: readonly string[],
  read: () => HealthInput,
  drip: Drip | null = null,
  bids: BidRoutes | null = null,
): Server {
  const server = createServer((req, res) => {
    const origin = req.headers.origin;
    if (origin && allowedOrigins.includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST");
      res.setHeader("Access-Control-Allow-Headers", "authorization, content-type");
    }
    const path = (req.url ?? "").split("?")[0];
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === "POST" && path === "/drip") {
      // A broken request (aborted body, RPC error) must never take the whole bot down.
      handleDrip(req, res, drip).catch(() => {
        if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, reason: "error" }));
      });
      return;
    }
    if (bids && path === "/bids" && (req.method === "GET" || req.method === "POST")) {
      handleBids(req, res, bids).catch(() => {
        if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, reason: "error" }));
      });
      return;
    }
    if (req.method === "GET" && path === "/health") {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(healthOf(read(), Math.floor(Date.now() / 1000))));
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not found");
  });
  server.listen(port);
  return server;
}

/** What the server needs to relay signed bids (bot/src/relay.ts). */
export type BidRoutes = {
  relay: Relay;
  readTable: (id: bigint) => Promise<TableView>;
  /** Lets the bot answer a new bid before the response goes out. */
  react: (id: bigint) => Promise<void>;
  isChallenging: (id: bigint, round: number) => boolean;
};

/**
 * GET /bids?table=ID&round=N lists the round's signed bids. POST /bids hands one in; the answer
 * already carries the bot's reply when the bot is the opponent. Bids are public: no login.
 */
async function handleBids(
  req: import("node:http").IncomingMessage,
  res: import("node:http").ServerResponse,
  r: BidRoutes,
) {
  const reply = (status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
  };
  if (req.method === "GET") {
    const q = new URL(req.url ?? "", "http://x").searchParams;
    const table = q.get("table") ?? "";
    const round = Number(q.get("round"));
    if (!/^\d{1,12}$/.test(table) || !Number.isInteger(round) || round < 0) return reply(400, { ok: false, reason: "bad-query" });
    const id = BigInt(table);
    return reply(200, { ok: true, bids: r.relay.list(id, round), challenging: r.isChallenging(id, round) });
  }
  let raw = "";
  for await (const chunk of req) {
    raw += String(chunk);
    if (raw.length > 2048) return reply(413, { ok: false, reason: "too-large" });
  }
  const sub = parseSubmission(raw);
  if (!sub) return reply(400, { ok: false, reason: "bad-json" });
  const result = await r.relay.submit(sub.tableId, sub.round, sub.bid, await r.readTable(sub.tableId));
  if (result.ok) await r.react(sub.tableId);
  reply(result.ok ? 200 : 409, {
    ...result,
    bids: r.relay.list(sub.tableId, sub.round),
    challenging: r.isChallenging(sub.tableId, sub.round),
  });
}

async function handleDrip(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, drip: Drip | null) {
  const reply = (status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
  };
  if (!drip) return reply(503, { ok: false, reason: "drip-off" });
  const auth = req.headers.authorization ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  let raw = "";
  for await (const chunk of req) {
    raw += String(chunk);
    if (raw.length > 1024) return reply(413, { ok: false, reason: "too-large" });
  }
  let address = "";
  try {
    const body = JSON.parse(raw) as { address?: unknown };
    address = typeof body.address === "string" ? body.address : "";
  } catch {
    return reply(400, { ok: false, reason: "bad-json" });
  }
  const r = await drip.handle(token, address);
  reply(r.status, r.body);
}
