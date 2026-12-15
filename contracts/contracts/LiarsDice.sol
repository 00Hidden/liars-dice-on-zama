// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint8, euint64, ebool} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {DiceMath} from "./lib/DiceMath.sol";
import {IStakeToken} from "./interfaces/IStakeToken.sol";

/// @title LiarsDice
/// @author Liar's Dice on Zama contributors
/// @notice Two-player Liar's Dice with encrypted dice on Zama FHEVM.
/// @dev Privacy rules (docs/privacy-model.md):
///      - a die is decryptable only by the contract and its owner;
///      - the only values made publicly decryptable are the challenge count and, per stake,
///        a yes/no flag saying the stake arrived in full;
///      - stake amounts are handed only to the token contract, for the transfer it performs;
///      - no branch depends on an encrypted value, and no event carries one.
contract LiarsDice is ZamaEthereumConfig {
    enum Status {
        None,
        Waiting,
        Funding,
        Active,
        Revealing,
        Finished,
        Cancelled
    }

    struct TableView {
        address[2] players;
        Status status;
        uint64 statusSince;
        uint8 stakePreset;
        uint8 lossLimit;
        uint8[2] diceLeft;
        uint32 round;
        uint8 starter;
        uint8 turn;
        uint8 bidQty;
        uint8 bidFace;
        uint8 bidder;
        uint64 deadline;
        uint8 challenger;
        bytes32 countHandle;
        address winner;
        bool settled;
        bytes32[2] stakeOkHandles;
        address invitee;
        uint32 bidSeq;
    }

    /// @notice A bid signed off-chain (EIP-712 `Bid`), so bidding needs no transaction.
    /// @dev `seq` counts bids within a round from 1; odd bids are the round starter's. `prevQuantity`
    ///      and `prevFace` name the bid this one answers (0, 0 for the first bid of a round).
    struct SignedBid {
        uint8 quantity;
        uint8 face;
        uint32 seq;
        uint8 prevQuantity;
        uint8 prevFace;
        bytes signature;
    }

    struct Table {
        address[2] players;
        Status status;
        uint64 statusSince;
        uint8 stakePreset;
        uint8 lossLimit;
        uint8[2] diceLeft;
        // dice[player][slot]; only slots < diceLeft[player] are in play this round.
        euint8[5][2] dice;
        uint32 round;
        uint8 starter;
        uint8 turn;
        uint8 bidQty;
        uint8 bidFace;
        uint8 bidder;
        uint64 deadline;
        euint8 count;
        uint8 challenger;
        address winner;
        // Amount that actually arrived from each player, and whether it equals the stake.
        euint64[2] stakeIn;
        ebool[2] stakeOk;
        // True once the bank was paid out or the stakes were refunded.
        bool settled;
        // The only address allowed to join; address(0) means an open table.
        address invitee;
        // Number of the current bid within the round (0 = no bid yet). Bids signed off-chain skip
        // ahead of the chain, so a posted bid may raise this by more than one.
        uint32 bidSeq;
    }

    /// @notice Seconds a player has for each move.
    uint64 public constant MOVE_TIMEOUT = 600;
    /// @notice Dice each player starts the match with.
    uint8 public constant STARTING_DICE = 5;
    /// @notice Seconds after which a table stuck in Funding or Revealing can be refunded.
    uint64 public constant STUCK_TIMEOUT = 24 hours;
    /// @notice Seconds after a challenge during which only the challenged bidder may resolve it,
    ///         and may instead prove the challenge stale with `refute`.
    uint64 public constant REFUTE_WINDOW = 60;
    /// @notice EIP-712 type hash of an off-chain bid.
    bytes32 public constant BID_TYPEHASH =
        keccak256(
            "Bid(uint256 tableId,uint32 round,uint32 seq,uint8 quantity,uint8 face,uint8 prevQuantity,uint8 prevFace)"
        );
    /// @notice EIP-712 domain separator (name "LiarsDice", version "1", this chain, this contract).
    bytes32 public immutable DOMAIN_SEPARATOR;

    /// @notice The confidential token used for stakes.
    IStakeToken public immutable TOKEN;
    /// @notice Base units in one whole token; a stake is `stakePreset * UNIT`.
    uint64 public immutable UNIT;

    /// @notice Players who agreed to be seated at once when a table invites them (the house bot).
    mapping(address player => bool on) public autoJoin;

    bool private _entered;

    mapping(uint256 tableId => Table table) private _tables;
    uint256 private _nextId = 1;

    uint256[] private _open;
    mapping(uint256 tableId => uint256 position) private _openIndex; // 1-based position in _open, 0 = not listed

    /// @notice A table was opened.
    /// @param tableId the new table
    /// @param creator player 0
    /// @param stakePreset 10, 50 or 100
    /// @param lossLimit 3 or 5
    event TableCreated(uint256 indexed tableId, address indexed creator, uint8 stakePreset, uint8 lossLimit);
    /// @notice An opponent joined.
    /// @param tableId the table
    /// @param opponent player 1
    event Joined(uint256 indexed tableId, address indexed opponent);
    /// @notice Dice were rolled for a new round.
    /// @param tableId the table
    /// @param round 1-based round number
    /// @param starter player index who bids first
    /// @param diceLeft0 dice of player 0
    /// @param diceLeft1 dice of player 1
    /// @param deadline move deadline
    event RoundStarted(
        uint256 indexed tableId,
        uint32 round,
        uint8 starter,
        uint8 diceLeft0,
        uint8 diceLeft1,
        uint64 deadline
    );
    /// @notice A bid was placed.
    /// @param tableId the table
    /// @param bidder player index
    /// @param quantity at least this many dice
    /// @param face show this face (or are ones)
    /// @param deadline move deadline for the other player
    event BidPlaced(uint256 indexed tableId, uint8 bidder, uint8 quantity, uint8 face, uint64 deadline);
    /// @notice A bid was challenged; the count is now publicly decryptable.
    /// @param tableId the table
    /// @param challenger player index
    /// @param countHandle public handle of the encrypted count (not a value)
    event Challenged(uint256 indexed tableId, uint8 challenger, bytes32 countHandle);
    /// @notice A challenge was resolved with a verified decryption proof.
    /// @param tableId the table
    /// @param round the round that ended
    /// @param count the public count of matching dice
    /// @param bidWasTrue count >= quantity
    /// @param loser player index who lost a die
    event Resolved(uint256 indexed tableId, uint32 round, uint8 count, bool bidWasTrue, uint8 loser);
    /// @notice The match ended.
    /// @param tableId the table
    /// @param winner the winning player
    event MatchFinished(uint256 indexed tableId, address indexed winner);
    /// @notice A player's stake transfer was made (whether it arrived in full is checked later).
    /// @param tableId the table
    /// @param player the payer
    event StakeCollected(uint256 indexed tableId, address indexed player);
    /// @notice Both stakes arrived in full; the match starts.
    /// @param tableId the table
    event StakesConfirmed(uint256 indexed tableId);
    /// @notice What arrived from a player was sent back.
    /// @param tableId the table
    /// @param player the receiver
    event StakeRefunded(uint256 indexed tableId, address indexed player);
    /// @notice The table was cancelled.
    /// @param tableId the table
    event TableCancelled(uint256 indexed tableId);
    /// @notice The bank was paid.
    /// @param tableId the table
    /// @param winner the receiver
    event BankPaid(uint256 indexed tableId, address indexed winner);
    /// @notice A player claimed the win because the opponent ran out of time.
    /// @param tableId the table
    /// @param winner the claimant
    event TimeoutClaimed(uint256 indexed tableId, address indexed winner);

    error TableNotFound();
    error WrongStatus(Status actual);
    error InvalidLossLimit();
    error InvalidStakePreset();
    error CannotJoinOwnTable();
    error NotAPlayer();
    error NotYourTurn();
    error InvalidFace();
    error InvalidQuantity();
    error BidNotHigher();
    error NoBidYet();
    error InvalidToken();
    error OperatorNotSet();
    error NotCreator();
    error DeadlineNotPassed();
    error NotStuckYet();
    error Reentrancy();
    error NotInvited();
    error CannotInviteSelf();
    error StaleBid();
    error WrongBidder();
    error BadSignature();
    error RefuteWindowOpen();
    error NotARefutation();

    modifier nonReentrant() {
        if (_entered) revert Reentrancy();
        _entered = true;
        _;
        _entered = false;
    }

    /// @notice Binds the game to its stake token for good.
    /// @param stakeToken the ERC-7984 token used for stakes
    constructor(address stakeToken) {
        if (stakeToken == address(0)) revert InvalidToken();
        TOKEN = IStakeToken(stakeToken);
        UNIT = uint64(10 ** IStakeToken(stakeToken).decimals());
        DOMAIN_SEPARATOR = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("LiarsDice"),
                keccak256("1"),
                block.chainid,
                address(this)
            )
        );
    }

    // ---------------------------------------------------------------- actions

    /// @notice Opens a table. The caller becomes player 0 and bids first in round 1.
    /// @param stakePreset 10, 50 or 100 whole test tokens, pulled from the caller now
    /// @param lossLimit 3 (short match) or 5 (classic)
    /// @param invitee the only address allowed to join, or address(0) for an open table listed by
    ///        `openTables`
    /// @return tableId the new table id
    function createTable(
        uint8 stakePreset,
        uint8 lossLimit,
        address invitee
    ) external nonReentrant returns (uint256 tableId) {
        if (lossLimit != 3 && lossLimit != 5) revert InvalidLossLimit();
        if (stakePreset != 10 && stakePreset != 50 && stakePreset != 100) revert InvalidStakePreset();
        if (invitee == msg.sender) revert CannotInviteSelf();

        tableId = _nextId;
        ++_nextId;
        Table storage t = _tables[tableId];
        t.players[0] = msg.sender;
        t.stakePreset = stakePreset;
        t.lossLimit = lossLimit;
        t.diceLeft = [STARTING_DICE, STARTING_DICE];
        t.invitee = invitee;
        _setStatus(t, Status.Waiting);
        if (invitee == address(0)) _addOpen(tableId);

        emit TableCreated(tableId, msg.sender, stakePreset, lossLimit);
        _collect(tableId, t, 0, msg.sender);

        // An invitee who opted in (the house bot) is seated in the same transaction: the contract
        // is already their operator, so their stake is pulled here and no join transaction is needed.
        if (invitee != address(0) && autoJoin[invitee] && TOKEN.isOperator(invitee, address(this))) {
            t.players[1] = invitee;
            _setStatus(t, Status.Funding);
            emit Joined(tableId, invitee);
            _collect(tableId, t, 1, invitee);
        }
    }

    /// @notice Opts the caller in or out of being seated at once at tables that invite them.
    /// @param on true to be seated automatically
    function setAutoJoin(bool on) external {
        autoJoin[msg.sender] = on;
    }

    /// @notice Joins a waiting table as player 1 and pays the stake. The match starts after
    ///         `confirmStakes`. A private table admits only its invitee.
    /// @param tableId the table to join
    function joinTable(uint256 tableId) external nonReentrant {
        Table storage t = _existing(tableId);
        if (t.status != Status.Waiting) revert WrongStatus(t.status);
        if (msg.sender == t.players[0]) revert CannotJoinOwnTable();
        if (t.invitee != address(0) && msg.sender != t.invitee) revert NotInvited();

        t.players[1] = msg.sender;
        _removeOpen(tableId);
        _setStatus(t, Status.Funding);
        emit Joined(tableId, msg.sender);
        _collect(tableId, t, 1, msg.sender);
    }

    /// @notice Checks both "stake arrived in full" flags with the KMS proof. Anyone may call it.
    ///         Both true: the match starts. Otherwise what arrived is returned and the table is
    ///         cancelled.
    /// @param tableId the table
    /// @param ok0 the publicly decrypted flag of player 0
    /// @param ok1 the publicly decrypted flag of player 1
    /// @param decryptionProof the proof returned by the relayer's public decryption of both flags
    function confirmStakes(uint256 tableId, bool ok0, bool ok1, bytes calldata decryptionProof) external nonReentrant {
        Table storage t = _existing(tableId);
        if (t.status != Status.Funding) revert WrongStatus(t.status);

        bytes32[] memory handles = new bytes32[](2);
        handles[0] = FHE.toBytes32(t.stakeOk[0]);
        handles[1] = FHE.toBytes32(t.stakeOk[1]);
        FHE.checkSignatures(handles, abi.encode(ok0, ok1), decryptionProof);

        if (ok0 && ok1) {
            _setStatus(t, Status.Active);
            emit StakesConfirmed(tableId);
            _startRound(tableId, t, 0);
        } else {
            _cancel(tableId, t);
        }
    }

    /// @notice The creator closes a table nobody joined and gets the stake back.
    /// @param tableId the table
    function cancelTable(uint256 tableId) external nonReentrant {
        Table storage t = _existing(tableId);
        if (msg.sender != t.players[0]) revert NotCreator();
        if (t.status != Status.Waiting) revert WrongStatus(t.status);
        _removeOpen(tableId);
        _cancel(tableId, t);
    }

    /// @notice The player who is not on turn takes the win and the bank once the move deadline
    ///         has passed.
    /// @param tableId the table
    function claimTimeout(uint256 tableId) external nonReentrant {
        Table storage t = _existing(tableId);
        if (t.status != Status.Active) revert WrongStatus(t.status);
        uint8 me = _playerIndex(t);
        if (me == t.turn) revert NotYourTurn();
        if (block.timestamp <= t.deadline) revert DeadlineNotPassed();

        t.winner = msg.sender;
        _setStatus(t, Status.Finished);
        emit TimeoutClaimed(tableId, msg.sender);
        emit MatchFinished(tableId, msg.sender);
        _payBank(tableId, t, msg.sender);
    }

    /// @notice Emergency exit: a table stuck in Funding or Revealing for 24 hours is cancelled and
    ///         every stake that arrived goes back to its player.
    /// @param tableId the table
    function refundStuck(uint256 tableId) external nonReentrant {
        Table storage t = _existing(tableId);
        if (t.status != Status.Funding && t.status != Status.Revealing) revert WrongStatus(t.status);
        _playerIndex(t);
        if (block.timestamp <= t.statusSince + STUCK_TIMEOUT) revert NotStuckYet();
        _cancel(tableId, t);
    }

    /// @notice Raises the bid on-chain: at least `quantity` dice on the table show `face` or are ones.
    /// @param tableId the table
    /// @param quantity 1 .. total dice on the table
    /// @param face 2 .. 6
    function bid(uint256 tableId, uint8 quantity, uint8 face) external {
        Table storage t = _existing(tableId);
        if (t.status != Status.Active) revert WrongStatus(t.status);
        uint8 me = _playerIndex(t);
        if (me != t.turn) revert NotYourTurn();
        _setBid(tableId, t, me, quantity, face, t.bidSeq + 1);
    }

    /// @notice Posts a bid that was signed off-chain. Players normally exchange signed bids directly
    ///         and post one only to start the opponent's clock or before a challenge. Anyone holding
    ///         the signature may post it; the bidder may post their own without one.
    /// @param tableId the table
    /// @param b the bid, later than the one the chain knows, signed by the player whose bid it is
    function bidSigned(uint256 tableId, SignedBid calldata b) external {
        Table storage t = _existing(tableId);
        if (t.status != Status.Active) revert WrongStatus(t.status);
        uint8 who = _checkSigned(tableId, t, b, true);
        _setBid(tableId, t, who, b.quantity, b.face, b.seq);
    }

    /// @notice "I don't believe you": counts the dice matching the bid under encryption and makes
    ///         only that count publicly decryptable.
    /// @param tableId the table
    function challenge(uint256 tableId) external {
        Table storage t = _existing(tableId);
        if (t.status != Status.Active) revert WrongStatus(t.status);
        uint8 me = _playerIndex(t);
        if (me != t.turn) revert NotYourTurn();
        if (t.bidQty == 0) revert NoBidYet();
        _challenge(tableId, t, me);
    }

    /// @notice Challenges the opponent's latest bid when it was made off-chain: posts that signed
    ///         bid and challenges it in one transaction.
    /// @param tableId the table
    /// @param b the opponent's signed bid
    function challengeSigned(uint256 tableId, SignedBid calldata b) external {
        Table storage t = _existing(tableId);
        if (t.status != Status.Active) revert WrongStatus(t.status);
        uint8 me = _playerIndex(t);
        uint8 who = _checkSigned(tableId, t, b, false);
        if (who == me) revert WrongBidder();
        _setBid(tableId, t, who, b.quantity, b.face, b.seq);
        _challenge(tableId, t, me);
    }

    /// @notice Proves a challenge stale: the challenger had already answered the challenged bid with
    ///         a higher bid of their own. The challenger loses the round as if the bid were true.
    ///         Open only while the table is revealing.
    /// @param tableId the table
    /// @param b the challenger's signed bid that directly answers the challenged bid
    function refute(uint256 tableId, SignedBid calldata b) external nonReentrant {
        Table storage t = _existing(tableId);
        if (t.status != Status.Revealing) revert WrongStatus(t.status);
        if (
            b.seq != t.bidSeq + 1 ||
            b.prevQuantity != t.bidQty ||
            b.prevFace != t.bidFace ||
            b.face < 2 ||
            b.face > 6 ||
            !DiceMath.isHigherBid(t.bidQty, t.bidFace, b.quantity, b.face)
        ) revert NotARefutation();
        if (_signer(tableId, t.round, b) != t.players[t.challenger]) revert BadSignature();
        _endRound(tableId, t, 0, true);
    }

    /// @notice Finishes a reveal with the KMS decryption proof. The challenged bidder may call it at
    ///         once; anyone else after `REFUTE_WINDOW`.
    /// @param tableId the table
    /// @param count the publicly decrypted count
    /// @param decryptionProof the proof returned by the relayer's public decryption
    function resolve(uint256 tableId, uint8 count, bytes calldata decryptionProof) external nonReentrant {
        Table storage t = _existing(tableId);
        if (t.status != Status.Revealing) revert WrongStatus(t.status);
        // The challenged bidder goes first: they may hold proof that the challenge is stale.
        if (msg.sender != t.players[t.bidder] && block.timestamp < t.statusSince + REFUTE_WINDOW)
            revert RefuteWindowOpen();

        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(t.count);
        FHE.checkSignatures(handles, abi.encode(uint256(count)), decryptionProof);

        _endRound(tableId, t, count, count >= t.bidQty);
    }

    // ------------------------------------------------------------------ views

    /// @notice Public state of a table.
    /// @param tableId the table
    /// @return v the public fields
    function getTable(uint256 tableId) external view returns (TableView memory v) {
        Table storage t = _existing(tableId);
        v.players = t.players;
        v.status = t.status;
        v.statusSince = t.statusSince;
        v.stakePreset = t.stakePreset;
        v.lossLimit = t.lossLimit;
        v.diceLeft = t.diceLeft;
        v.round = t.round;
        v.starter = t.starter;
        v.turn = t.turn;
        v.bidQty = t.bidQty;
        v.bidFace = t.bidFace;
        v.bidder = t.bidder;
        v.deadline = t.deadline;
        v.challenger = t.challenger;
        v.countHandle = FHE.toBytes32(t.count);
        v.winner = t.winner;
        v.stakeOkHandles = [FHE.toBytes32(t.stakeOk[0]), FHE.toBytes32(t.stakeOk[1])];
        v.settled = t.settled;
        v.invitee = t.invitee;
        v.bidSeq = t.bidSeq;
    }

    /// @notice Handles of the caller's own dice for the current round. Empty for non-players.
    /// @param tableId the table
    /// @return handles one handle per die still in play
    function myDice(uint256 tableId) external view returns (bytes32[] memory handles) {
        Table storage t = _existing(tableId);
        uint8 p;
        if (msg.sender == t.players[0]) {
            p = 0;
        } else if (msg.sender == t.players[1] && t.players[1] != address(0)) {
            p = 1;
        } else {
            return handles;
        }
        if (t.round == 0) return handles;
        handles = new bytes32[](t.diceLeft[p]);
        for (uint8 i = 0; i < t.diceLeft[p]; ++i) {
            handles[i] = FHE.toBytes32(t.dice[p][i]);
        }
    }

    /// @notice Paged list of tables waiting for an opponent.
    /// @param offset first index
    /// @param limit page size
    /// @return ids table ids
    /// @return total number of open tables
    function openTables(uint256 offset, uint256 limit) external view returns (uint256[] memory ids, uint256 total) {
        total = _open.length;
        if (offset >= total) return (new uint256[](0), total);
        uint256 end = offset + limit;
        if (end > total) end = total;
        ids = new uint256[](end - offset);
        for (uint256 i = offset; i < end; ++i) {
            ids[i - offset] = _open[i];
        }
    }

    /// @notice Highest table id so far.
    /// @return the number of tables created
    function tableCount() external view returns (uint256) {
        return _nextId - 1;
    }

    // --------------------------------------------------------------- internal

    /// @dev The player whose bid number `seq` is: the round starter bids first, then they alternate.
    function _bidderOf(Table storage t, uint32 seq) internal view returns (uint8) {
        return seq % 2 == 1 ? t.starter : 1 - t.starter;
    }

    function _signer(uint256 tableId, uint32 round, SignedBid calldata b) internal view returns (address) {
        bytes32 structHash = keccak256(
            abi.encode(BID_TYPEHASH, tableId, round, b.seq, b.quantity, b.face, b.prevQuantity, b.prevFace)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR, structHash));
        bytes calldata sig = b.signature;
        if (sig.length != 65) revert BadSignature();
        bytes32 r = bytes32(sig[0:32]);
        bytes32 sv = bytes32(sig[32:64]);
        uint8 v = uint8(sig[64]);
        // Reject the malleable upper half of s, as OpenZeppelin's ECDSA does.
        if (uint256(sv) > 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0) revert BadSignature();
        address a = ecrecover(digest, v, r, sv);
        if (a == address(0)) revert BadSignature();
        return a;
    }

    /// @dev Checks that `b` is later than the bid the chain knows and comes from the player whose
    ///      turn that bid number is. The bidder may post their own bid without a signature.
    function _checkSigned(
        uint256 tableId,
        Table storage t,
        SignedBid calldata b,
        bool senderMayBeBidder
    ) internal view returns (uint8 who) {
        if (b.seq <= t.bidSeq) revert StaleBid();
        who = _bidderOf(t, b.seq);
        if (senderMayBeBidder) {
            // Posting may not jump over the opponent's turn: that would claim a bid of theirs the
            // chain has no proof of. Post their signed bid first. (A challenge may jump: the
            // challenged bidder signed the bid, and with it the claim that their turn had come.)
            if (who != t.turn) revert WrongBidder();
            if (msg.sender == t.players[who]) return who;
        }
        if (_signer(tableId, t.round, b) != t.players[who]) revert BadSignature();
    }

    function _setBid(uint256 tableId, Table storage t, uint8 who, uint8 quantity, uint8 face, uint32 seq) internal {
        if (face < 2 || face > 6) revert InvalidFace();
        if (quantity == 0 || quantity > t.diceLeft[0] + t.diceLeft[1]) revert InvalidQuantity();
        if (t.bidQty > 0 && !DiceMath.isHigherBid(t.bidQty, t.bidFace, quantity, face)) revert BidNotHigher();

        t.bidQty = quantity;
        t.bidFace = face;
        t.bidder = who;
        t.bidSeq = seq;
        t.turn = 1 - who;
        t.deadline = uint64(block.timestamp) + MOVE_TIMEOUT;

        emit BidPlaced(tableId, who, quantity, face, t.deadline);
    }

    function _challenge(uint256 tableId, Table storage t, uint8 me) internal {
        uint8 n0 = t.diceLeft[0];
        uint8 n1 = t.diceLeft[1];
        euint8[] memory all = new euint8[](n0 + n1);
        for (uint8 i = 0; i < n0; ++i) all[i] = t.dice[0][i];
        for (uint8 i = 0; i < n1; ++i) all[n0 + i] = t.dice[1][i];

        euint8 count = DiceMath.countMatches(all, t.bidFace);
        FHE.allowThis(count);
        FHE.makePubliclyDecryptable(count);
        t.count = count;
        t.challenger = me;
        _setStatus(t, Status.Revealing);

        emit Challenged(tableId, me, FHE.toBytes32(count));
    }

    /// @dev Takes a die from the loser, then ends the match or rolls the next round.
    function _endRound(uint256 tableId, Table storage t, uint8 count, bool bidWasTrue) internal {
        uint8 loser = bidWasTrue ? t.challenger : t.bidder;
        --t.diceLeft[loser];
        emit Resolved(tableId, t.round, count, bidWasTrue, loser);

        if (STARTING_DICE - t.diceLeft[loser] == t.lossLimit) {
            address winner = t.players[1 - loser];
            t.winner = winner;
            _setStatus(t, Status.Finished);
            emit MatchFinished(tableId, winner);
            _payBank(tableId, t, winner);
        } else {
            _setStatus(t, Status.Active);
            _startRound(tableId, t, loser);
        }
    }

    function _existing(uint256 tableId) internal view returns (Table storage t) {
        t = _tables[tableId];
        if (t.status == Status.None) revert TableNotFound();
    }

    function _addOpen(uint256 tableId) internal {
        _open.push(tableId);
        _openIndex[tableId] = _open.length;
    }

    function _removeOpen(uint256 tableId) internal {
        uint256 idx = _openIndex[tableId];
        if (idx == 0) return;
        uint256 last = _open[_open.length - 1];
        _open[idx - 1] = last;
        _openIndex[last] = idx;
        _open.pop();
        delete _openIndex[tableId];
    }

    function _setStatus(Table storage t, Status s) internal {
        t.status = s;
        t.statusSince = uint64(block.timestamp);
    }

    function _playerIndex(Table storage t) internal view returns (uint8) {
        if (msg.sender == t.players[0]) return 0;
        if (msg.sender == t.players[1]) return 1;
        revert NotAPlayer();
    }

    /// @dev Pulls the stake from `from` (player `p`). The token moves 0 instead of reverting when
    ///      the balance is too small, so the amount that arrived is stored and compared under
    ///      encryption; only the resulting yes/no flag is made public.
    function _collect(uint256 tableId, Table storage t, uint8 p, address from) internal {
        if (!TOKEN.isOperator(from, address(this))) revert OperatorNotSet();
        euint64 wanted = FHE.asEuint64(uint64(t.stakePreset) * UNIT);
        FHE.allowTransient(wanted, address(TOKEN));
        euint64 got = TOKEN.confidentialTransferFrom(from, address(this), wanted);
        ebool ok = FHE.eq(got, wanted);
        FHE.allowThis(got);
        FHE.allowThis(ok);
        FHE.makePubliclyDecryptable(ok);
        t.stakeIn[p] = got;
        t.stakeOk[p] = ok;
        emit StakeCollected(tableId, from);
    }

    /// @dev Cancels the table and returns every stake that arrived. Runs at most once per table.
    function _cancel(uint256 tableId, Table storage t) internal {
        _setStatus(t, Status.Cancelled);
        emit TableCancelled(tableId);
        if (t.settled) return;
        t.settled = true;
        for (uint8 p = 0; p < 2; ++p) {
            euint64 got = t.stakeIn[p];
            if (!FHE.isInitialized(got)) continue;
            FHE.allowTransient(got, address(TOKEN));
            TOKEN.confidentialTransfer(t.players[p], got);
            emit StakeRefunded(tableId, t.players[p]);
        }
    }

    /// @dev Pays everything that arrived for this table to the winner. Runs at most once per table.
    function _payBank(uint256 tableId, Table storage t, address winner) internal {
        if (t.settled) return;
        t.settled = true;
        euint64 bank = FHE.add(t.stakeIn[0], t.stakeIn[1]);
        FHE.allowTransient(bank, address(TOKEN));
        TOKEN.confidentialTransfer(winner, bank);
        emit BankPaid(tableId, winner);
    }

    /// @dev Rolls every remaining die of both players. ACL: the contract and the die's owner only.
    function _startRound(uint256 tableId, Table storage t, uint8 starter) internal {
        ++t.round;
        t.starter = starter;
        t.turn = starter;
        t.bidQty = 0;
        t.bidFace = 0;
        t.bidSeq = 0;
        for (uint8 p = 0; p < 2; ++p) {
            address owner = t.players[p];
            for (uint8 i = 0; i < t.diceLeft[p]; ++i) {
                euint8 d = DiceMath.rollDie();
                FHE.allowThis(d);
                FHE.allow(d, owner);
                t.dice[p][i] = d;
            }
        }
        t.deadline = uint64(block.timestamp) + MOVE_TIMEOUT;
        emit RoundStarted(tableId, t.round, starter, t.diceLeft[0], t.diceLeft[1], t.deadline);
    }
}
