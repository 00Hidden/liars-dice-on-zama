# Liar's Dice on Zama

Two-player Liar's Dice in which every die stays encrypted on-chain. Built on Zama FHEVM, played on
Ethereum Sepolia, with stakes in a confidential ERC-7984 token. Entry for the Zama Developer Program,
Season 5, "Confidential Gaming".

- **Play:** https://liars-dice-zama-web.fly.dev
- **Contract (Sepolia):** [`0xdd95901D101eAa8A9BFCF97dBa655114a7d89DBF`](https://repo.sourcify.dev/11155111/0xdd95901D101eAa8A9BFCF97dBa655114a7d89DBF), source verified on Sourcify
- **Stake token:** Zama's `cUSDTMock`, `0x4E7B06D78965594eB5EF5414c357ca21E1554491` (ERC-7984 wrapper of a free test ERC-20)

Everything runs on a test network. No real money is involved.

## The game

Each player has five dice that only they can see. Players take turns bidding on how many dice of one
face there are on the whole table ("three fives"). Every bid must be higher than the last. Instead of
bidding, a player may say "I don't believe you". Then the dice are counted: if the bid was true, the
challenger loses a die, otherwise the bidder does. The loser starts the next round. Whoever loses the
agreed number of dice (three or five) loses the match and the stake. Full rules: [docs/game-rules.md](docs/game-rules.md).

## Why this game needs FHE

Liar's Dice is a game about hidden information. On a transparent chain there is nowhere to put the
dice:

- If the dice are stored in the clear, the opponent reads them from the chain and bluffing is over.
- If a server holds them, the players must trust the server not to peek or cheat.
- Commit-and-reveal does not help either: the dice would have to be rolled by the players themselves
  (so they can choose them), and counting a challenge would reveal every die, not just the one number
  the rules call for.

With FHEVM the contract itself rolls the dice as encrypted numbers, nobody chooses them, and the
contract counts matching dice on ciphertext. A challenge reveals exactly one number: how many dice
show the challenged face. Dice that did not match stay secret, even after the match.

## How it uses Zama

| What | How |
| --- | --- |
| Rolling | `FHE.randEuint8(8)` inside the contract, with rejection sampling to get a fair 1 to 6 ([docs/fairness.md](docs/fairness.md)) |
| Who can see a die | Only its owner and the contract: `FHE.allow(die, owner)`. The owner decrypts with a signed permit through the Zama relayer (`userDecrypt`) |
| A challenge | The contract adds up `FHE.eq(die, face)` over all dice on ciphertext, marks only the sum with `FHE.makePubliclyDecryptable`, and accepts the decrypted count only with a valid proof (`FHE.checkSignatures`) |
| Instant bids | A bid is an EIP-712 message. The contract accepts the opponent's signed bid with the challenge (`challengeSigned`), so honest play needs one transaction per round. A challenger who picks a bid they had already raised over is refuted with their own signature (`refute`) ([docs/contract-api.md](docs/contract-api.md)) |
| Stakes | ERC-7984 `confidentialTransferFrom` into the contract. Whether the full stake arrived is an encrypted flag that is checked the same way before the first roll |
| No leaks through behaviour | No branch or revert depends on a secret; events carry no values ([docs/privacy-model.md](docs/privacy-model.md)) |

## How to play

1. Open the site and sign in with an email or a wallet. A game wallet is created for you and filled
   with free test gas and test tokens; no faucet and no pop-ups during play.
2. The guest walks in and shakes your hand. Then place your chip: play **the bot**, or create a table
   and send its link to **a friend**.
3. A friend who opens the link sees the same room and an invitation card. They sign in, the guest
   greets them too, and they are seated; the match starts by itself about ten seconds later.
4. Press "Throw your dice". Your dice are decrypted in your browser and land on the table.
5. Raise the bid or say "I don't believe you". Bids are instant: each one is a message signed by
   your game wallet, not a transaction, and the bot answers in a fraction of a second. Only "I
   don't believe you" goes on-chain, together with the opponent's signed bid, and the count comes
   back about two blocks later.

New to the game? "How to play" under the scorecard at the table gives the rules in five lines and
says what the encryption hides.

The bot is an ordinary second player with its own address. It decrypts only its own dice through its
own permit and never sees yours.

## What makes it comfortable

- **No wallet pop-ups.** Every player gets an embedded game wallet that signs silently. An external
  wallet, if you use one, is only the login.
- **No faucet.** The bot service sends a new game wallet a little test ETH and wraps confidential
  test tokens straight to it, once per account.
- **Fast.** A match against the bot starts about ten seconds after you place your chip, a bid is
  answered in under a second, and a challenge is counted in 20 to 30 seconds (two Sepolia blocks).
- **Nothing to press between steps.** The stake check and the reveal are sent for the players (by
  the bot service, with the players' own clients as the fallback).

## Repository

```
contracts/   Hardhat project (Zama FHEVM template): LiarsDice.sol, lib/DiceMath.sol, tests
web/         Next.js app: sign-in card, intro clip, table choice, invitation, the game screen
             (3D dice over painted plates, and a plain 2D screen)
bot/         Node service: the bot opponent, the relay for signed bids, the stake-check helper,
             the test-gas drip and a health endpoint
docs/        Game rules, privacy model, fairness, contract API
deployments/ Public addresses
```

Tests: 102 for the contract (privacy: nobody but the owner can decrypt a die and no event or view
leaks a value; fairness: 10 000 rolls, chi-square; rules, stakes, timeouts, signed bids and the
refutation of a stale challenge), 66 for the web app and 28 for the bot. Full matches against the bot
and between two players were also played through real browsers on the live site.

## Run it locally

Node 22. Copy `.env.example` to `.env` in the repository root and fill it in (a Sepolia RPC URL, a
Privy app id, throwaway test keys).

```bash
# Contract tests (local FHEVM mock)
cd contracts && npm ci && npm test

# Web app on http://localhost:3000
cd web && npm ci && npm run dev
npm test          # unit tests

# Bot opponent
cd bot && npm ci && npm run dev
npm test
```

## Trust model and known limits

- Decryption relies on Zama's threshold network (honest-majority assumption). The game is not
  trustless against that network.
- Bids travel through a relay run with the bot service. It cannot forge or alter a bid, but if it
  is down the app falls back to posting bids on-chain, one block each.
- A stale challenge can be refuted only for 60 seconds, and only if the challenged player's client
  is online. After that the challenge is resolved on the bid as challenged.
- Timeouts follow the rules strictly: a player who does not move within 10 minutes loses the match.
  That includes the creator of an open table who walks away after someone joins. If Zama's relayer is
  down, a player cannot see their dice but the clock still runs.
- A player without tokens can join an open table; the stake check then cancels it and refunds the
  other player. No funds are lost, only time and gas.
- A die's face has a documented bias of about 0.03 percentage points towards 1 and 2
  ([docs/fairness.md](docs/fairness.md)).

## License

MIT. See [LICENSE](LICENSE). `contracts/LICENSE-template` is the licence of Zama's Hardhat template,
which the contracts project started from.
