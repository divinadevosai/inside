import { Card, Broken } from '@/components/Card';

function page(): string {
  const items = [{ title: 'Tea', price: 2.5 }, { title: 'Water' }];
  return items.map((item) => Card(item)).join('');
}

console.log(page());
try {
  Broken({});
} catch (e) {
  console.log('broke:', (e as Error).message);
}
