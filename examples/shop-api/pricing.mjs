import { findProduct } from './db.mjs';

export async function priceBasket(ids) {
  const items = await Promise.all(ids.map((id) => findProduct(id)));
  const subtotal = items.reduce((sum, item) => sum + item.price, 0);
  return applyOffers(subtotal, items.length);
}

function applyOffers(subtotal, count) {
  const offer = count >= 3 ? 0.1 : 0;
  return subtotal * (1 - offer);
}
