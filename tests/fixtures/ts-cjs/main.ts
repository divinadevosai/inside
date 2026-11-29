const { double } = require('./math');
function go(x: number): number {
  return double(x) + 1;
}
console.log('cjs', go(20));
