import type { Address, Hex } from "viem";
import type { Bid } from "@/game-screen/types";

/** Contract Status enum (docs/contract-api.md). */
export const Status = {
  None: 0,
  Waiting: 1,
  Funding: 2,
  Active: 3,
  Revealing: 4,
  Finished: 5,
  Cancelled: 6,
} as const;

/** `getTable` as viem returns it. */
export type TableView = {
  players: readonly [Address, Address];
  status: number;
  statusSince: bigint;
  stakePreset: number;
  lossLimit: number;
  diceLeft: readonly [number, number];
  round: number;
  starter: number;
  turn: number;
  bidQty: number;
  bidFace: number;
  bidder: number;
  deadline: bigint;
  challenger: number;
  countHandle: Hex;
  winner: Address;
  settled: boolean;
  stakeOkHandles: readonly [Hex, Hex];
  invitee: Address;
  bidSeq: number;
};

/** The last `Resolved` event of a table. */
export type Resolved = { round: number; count: number; bidWasTrue: boolean; loser: 0 | 1; bid: Bid };
