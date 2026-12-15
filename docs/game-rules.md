# Game rules (authoritative)

## Players and setup
- Two players. Each starts with 5 dice.
- The table creator chooses:
  - stake preset: 10, 50 or 100 test tokens (public, both players put the same amount in)
  - match length: **short** (default, a player loses the match after losing 3 dice) or **classic** (after losing all 5)
- Move timeout is fixed: 10 minutes per move.

- The creator may name the opponent's address. Then only that address may join, and the table is not listed among open tables (a private table).

## Round
1. The contract rolls every remaining die of both players, encrypted. Each player can decrypt only their own dice.
2. The first bidder of round 1 is the table creator. In later rounds it is the loser of the previous round.
3. On their turn a player either **raises the bid** or **challenges** ("I don't believe you").
4. A bid is (quantity, face): "at least `quantity` dice on the whole table show `face` or are ones".
   - `face` is 2, 3, 4, 5 or 6. Ones cannot be bid. Ones are always wild: they count as any face.
   - `quantity` is at least 1 and at most the total number of dice on the table.
   - A raise must be higher than the previous bid: more dice of any face, or the same quantity with a higher face.
5. A challenge is not allowed before the first bid.

## Challenge
- The contract counts, over the dice of both players, the dice equal to the bid's face or equal to 1.
- Only that count is decrypted publicly. Nobody sees any die.
- If count >= quantity the bid was true: the challenger loses one die. Otherwise the bidder loses one die.
- The loser of the round starts the next round. Dice are rolled again, so what a revealed count says about earlier dice is useless.
- If a player has now lost as many dice as the match length allows, they lose the match and the other player wins the bank.

## Timeouts and cancellation
- If the player whose turn it is does not act within 10 minutes, the other player may claim the win and the bank. This includes the first bid of the match: the creator's clock starts when the opponent's stake is confirmed.
- While a challenge is waiting for decryption anyone may finish it with the decryption proof, so nobody can stall by not revealing.
- Emergency exit: if a table waits for a decryption (stake confirmation or challenge count) for more than 24 hours, either player may close it and every stake that arrived is returned. This only covers an outage of the decryption network.
- The creator may cancel a table before an opponent joins and gets the stake back.

## Stakes
- Test confidential token (ERC-7984). Amounts are public presets; balances stay confidential.
- Creator pays the stake when creating the table, the opponent when joining. The winner receives both stakes.
- A confidential transfer with too small a balance does not fail; it moves 0. So after the opponent joins, the contract publicly decrypts one yes/no flag per stake ("arrived in full"). The match starts only if both flags are yes; otherwise every stake that arrived is returned and the table is cancelled.
- Presets are whole tokens: the amount is preset x 10^decimals of the token.

## Practice mode
- A short match against the bot in the browser, with the same rules, no stakes and no wallet.
- Not on-chain and not encrypted. The screen says so. It exists so a new player can learn the game alone.

## Out of scope for the first version
More than two players, bids on ones, exact-count bids, spectators, rematch button, real money.
