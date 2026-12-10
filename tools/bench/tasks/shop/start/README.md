# Corner shop checkout

Prices are in öre (integers). A cart line is `{ sku, qty }`.

How a total is made, in this order:
1. Subtotal: unit price × quantity for every line.
2. Promotions (promo codes) lower the subtotal.
3. A percentage discount (`discountPercent`, 0–100) is taken from what is left, **before tax**.
4. Tax is added: 25% on the discounted amount, rounded to the nearest öre (half up).
5. Shipping: 4900 öre, free when the discounted amount before tax is 50000 öre or more.

Checkout reserves stock for every line first. If anything fails (unknown SKU, not enough stock, a payment that is
declined), nothing may stay reserved: every reservation made for that checkout is released.
