# LiarsDice contract API

Source: `contracts/contracts/LiarsDice.sol`. Solidity 0.8.27, `@fhevm/solidity` 0.11.1, Zama FHEVM on Ethereum Sepolia.
Deployed on Sepolia at `0xdd95901D101eAa8A9BFCF97dBa655114a7d89DBF` (block 12340862), with Zama's `cUSDTMock` (`0x4E7B06D78965594eB5EF5414c357ca21E1554491`) as the stake token. The current address is always in `deployments/sepolia.json`. The source is verified on Sourcify: https://repo.sourcify.dev/11155111/0xdd95901D101eAa8A9BFCF97dBa655114a7d89DBF

The ABI was frozen at the end of spec 001. Spec 002 (stakes and timeouts) adds functions, events and errors and changes three things: the constructor takes the stake token, `createTable` takes an `invitee` (private tables, owner decision 2026-11-22), and `joinTable` now ends in `Funding` instead of rolling.

## Privacy guarantees

- Every die is an `euint8` handle. ACL: the contract and the die's owner only. Nobody else can decrypt a die, before, during or after a challenge.
- Only two kinds of value are ever made publicly decryptable: the count of dice matching a challenged bid (ones are wild), and one yes/no flag per stake saying whether it arrived in full.
- No branch depends on an encrypted value, and no event carries a die value or a die handle.

## Types

```solidity
enum Status { None, Waiting, Funding, Active, Revealing, Finished, Cancelled }
//            0     1        2        3       4          5         6
```

`Funding`: both stakes collected, waiting for `confirmStakes`. `Cancelled`: refunded, by `cancelTable`, a failed stake check or `refundStuck`.

`TableView` (returned by `getTable`):

| Field | Type | Meaning |
| --- | --- | --- |
| `players` | `address[2]` | `[creator, opponent]`; the opponent is `address(0)` until join |
| `status` | `Status` | see above |
| `statusSince` | `uint64` | timestamp of the last status change |
| `stakePreset` | `uint8` | 10, 50 or 100 |
| `lossLimit` | `uint8` | 3 (short) or 5 (classic) |
| `diceLeft` | `uint8[2]` | dice each player still has |
| `round` | `uint32` | 1-based, 0 before the match starts |
| `starter` | `uint8` | player index (0 or 1) who bids first this round |
| `turn` | `uint8` | player index on turn |
| `bidQty`, `bidFace` | `uint8` | current bid; `bidQty == 0` means no bid yet this round |
| `bidder` | `uint8` | player index of the last bidder |
| `deadline` | `uint64` | move deadline (`block.timestamp + 600` at round start and after each bid) |
| `challenger` | `uint8` | player index who challenged (valid while `Revealing` and after) |
| `countHandle` | `bytes32` | public handle of the last challenge count (0 before the first challenge) |
| `winner` | `address` | set when `Finished` |
| `settled` | `bool` | true once the bank was paid or the stakes were refunded |
| `stakeOkHandles` | `bytes32[2]` | public handles of the two "stake arrived in full" flags |
| `invitee` | `address` | the only address allowed to join; `address(0)` for an open table |

## Functions

| Function | Caller | Effect |
| --- | --- | --- |
| `createTable(uint8 stakePreset, uint8 lossLimit, address invitee) returns (uint256 tableId)` | anyone with operator rights given to the game on the token | Pulls `stakePreset * UNIT` from the caller. New table in `Waiting`. `invitee == address(0)`: an open table listed by `openTables`. Any other address: a private table that only `invitee` may join, never listed. |
| `joinTable(uint256 tableId)` | anyone except the creator; for a private table only its invitee | Pulls the same stake, opponent set, table removed from `openTables`, status `Funding`. No dice yet. |
| `confirmStakes(uint256 tableId, bool ok0, bool ok1, bytes decryptionProof)` | anyone | In `Funding`: verifies both public stake flags with `FHE.checkSignatures`. Both true: `Active`, round 1 rolled (10 dice), the creator bids first. Otherwise every stake that arrived is returned and the table is `Cancelled`. |
| `cancelTable(uint256 tableId)` | the creator | In `Waiting`: refunds the creator's stake, `Cancelled`. |
| `claimTimeout(uint256 tableId)` | the player not on turn | In `Active` after the move deadline: the caller wins and receives the bank, `Finished`. |
| `refundStuck(uint256 tableId)` | either player | In `Funding` or `Revealing` for more than 24 hours: returns every stake that arrived, `Cancelled`. |
| `bid(uint256 tableId, uint8 quantity, uint8 face)` | player on turn | Stores the bid, flips the turn, resets the deadline. |
| `challenge(uint256 tableId)` | player on turn, after a bid | Computes the encrypted count over both players' dice, makes it publicly decryptable, status `Revealing`. |
| `resolve(uint256 tableId, uint8 count, bytes decryptionProof)` | anyone | Verifies the KMS proof with `FHE.checkSignatures`. If `count >= bidQty` the challenger loses a die, otherwise the bidder. Then either the next round is rolled (the loser starts) or the match is `Finished` and the winner receives the bank. |
| `getTable(uint256 tableId) view returns (TableView)` | anyone | Public state. |
| `myDice(uint256 tableId) view returns (bytes32[])` | a player | Handles of the caller's own dice for the current round (length `diceLeft`). Empty for non-players and before round 1. Call it with `from` set to the player. |
| `openTables(uint256 offset, uint256 limit) view returns (uint256[] ids, uint256 total)` | anyone | Paged list of tables in `Waiting`. |
| `tableCount() view returns (uint256)` | anyone | Highest table id. |
| `MOVE_TIMEOUT() view returns (uint64)` | anyone | 600 seconds. |
| `STARTING_DICE() view returns (uint8)` | anyone | 5. |
| `STUCK_TIMEOUT() view returns (uint64)` | anyone | 86 400 seconds. |
| `TOKEN() view returns (address)`, `UNIT() view returns (uint64)` | anyone | The stake token and its base units per whole token. |

