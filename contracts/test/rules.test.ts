import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import {
  CLASSIC,
  createAndJoin,
  createTable,
  deployGame,
  getSigners,
  playToFinish,
  PRESET,
  SHORT,
  Signers,
  signerFor,
} from "./helpers";
import type { LiarsDice } from "../types";

// spec-T8: rule enforcement.
describe("rules", function () {
  let s: Signers;
  let game: LiarsDice;

  before(async function () {
    if (!fhevm.isMock) this.skip();
    s = await getSigners();
  });

  beforeEach(async function () {
    ({ game } = await deployGame());
  });

  describe("createTable / joinTable", function () {
    it("rejects a loss limit other than 3 or 5", async function () {
      await expect(game.connect(s.alice).createTable(PRESET, 4, ethers.ZeroAddress)).to.be.revertedWithCustomError(
        game,
        "InvalidLossLimit",
      );
      await expect(game.connect(s.alice).createTable(PRESET, 0, ethers.ZeroAddress)).to.be.revertedWithCustomError(
        game,
        "InvalidLossLimit",
      );
    });

    it("rejects a stake preset outside {10, 50, 100}", async function () {
      await expect(game.connect(s.alice).createTable(20, SHORT, ethers.ZeroAddress)).to.be.revertedWithCustomError(
        game,
        "InvalidStakePreset",
      );
      await expect(game.connect(s.alice).createTable(0, SHORT, ethers.ZeroAddress)).to.be.revertedWithCustomError(
        game,
        "InvalidStakePreset",
      );
    });

    it("accepts every preset and both loss limits", async function () {
      for (const preset of [10, 50, 100]) {
        for (const limit of [SHORT, CLASSIC]) {
          await expect(game.connect(s.alice).createTable(preset, limit, ethers.ZeroAddress)).to.emit(
            game,
            "TableCreated",
          );
        }
      }
    });

    it("rejects the creator joining their own table", async function () {
      const id = await createTable(game, s.alice);
      await expect(game.connect(s.alice).joinTable(id)).to.be.revertedWithCustomError(game, "CannotJoinOwnTable");
    });

    it("rejects joining a table that is not Waiting", async function () {
      const id = await createAndJoin(game, s);
      await expect(game.connect(s.carol).joinTable(id)).to.be.revertedWithCustomError(game, "WrongStatus").withArgs(3); // Active
    });

    it("rejects unknown table ids", async function () {
      await expect(game.connect(s.bob).joinTable(999)).to.be.revertedWithCustomError(game, "TableNotFound");
      await expect(game.getTable(0)).to.be.revertedWithCustomError(game, "TableNotFound");
      await expect(game.connect(s.alice).bid(42, 1, 2)).to.be.revertedWithCustomError(game, "TableNotFound");
    });
  });

  describe("bid", function () {
    let id: bigint;
    beforeEach(async function () {
      id = await createAndJoin(game, s);
    });

    it("rejects a bid by the player not on turn", async function () {
      // Round 1: the creator (alice, index 0) is on turn.
      await expect(game.connect(s.bob).bid(id, 1, 2)).to.be.revertedWithCustomError(game, "NotYourTurn");
    });

    it("rejects a bid by a non-player", async function () {
      await expect(game.connect(s.carol).bid(id, 1, 2)).to.be.revertedWithCustomError(game, "NotAPlayer");
    });

    it("rejects face 1 and face 7", async function () {
      await expect(game.connect(s.alice).bid(id, 1, 1)).to.be.revertedWithCustomError(game, "InvalidFace");
      await expect(game.connect(s.alice).bid(id, 1, 7)).to.be.revertedWithCustomError(game, "InvalidFace");
    });

    it("rejects quantity 0 and quantity above the dice on the table", async function () {
      await expect(game.connect(s.alice).bid(id, 0, 3)).to.be.revertedWithCustomError(game, "InvalidQuantity");
      await expect(game.connect(s.alice).bid(id, 11, 3)).to.be.revertedWithCustomError(game, "InvalidQuantity");
    });

    it("rejects a bid that is not higher", async function () {
      await (await game.connect(s.alice).bid(id, 3, 4)).wait();
      await expect(game.connect(s.bob).bid(id, 3, 4)).to.be.revertedWithCustomError(game, "BidNotHigher");
      await expect(game.connect(s.bob).bid(id, 3, 3)).to.be.revertedWithCustomError(game, "BidNotHigher");
      await expect(game.connect(s.bob).bid(id, 2, 6)).to.be.revertedWithCustomError(game, "BidNotHigher");
    });

    it("accepts more dice of a lower face and the same quantity with a higher face", async function () {
      await (await game.connect(s.alice).bid(id, 3, 4)).wait();
      await expect(game.connect(s.bob).bid(id, 4, 2)).to.emit(game, "BidPlaced");
      await expect(game.connect(s.alice).bid(id, 4, 5)).to.emit(game, "BidPlaced");
    });

    it("after the maximum bid (all dice, face 6) only a challenge is possible", async function () {
      await (await game.connect(s.alice).bid(id, 10, 6)).wait();
      await expect(game.connect(s.bob).bid(id, 10, 6)).to.be.revertedWithCustomError(game, "BidNotHigher");
      await expect(game.connect(s.bob).bid(id, 11, 2)).to.be.revertedWithCustomError(game, "InvalidQuantity");
      await expect(game.connect(s.bob).challenge(id)).to.emit(game, "Challenged");
    });
  });

  describe("challenge", function () {
    it("rejects a challenge before any bid in the round", async function () {
      const id = await createAndJoin(game, s);
      await expect(game.connect(s.alice).challenge(id)).to.be.revertedWithCustomError(game, "NoBidYet");
    });

    it("rejects a challenge by the player not on turn and by a non-player", async function () {
      const id = await createAndJoin(game, s);
      await (await game.connect(s.alice).bid(id, 1, 2)).wait();
      await expect(game.connect(s.alice).challenge(id)).to.be.revertedWithCustomError(game, "NotYourTurn");
      await expect(game.connect(s.carol).challenge(id)).to.be.revertedWithCustomError(game, "NotAPlayer");
    });

    it("rejects bid and challenge while Revealing", async function () {
      const id = await createAndJoin(game, s);
      await (await game.connect(s.alice).bid(id, 1, 2)).wait();
      await (await game.connect(s.bob).challenge(id)).wait();
      await expect(game.connect(s.alice).bid(id, 2, 2))
        .to.be.revertedWithCustomError(game, "WrongStatus")
        .withArgs(4);
      await expect(game.connect(s.alice).challenge(id)).to.be.revertedWithCustomError(game, "WrongStatus").withArgs(4);
    });

    it("rejects challenge and bid on a Finished table", async function () {
      const id = await createAndJoin(game, s);
      await playToFinish(game, id, s);
      const t = await game.getTable(id);
      const anyPlayer = signerFor(s, t.turn);
      await expect(game.connect(anyPlayer).challenge(id))
        .to.be.revertedWithCustomError(game, "WrongStatus")
        .withArgs(5);
      await expect(game.connect(anyPlayer).bid(id, 1, 2))
        .to.be.revertedWithCustomError(game, "WrongStatus")
        .withArgs(5);
    });
  });

  it("zero address is never a player", async function () {
    const id = await createTable(game, s.alice);
    const t = await game.getTable(id);
    expect(t.players[1]).to.eq(ethers.ZeroAddress);
    expect(await game.connect(s.carol).myDice(id)).to.deep.eq([]);
  });
});
