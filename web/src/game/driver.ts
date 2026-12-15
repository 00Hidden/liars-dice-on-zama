// The one interface between a game source and the screen host.
import { useSyncExternalStore } from "react";
import type { GameScreenProps } from "@/game-screen/types";

export const PRACTICE_NOTICE = "Practice mode: no encryption and no stakes. The real game runs on-chain.";

export type DriverStatus =
  | { kind: "ok" }
  | { kind: "practice"; notice: typeof PRACTICE_NOTICE }
  | {
      kind: "needs-action";
      action:
        "connect" | "switch-network" | "get-gas" | "get-tokens" | "join" | "confirm-stakes" | "claim-win";
    }
  | { kind: "error"; message: string; fix: string }
  | { kind: "cancelled"; refunded: boolean }
  | { kind: "stuck"; canRefund: boolean };

export interface TableDriver {
  /** Current props for the screen. Opponent dice values are never part of them. */
  props(): GameScreenProps;
  /** Status shown around the screen, not inside it. */
  status(): DriverStatus;
  /** Notifies on every change of props() or status(). Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

/** Current props and status of a driver; re-renders on every change. */
export function useDriver(driver: TableDriver): { props: GameScreenProps; status: DriverStatus } {
  const props = useSyncExternalStore(
    (l) => driver.subscribe(l),
    () => driver.props(),
    () => driver.props(),
  );
  const status = useSyncExternalStore(
    (l) => driver.subscribe(l),
    () => driver.status(),
    () => driver.status(),
  );
  return { props, status };
}
