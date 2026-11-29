import { area, type Shape } from './shapes.js';
import { check } from './status';

async function run(shapes: Shape[]): Promise<number> {
  let total = 0;
  for (const s of shapes) total += area(s);
  return total;
}

const total = await run([{ kind: 'square', size: 2 }, { kind: 'square', size: 3 }]);
console.log('total', total);
try {
  check(total);
} catch (e) {
  console.log('caught', (e as Error).message);
}
