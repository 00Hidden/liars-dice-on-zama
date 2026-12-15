// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Test only. Never deployed to Sepolia.
//
// A local stand-in for Zama's confidential wrapper (cUSDTMock) with the behaviour the game relies
// on: encrypted balances, time-limited operators, and transfers that move 0 instead of reverting
// when the balance is too small. Balances are readable only by their owner.

import {FHE, euint64, ebool} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IStakeToken} from "../interfaces/IStakeToken.sol";

/// @title TestStakeToken
/// @author Liar's Dice on Zama contributors
/// @notice Test-only confidential token.
contract TestStakeToken is IStakeToken, ZamaEthereumConfig {
    mapping(address holder => euint64 balance) private _balances;
    mapping(address holder => mapping(address operator => uint48 until)) private _operators;

    error UnauthorizedSpender();
    error AmountNotAllowed();

    /// @inheritdoc IStakeToken
    function decimals() external pure returns (uint8) {
        return 6;
    }

    /// @notice Test faucet: adds `amount` base units to `to`.
    /// @param to the receiver
    /// @param amount base units
    function mint(address to, uint64 amount) external {
        _setBalance(to, FHE.add(_balances[to], amount));
    }

    /// @notice Lets `operator` move the caller's tokens until `until`.
    /// @param operator the spender
    /// @param until unix time the grant ends
    function setOperator(address operator, uint48 until) external {
        _operators[msg.sender][operator] = until;
    }

    /// @inheritdoc IStakeToken
    function isOperator(address holder, address spender) public view returns (bool) {
        return holder == spender || block.timestamp <= _operators[holder][spender];
    }

    /// @notice Handle of an account's encrypted balance (decryptable by that account only).
    /// @param account the holder
    /// @return the balance handle
    function confidentialBalanceOf(address account) external view returns (euint64) {
        return _balances[account];
    }

    /// @inheritdoc IStakeToken
    function confidentialTransfer(address to, euint64 amount) external returns (euint64) {
        return _move(msg.sender, to, amount);
    }

    /// @inheritdoc IStakeToken
    function confidentialTransferFrom(address from, address to, euint64 amount) external returns (euint64) {
        if (!isOperator(from, msg.sender)) revert UnauthorizedSpender();
        return _move(from, to, amount);
    }

    function _move(address from, address to, euint64 amount) internal returns (euint64 moved) {
        if (!FHE.isAllowed(amount, msg.sender)) revert AmountNotAllowed();
        ebool enough = FHE.le(amount, _balances[from]);
        moved = FHE.select(enough, amount, FHE.asEuint64(0));
        _setBalance(from, FHE.sub(_balances[from], moved));
        _setBalance(to, FHE.add(_balances[to], moved));
        FHE.allowThis(moved);
        FHE.allow(moved, from);
        FHE.allow(moved, to);
        FHE.allowTransient(moved, msg.sender);
    }

    function _setBalance(address account, euint64 value) internal {
        FHE.allowThis(value);
        FHE.allow(value, account);
        _balances[account] = value;
    }
}