Bid rules: `face` is 2..6; `quantity` is 1..`diceLeft[0] + diceLeft[1]`; a raise must be more dice of any face, or the same quantity with a higher face.

## Events

| Event | Fields |
| --- | --- |
| `TableCreated` | `tableId` (indexed), `creator` (indexed), `stakePreset`, `lossLimit` |
| `Joined` | `tableId` (indexed), `opponent` (indexed) |
| `RoundStarted` | `tableId` (indexed), `round`, `starter`, `diceLeft0`, `diceLeft1`, `deadline` |
| `BidPlaced` | `tableId` (indexed), `bidder`, `quantity`, `face`, `deadline` |
| `Challenged` | `tableId` (indexed), `challenger`, `countHandle` (public handle, not a value) |
| `Resolved` | `tableId` (indexed), `round`, `count` (the public count), `bidWasTrue`, `loser` |
| `MatchFinished` | `tableId` (indexed), `winner` (indexed) |
| `StakeCollected` | `tableId` (indexed), `player` (indexed) |
| `StakesConfirmed` | `tableId` (indexed) |
| `StakeRefunded` | `tableId` (indexed), `player` (indexed) |
| `TableCancelled` | `tableId` (indexed) |
| `BankPaid` | `tableId` (indexed), `winner` (indexed) |
| `TimeoutClaimed` | `tableId` (indexed), `winner` (indexed) |
| `PublicDecryptionVerified` | emitted by the FHE library inside `resolve` (`handlesList = [countHandle]`, `abiEncodedCleartexts = abi.encode(count)`) and once per table inside `confirmStakes` (the two stake flags, `abi.encode(ok0, ok1)`) |

## Errors

| Error | When |
| --- | --- |
| `TableNotFound()` | unknown table id |
| `WrongStatus(Status actual)` | the action is not allowed in the table's status |
| `InvalidLossLimit()` | `lossLimit` not 3 or 5 |
| `InvalidStakePreset()` | `stakePreset` not 10, 50 or 100 |
| `CannotJoinOwnTable()` | the creator tries to join |
| `NotAPlayer()` | the caller is not a player of this table |
| `NotYourTurn()` | the caller is a player but not on turn |
| `InvalidFace()` | face outside 2..6 |
| `InvalidQuantity()` | quantity 0 or above the dice on the table |
| `BidNotHigher()` | the bid does not raise the current one |
| `NoBidYet()` | challenge before any bid in the round |
| `InvalidToken()` | the constructor got the zero token address |
| `OperatorNotSet()` | the caller has not made the game an operator on the token |
| `NotCreator()` | `cancelTable` by someone other than the creator |
| `DeadlineNotPassed()` | `claimTimeout` before the move deadline |
| `NotStuckYet()` | `refundStuck` before 24 hours |
| `NotInvited()` | someone other than the invitee joins a private table |
| `CannotInviteSelf()` | the creator names themselves as invitee |
| `Reentrancy()` | a re-entrant call during a token transfer |
| `InvalidKMSSignatures()` | from the FHE library: the decryption proof does not match the stored count handle and the given count |

## Client flows

