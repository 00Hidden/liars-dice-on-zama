// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {euint64} from "@fhevm/solidity/lib/FHE.sol";

/// @title IStakeToken
/// @author Liar's Dice on Zama contributors
/// @notice The part of an ERC-7984 confidential token that the game uses for stakes.
interface IStakeToken {
    /// @notice Moves up to `amount` from `from` to `to`; the caller must be `from` or its operator.
    /// @dev Does not revert on a short balance: it moves 0 and returns the moved amount.
    /// @param from the payer
    /// @param to the receiver
    /// @param amount encrypted amount the caller is allowed to use
    /// @return transferred the encrypted amount that actually moved
    function confidentialTransferFrom(address from, address to, euint64 amount) external returns (euint64 transferred);

    /// @notice Moves up to `amount` from the caller to `to`.
    /// @param to the receiver
    /// @param amount encrypted amount the caller is allowed to use
    /// @return transferred the encrypted amount that actually moved
    function confidentialTransfer(address to, euint64 amount) external returns (euint64 transferred);

    /// @notice Whether `spender` may currently move `holder`'s tokens.
    /// @param holder the token owner
    /// @param spender the operator
    /// @return true while the operator grant is live
    function isOperator(address holder, address spender) external view returns (bool);

    /// @notice Decimals of the token.
    /// @return the number of decimals
    function decimals() external view returns (uint8);
}
