"""Demonstrate two independent checkout failures."""

import pytest


def test_free_shipping_over_50() -> None:
    shipping_fee = 5
    assert shipping_fee == 0


def test_cart_subtotal() -> None:
    assert sum([25, 35]) == 60


@pytest.mark.skip(reason="Gift cards are disabled in this store")
def test_gift_card_balance() -> None:
    pass


def test_discount_applied_before_tax() -> None:
    total = 60 * 1.1 - 10
    assert total == 55
