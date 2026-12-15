// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import GameScreen2D from "@/game-screen/2d/GameScreen2D";
import type { GameScreenProps } from "@/game-screen/types";

const noop = () => undefined;
function props(over: Partial<GameScreenProps>): GameScreenProps {
  return {
    phase: "bidding",
    round: 1,
    myDiceCount: 5,
    opponentDiceCount: 4,
    lossLimit: 3,
    myDice: [2, 3, 3, 5, 1],
    currentBid: null,
    lastBidder: null,
    turn: "me",
    pending: false,
    canFinishReveal: false,
    deadline: null,
    roundResult: null,
    matchResult: null,
    onLook: noop,
    onBid: noop,
    onChallenge: noop,
    onFinishReveal: noop,
    ...over,
  };
}

describe("2D screen", () => {
  afterEach(cleanup);

  it("shows the opponent only as a count", () => {
    render(<GameScreen2D {...props({})} />);
    expect(screen.getByText(/Opponent: 4 dice under the cup/)).toBeTruthy();
  });

  it("shows no face value while the player's dice are unknown", () => {
    const { container } = render(<GameScreen2D {...props({ phase: "locked", myDice: null })} />);
    expect(container.querySelectorAll('[role="img"]')).toHaveLength(0);
    expect(screen.getByText("Hidden until you throw.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Throw your dice" })).toBeTruthy();
  });

  it("disables faces that would not raise the current bid", () => {
    render(<GameScreen2D {...props({ currentBid: { quantity: 3, face: 4 }, lastBidder: "opponent" })} />);
    // The picker starts at the lowest raise, 3 × 5: faces 2, 3 and 4 at quantity 3 are not raises.
    expect((screen.getByRole("button", { name: "face 4" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "face 5" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByRole("button", { name: "Bid 3 × 5" })).toBeTruthy();
  });

  it("shows no countdown while revealing", () => {
    render(
      <GameScreen2D {...props({ phase: "revealing", deadline: Math.floor(Date.now() / 1000) + 300 })} />,
    );
    expect(screen.queryByText(/left$/)).toBeNull();
    expect(screen.getByText("Counting under the cups…")).toBeTruthy();
  });
});