**See your own dice** (only the owner can do this):
1. `handles = myDice(tableId)` with `from = player`.
2. `keypair = instance.generateKeypair()`, `eip712 = instance.createEIP712(keypair.publicKey, [gameAddress], start, durationDays)`, then the wallet signs it.
3. `instance.userDecrypt(handles.map(h => ({ handle: h, contractAddress: gameAddress })), keypair.privateKey, keypair.publicKey, signature, [gameAddress], player, start, durationDays)`.

**Stakes** (each player once): `token.setOperator(gameAddress, until)`. After `Joined`: read `stakeOkHandles` from `getTable`, `publicDecrypt` both, call `confirmStakes(tableId, ok0, ok1, decryptionProof)` (anyone may).

**Finish a challenge** (anyone):
1. `countHandle` from the `Challenged` event or `getTable`.
2. `{ clearValues, decryptionProof } = await instance.publicDecrypt([countHandle])`.
3. `resolve(tableId, clearValues[countHandle], decryptionProof)`.

## Cost (local mock, spike S5)

Measured for spec 001. In spec 002 the 10-dice roll moved from `joinTable` to `confirmStakes`; `contracts/test/hcu.test.ts` records the current numbers.

| Call | Gas | HCU | HCU depth |
| --- | --- | --- | --- |
| `joinTable` (rolls 10 dice) | ≈ 3.0 M | 11 540 000 | 382 000 |
| `challenge` (10 dice) | ≈ 0.76 M | 2 682 064 | 486 000 |
| `resolve` + roll 9 dice | ≈ 2.6 M | 10 386 000 | 382 000 |

Limits per transaction: 20 000 000 HCU and 5 000 000 HCU depth.

## Cost and latency on Sepolia (spikes S4 and S5, 2026-11-17)

| Call | Gas | HCU | HCU depth |
| --- | --- | --- | --- |
| deploy | 16 472 600 | – | – |
| `createTable` | ≈ 0.70 M | 0 | 0 |
| `joinTable` (rolls 10 dice) | ≈ 6.70 M | 11 540 000 | 382 000 |
| `bid` | ≈ 0.04 M | 0 | 0 |
| `challenge` (10 dice) | ≈ 1.36 M | 2 682 064 | 486 000 |
| `resolve` + roll 9 dice | ≈ 5.32 M | 10 386 000 | 382 000 |

HCU match the local mock exactly. Gas on Sepolia is higher than on the local Hardhat network (`cancun` rules).

| Decryption (20 samples, polled every 2 s) | Median | p90 |
| --- | --- | --- |
| Public decryption of the count, from the mined `challenge` to a ready proof | 4.3 s | 4.4 s |
| User decryption of one player's dice (keypair, EIP-712 signature, `userDecrypt`) | 6.5 s | 6.6 s |

Raw numbers: `deployments/spikes-s4-s5.sepolia.json`.

## Bids signed off-chain

Bidding needs no transaction. A bid is an EIP-712 message:

```
Bid(uint256 tableId,uint32 round,uint32 seq,uint8 quantity,uint8 face,uint8 prevQuantity,uint8 prevFace)
domain: name "LiarsDice", version "1", chainId 11155111, verifyingContract = the game
```

`seq` counts the bids of a round from 1; odd bids are the round starter's. `prevQuantity` and
`prevFace` name the bid being answered (0, 0 for the first). Players exchange signed bids through a
relay (the bot service, `POST /bids` and `GET /bids`); the relay cannot forge a bid.

| Function | Who | What |
| --- | --- | --- |
| `challengeSigned(tableId, bid)` | the player who did not sign `bid` | Posts the opponent's signed bid and challenges it in one transaction |
| `bidSigned(tableId, bid)` | anyone holding the signature; the bidder needs none | Posts a signed bid, which starts the other player's 10-minute clock. It may not jump over the other player's turn |
| `bid`, `challenge` | the player on turn | The on-chain forms still work and share the numbering |
| `resolve(tableId, count, proof)` | the challenged bidder at once; anyone after `REFUTE_WINDOW` (60 s) | Finishes the reveal |
| `refute(tableId, bid)` | anyone, while revealing | Proves the challenge stale: `bid` is the challenger's own signed answer to the challenged bid (`seq` + 1, `prev` = that bid). The challenger loses the die |
| `setAutoJoin(bool)` | any address | Opts in to being seated inside `createTable` when invited (the house bot). The contract must already be its token operator |

Why the refute window: with bids off-chain, a challenger could pick an older bid of the opponent
that they had already raised over. The opponent holds the challenger's signed raise and shows it.

Clocks: the contract's deadline runs for the player on turn as the chain knows it. A client posts
its own bid on-chain if the opponent has not answered within 30 seconds.
