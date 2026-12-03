//! Pure protocol-fee calculations.
//!
//! Fees are charged in quote-token atoms to the taker. This module performs
//! no account mutations, allowing rounding and overflow behavior to be tested
//! independently from matching and settlement.

use anchor_lang::prelude::*;

use crate::errors::fee;

/// One basis point is 1 / 10,000.
pub const BASIS_POINTS_DENOMINATOR: u128 = 10_000;

/// Research-phase safety cap: 1,000 bps = 10%.
pub const MAX_TAKER_FEE_BPS: u16 = 1_000;

/// Calculates the quote-denominated fee charged to a taker.
///
/// The result rounds upward. Therefore, when fees are enabled, every nonzero
/// fill pays at least one quote atom. This prevents traders from avoiding fees
/// by splitting trades into many tiny fills.
///
/// Rounding upward slightly favors the protocol for very small fills. We accept
/// that tradeoff because it gives deterministic anti-fragmentation behavior.
///
/// # Calculation
/// `fee = (notional * bps + 9_999) / 10_000` using integer division.
/// At 25 bps, 1,000,000 atoms produce 2,500 fee atoms. A one-atom notional
/// at any nonzero allowed rate produces a one-atom fee, not zero. The u128
/// intermediate keeps the u64 notional multiplication from wrapping.
///
/// # Inputs
/// `quote_quantity`: executed quote/collateral atoms; `fee_bps`: rate with denominator 10,000.
///
/// # Errors
/// `FeeRateTooHigh` above 1,000 bps, or `FeeCalculationOverflow` if checked arithmetic/conversion
/// fails.
///
/// # Returns
/// `Ok(fee)`; zero notional/rate gives zero, otherwise any fractional atom rounds up.
pub fn calculate_taker_fee(quote_quantity: u64, fee_bps: u16) -> Result<u64> {
    require!(fee_bps <= MAX_TAKER_FEE_BPS, fee::FeeRateTooHigh);

    if quote_quantity == 0 || fee_bps == 0 {
        return Ok(0);
    }

    let numerator = u128::from(quote_quantity)
        .checked_mul(u128::from(fee_bps))
        .and_then(|value| value.checked_add(BASIS_POINTS_DENOMINATOR - 1))
        .ok_or(fee::FeeCalculationOverflow)?;

    let fee = numerator / BASIS_POINTS_DENOMINATOR;

    u64::try_from(fee).map_err(|_| error!(fee::FeeCalculationOverflow))
}

/// The configured taker fee, if it still equals the fee the taker was quoted.
///
/// # Errors
/// `FeeQuoteChanged` when the super admin changed the fee after the quote, so a
/// taker is never charged a rate they didn't see.
pub fn quoted_fee(configured_bps: u16, expected_bps: u16) -> Result<u16> {
    require!(configured_bps == expected_bps, fee::FeeQuoteChanged);
    Ok(configured_bps)
}

/// Largest share of a club market's taker fee that may go to the club: 50%.
pub const MAX_CLUB_FEE_SHARE_BPS: u16 = 5_000;

/// Splits an already charged taker fee between the club and the protocol.
///
/// The trader's total fee is unchanged; only its destination is divided. The
/// club share rounds down, so the protocol keeps any fractional atom and the
/// two parts always add up to `fee`.
///
/// # Inputs
/// `fee`: taker fee in collateral atoms; `share_bps`: club share with denominator 10,000.
///
/// # Errors
/// `ClubFeeShareTooHigh` above `MAX_CLUB_FEE_SHARE_BPS`.
///
/// # Returns
/// `Ok((club, protocol))` with `club + protocol == fee`.
pub fn split_club_fee(fee: u64, share_bps: u16) -> Result<(u64, u64)> {
    require!(
        share_bps <= MAX_CLUB_FEE_SHARE_BPS,
        crate::errors::club::ClubFeeShareTooHigh
    );
    // fee * 5_000 fits in u128, and the quotient is at most fee / 2.
    let club = (u128::from(fee) * u128::from(share_bps) / BASIS_POINTS_DENOMINATOR) as u64;
    Ok((club, fee - club))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn club_fee_split_rounds_toward_the_protocol_and_conserves_the_fee() {
        assert_eq!(split_club_fee(0, 5_000).unwrap(), (0, 0));
        assert_eq!(split_club_fee(1, 5_000).unwrap(), (0, 1));
        assert_eq!(split_club_fee(3, 5_000).unwrap(), (1, 2));
        assert_eq!(split_club_fee(10_000, 2_500).unwrap(), (2_500, 7_500));
        assert_eq!(split_club_fee(999, 0).unwrap(), (0, 999));
        assert_eq!(
            split_club_fee(u64::MAX, 5_000).unwrap(),
            (u64::MAX / 2, u64::MAX - u64::MAX / 2)
        );
        for fee in [1, 7, 9_999, 123_456_789, u64::MAX] {
            for share in [1, 33, 2_500, MAX_CLUB_FEE_SHARE_BPS] {
                let (club, protocol) = split_club_fee(fee, share).unwrap();
                assert_eq!(club + protocol, fee);
                assert!(club <= protocol);
            }
        }
        assert!(split_club_fee(100, MAX_CLUB_FEE_SHARE_BPS + 1).is_err());
    }

    #[test]
    fn zero_fee_rate_charges_nothing() {
        assert_eq!(calculate_taker_fee(50_000_000, 0).unwrap(), 0);
    }

    #[test]
    fn zero_quote_quantity_charges_nothing() {
        assert_eq!(calculate_taker_fee(0, MAX_TAKER_FEE_BPS).unwrap(), 0);
    }

    #[test]
    fn exact_percentage_fee_is_calculated_in_quote_atoms() {
        // 100 bps is 1%: 1% of 1,000,000 quote atoms is 10,000.
        assert_eq!(calculate_taker_fee(1_000_000, 100).unwrap(), 10_000);
    }

    #[test]
    fn fractional_fee_rounds_up_to_one_quote_atom() {
        // 1 * 1 / 10,000 is below one atom, but nonzero fees use ceiling
        // division so tiny fills cannot avoid the protocol charge.
        assert_eq!(calculate_taker_fee(1, 1).unwrap(), 1);
    }

    #[test]
    fn maximum_fee_rate_is_allowed() {
        assert_eq!(
            calculate_taker_fee(10_000, MAX_TAKER_FEE_BPS).unwrap(),
            1_000
        );
    }

    #[test]
    fn fee_rate_above_maximum_is_rejected() {
        let result = calculate_taker_fee(10_000, MAX_TAKER_FEE_BPS + 1);

        assert!(result.is_err());
    }

    #[test]
    fn largest_quote_quantity_does_not_overflow() {
        // At the 10% cap, ceiling(u64::MAX / 10) remains representable.
        assert_eq!(
            calculate_taker_fee(u64::MAX, MAX_TAKER_FEE_BPS).unwrap(),
            u64::MAX / 10 + 1
        );
    }

    #[test]
    fn fee_never_exceeds_gross_quote_quantity_at_allowed_rates() {
        let quote_quantities = [1, 2, 9, 10, 9_999, 10_000, 1_000_000, u64::MAX];
        let fee_rates = [1, 25, 100, MAX_TAKER_FEE_BPS];

        for quote_quantity in quote_quantities {
            for fee_bps in fee_rates {
                let fee = calculate_taker_fee(quote_quantity, fee_bps).unwrap();

                assert!(fee > 0);
                assert!(fee <= quote_quantity);
            }
        }
    }
}
