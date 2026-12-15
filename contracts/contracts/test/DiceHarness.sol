// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Test only. Never deployed.
//
// Exposes the DiceMath library used by LiarsDice so fairness (spec-T6), counting (spec-T7)
// and ACL behaviour can be tested on the exact game code. Dice rolled here are granted to the
// caller only, who is their owner; nobody reads dice they do not own.

import {FHE, euint8, ebool, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {DiceMath} from "../lib/DiceMath.sol";

/// @title DiceHarness
/// @author Liar's Dice on Zama contributors
/// @notice Test-only wrapper around DiceMath. Never deployed.
contract DiceHarness is ZamaEthereumConfig {
    bytes32[] private _lastRolls;
    euint8 private _lastCount;

    /// @notice Rolls `n` dice owned by the caller.
    /// @param n number of dice
    function rollMany(uint8 n) external {
        delete _lastRolls;
        for (uint8 i = 0; i < n; ++i) {
            euint8 d = DiceMath.rollDie();
            FHE.allowThis(d);
            FHE.allow(d, msg.sender);
            _lastRolls.push(FHE.toBytes32(d));
        }
    }

    /// @notice Handles of the last rolled dice.
    /// @return handles of the dice
    function lastRolls() external view returns (bytes32[] memory) {
        return _lastRolls;
    }

    /// @notice Counts matches of `face` (ones wild) over encrypted inputs and makes the count public.
    /// @param dice encrypted dice
    /// @param proof input proof
    /// @param face bid face
    function countFor(externalEuint8[] calldata dice, bytes calldata proof, uint8 face) external {
        _lastCount = DiceMath.countMatches(_fromExternal(dice, proof), face);
        FHE.allowThis(_lastCount);
        FHE.makePubliclyDecryptable(_lastCount);
    }

    /// @notice Same as countFor with a linear sum; for comparing HCU in spike S5.
    /// @param dice encrypted dice
    /// @param proof input proof
    /// @param face bid face
    function countLinearFor(externalEuint8[] calldata dice, bytes calldata proof, uint8 face) external {
        euint8[] memory xs = _fromExternal(dice, proof);
        euint8 one = FHE.asEuint8(1);
        euint8 zero = FHE.asEuint8(0);
        for (uint256 i = 0; i < xs.length; ++i) {
            ebool m = FHE.or(FHE.eq(xs[i], face), FHE.eq(xs[i], 1));
            xs[i] = FHE.select(m, one, zero);
        }
        _lastCount = _addLinear(xs);
        FHE.allowThis(_lastCount);
        FHE.makePubliclyDecryptable(_lastCount);
    }

    /// @notice Handle of the last count.
    /// @return the public count handle
    function lastCountHandle() external view returns (bytes32) {
        return FHE.toBytes32(_lastCount);
    }

    /// @notice ACL check for any handle.
    /// @param handle the handle
    /// @param account the address
    /// @return whether `account` may use the handle
    function isAllowedFor(bytes32 handle, address account) external view returns (bool) {
        return FHE.isAllowed(euint8.wrap(handle), account);
    }

    /// @notice Whether a handle is publicly decryptable.
    /// @param handle the handle
    /// @return whether anyone may publicly decrypt it
    function isPublic(bytes32 handle) external view returns (bool) {
        return FHE.isPubliclyDecryptable(euint8.wrap(handle));
    }

    /// @dev Linear sum, only to compare HCU with DiceMath.addTree in spike S5.
    function _addLinear(euint8[] memory xs) private returns (euint8 acc) {
        acc = xs[0];
        for (uint256 i = 1; i < xs.length; ++i) {
            acc = FHE.add(acc, xs[i]);
        }
    }

    function _fromExternal(externalEuint8[] calldata dice, bytes calldata proof) private returns (euint8[] memory xs) {
        xs = new euint8[](dice.length);
        for (uint256 i = 0; i < dice.length; ++i) {
            xs[i] = FHE.fromExternal(dice[i], proof);
        }
    }
}
