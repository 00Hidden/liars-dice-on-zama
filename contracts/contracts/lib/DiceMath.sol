// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint8, ebool} from "@fhevm/solidity/lib/FHE.sol";

/// @title DiceMath
/// @author Liar's Dice on Zama contributors
/// @notice Encrypted dice helpers shared by LiarsDice and its test harness.
/// @dev No function branches on an encrypted value and none sets ACL; callers grant access.
///      See docs/fairness.md for how a die is rolled and its residual bias.
library DiceMath {
    uint8 internal constant CANDIDATES = 5;

    /// @notice Variant A. Candidates in [0, 8), accepted when < 6, face = candidate + 1.
    /// @dev Iterating from the last candidate to the first makes the first accepted candidate win.
    ///      If all five are rejected (probability 1/1024) the face is c5 - 5, i.e. 1 or 2.
    /// @return face an encrypted face in 1..6
    function rollDieA() internal returns (euint8 face) {
        euint8[CANDIDATES] memory c;
        for (uint8 i = 0; i < CANDIDATES; ++i) {
            c[i] = FHE.randEuint8(8);
        }
        face = FHE.sub(c[CANDIDATES - 1], 5);
        for (uint8 j = CANDIDATES; j > 0; --j) {
            euint8 ci = c[j - 1];
            face = FHE.select(FHE.lt(ci, 6), FHE.add(ci, 1), face);
        }
    }

    /// @notice Rolls one die. Result is an encrypted value in 1..6.
    /// @dev Variant A was chosen in spike S5: variant B (randEuint8() with rem 6) cost about
    ///      3.2M HCU per die, so 10 dice exceed the 20M per-transaction limit.
    /// @return an encrypted face in 1..6
    function rollDie() internal returns (euint8) {
        return rollDieA();
    }

    /// @notice Encrypted count of dice equal to `face` or equal to 1 (ones are wild).
    /// @param dice the dice to count over
    /// @param face the bid face (2..6)
    /// @return the encrypted count
    function countMatches(euint8[] memory dice, uint8 face) internal returns (euint8) {
        euint8 one = FHE.asEuint8(1);
        euint8 zero = FHE.asEuint8(0);
        euint8[] memory hits = new euint8[](dice.length);
        for (uint256 i = 0; i < dice.length; ++i) {
            ebool match_ = FHE.or(FHE.eq(dice[i], face), FHE.eq(dice[i], 1));
            hits[i] = FHE.select(match_, one, zero);
        }
        return addTree(hits);
    }

    /// @notice Pairwise (tree-shaped) sum. Depth is ceil(log2(n)) additions instead of n - 1.
    /// @dev Overwrites `xs`. Requires xs.length >= 1.
    /// @param xs values to add
    /// @return the encrypted sum
    function addTree(euint8[] memory xs) internal returns (euint8) {
        uint256 n = xs.length;
        while (n > 1) {
            uint256 half = n / 2;
            for (uint256 i = 0; i < half; ++i) {
                xs[i] = FHE.add(xs[2 * i], xs[2 * i + 1]);
            }
            if (n % 2 == 1) {
                xs[half] = xs[n - 1];
                n = half + 1;
            } else {
                n = half;
            }
        }
        return xs[0];
    }

    /// @notice True when (q2, f2) is a legal raise over (q1, f1).
    /// @param q1 current quantity
    /// @param f1 current face
    /// @param q2 new quantity
    /// @param f2 new face
    /// @return whether the new bid is higher
    function isHigherBid(uint8 q1, uint8 f1, uint8 q2, uint8 f2) internal pure returns (bool) {
        return q2 > q1 || (q2 == q1 && f2 > f1);
    }
}
