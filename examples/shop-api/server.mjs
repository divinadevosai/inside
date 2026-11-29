// A small shop API to watch with Inside:   npx inside examples/shop-api/server.mjs
// Then open http://localhost:3000/ and click around. One route is slow, and one has a bug.
import { createServer } from 'node:http';
import { findProduct, listProducts, findCustomer } from './db.mjs';
import { priceBasket } from './pricing.mjs';

async function homePage() {
  const products = await listProducts();
  const links = products.map((p) => `<li><a href="/product/${p.id}">${p.name}</a> · £${p.price}</li>`).join('');
  return `<h1>Corner Shop</h1><ul>${links}</ul>
    <p><a href="/basket?items=1,2,2">Price a basket</a> · <a href="/report">Sales report (slow)</a> · <a href="/customer/7">Customer 7 (has a bug)</a></p>`;
}

async function productPage(id) {
  const product = await findProduct(id);
  if (!product) return notFound();
  return `<h1>${product.name}</h1><p>£${product.price}</p><p><a href="/">Back</a></p>`;
}

async function basketPage(query) {
  const ids = query.get('items').split(',').map(Number);
  const total = await priceBasket(ids);
  return `<h1>Your basket</h1><p>Total: £${total.toFixed(2)}</p><p><a href="/">Back</a></p>`;
}

function salesReport() {
  // deliberately slow: works out a running total the long way round
  let total = 0;
  for (let day = 0; day < 400; day++) total += dailySales(day);
  return `<h1>Sales report</h1><p>£${total.toFixed(2)} over 400 days</p><p><a href="/">Back</a></p>`;
}

function dailySales(day) {
  let sum = 0;
  for (let i = 0; i < 20000; i++) sum += Math.sin(day * i) * 0.01 + 0.02;
  return sum;
}

async function customerPage(id) {
  const customer = await findCustomer(id);
  // bug: some customers have no address yet
  return `<h1>${customer.name}</h1><p>Ships to ${customer.address.city}</p>`;
}

function notFound() {
  return '<h1>Not found</h1>';
}

async function route(req) {
  const url = new URL(req.url, 'http://localhost');
  const [, page, id] = url.pathname.split('/');
  if (!page) return homePage();
  if (page === 'product') return productPage(Number(id));
  if (page === 'basket') return basketPage(url.searchParams);
  if (page === 'report') return salesReport();
  if (page === 'customer') return customerPage(Number(id));
  return notFound();
}

async function handle(req, res) {
  try {
    const html = await route(req);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
  } catch (err) {
    console.error('500 on', req.url, '-', err.message);
    res.writeHead(500, { 'content-type': 'text/plain' }).end('Something went wrong: ' + err.message);
  }
}

const port = Number(process.env.PORT) || 3000;
createServer(handle).listen(port, () => console.log(`Corner Shop running at http://localhost:${port}/`));
