// A pretend database: every query takes a few milliseconds, like a real one would.
const products = [
  { id: 1, name: 'Oat milk', price: 1.85 },
  { id: 2, name: 'Sourdough loaf', price: 3.4 },
  { id: 3, name: 'Free-range eggs (6)', price: 2.6 },
];
const customers = [
  { id: 5, name: 'Morag', address: { city: 'Glasgow' } },
  { id: 7, name: 'Callum' }, // no address yet
];

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function listProducts() {
  await delay(8);
  return products;
}

export async function findProduct(id) {
  await delay(5);
  return products.find((p) => p.id === id);
}

export async function findCustomer(id) {
  await delay(12);
  return customers.find((c) => c.id === id);
}
