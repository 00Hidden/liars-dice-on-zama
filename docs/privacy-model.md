# Privacy model

| Data | Visibility | Who can decrypt | When |
| --- | --- | --- | --- |
| Die value (encrypted `euint8`, one per die) | Ciphertext on-chain | The die's owner (via signed permit) and the contract | Owner decrypts when they choose to look at their dice |
| Count of dice matching the challenged face | Public after a challenge | Everyone | Only after `challenge`, only this one value |
| Stake-received flag (encrypted `ebool`, one per stake) | Public from the moment the stake is sent | Everyone | Once per stake; says only whether the full stake arrived, never a balance |
| Bids (signed messages passed through a public relay; posted on-chain with a challenge), turn, deadline, dice remaining, loss limit, stake preset, addresses, table status | Public | Everyone | Always |
| Stake amount that arrived (encrypted `euint64`, one per stake) | Ciphertext on-chain | The contract; the token contract while it performs the payout or refund; the two parties of that transfer (granted by the token) | It equals the public stake preset when the flag is true, so it carries nothing beyond the flag |
| Token balances | Confidential (ERC-7984) | Their owners | n/a |

## What stays visible even with encryption
Sender, timing, which function was called, events, and gas. Design so none of these hint at dice values: no branching on secrets (use `FHE.select`), events never carry values, transactions have the same shape whatever the dice are.

## Trust model (say this honestly in the docs)
Decryption depends on Zama's threshold network not colluding (honest-majority assumption). It is not trustless. Acceptable for a testnet demo; it is stated in the README.

## The UI must never
- show or store the opponent's dice, or draw fake opponent faces as if they were real (opponent dice are drawn only as covered silhouettes, count only);
- keep decrypted values beyond the session, or log them;
- treat a value from anywhere but on-chain decryption as the truth for the player's own dice.

## Practice mode (no chain)
Practice mode (spec 003 FR-011) runs in the browser with no encryption: both hands exist in the page's memory. It holds no stakes and claims no privacy, and the screen says so. The UI rules above still apply to it: the bot's dice are never drawn, stored or logged, and only the challenge count is shown. The bot's code receives only its own dice (spec 003 FR-012).

## Bot opponent (on-chain, spec 006)
The bot is an ordinary second player with its own address. It decrypts only its own dice through its own permit, like any player. No ACL changes. Its server never logs its dice and never sees the player's.

## Decryption UX
The owner signs one EIP-712 permit per session, by pressing "Throw your dice" in the first round. The app then decrypts the player's own dice, and only when the values have arrived are the dice thrown on the screen, with their pips on, like ordinary dice. Until then none of the player's dice is drawn. In later rounds of the same session the app decrypts the player's own new dice by itself and throws them as soon as the values arrive (owner decisions 2026-11-18 and 2026-11-19). Nothing is decrypted before that first, explicit action, and only the player's own dice ever are. The animation is a presentation of the decrypted values: it never decides or guesses a value.
