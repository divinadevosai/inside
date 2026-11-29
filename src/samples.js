// Example programs, each picked to show off something different about walking through a run.
export const SAMPLES = [
  {
    id: 'checkout',
    title: 'The checkout bug',
    blurb: 'The total comes out as £418.49 when it should be £45.89. Rewind and grab rooms until you find where it goes wrong.',
    code: `// A shop checkout with a bug: the total is far too high.
// Rewind through the run and grab each room to see where it goes wrong.
const cart = [
  { name: 'Coffee beans', price: 12.5, qty: 2 },
  { name: 'Mug', price: 8, qty: 1 },
  { name: 'Filter papers', price: 3.25, qty: 4 },
];

function lineTotal(item) {
  return item.price * item.qty;
}

function subtotal(items) {
  let sum = 0;
  for (const item of items) {
    sum += lineTotal(item);
  }
  return sum;
}

function addShipping(total, country) {
  // these rates were typed into a settings form...
  const rates = { UK: '4.99', EU: 9.99 };
  return total + rates[country];
}

function applyDiscount(total, code) {
  const discounts = { WELCOME10: 0.1 };
  const off = discounts[code] || 0;
  return total * (1 - off);
}

function formatPrice(amount) {
  return '£' + Number(amount).toFixed(2);
}

function checkout(items, country, code) {
  const sub = subtotal(items);
  const withShipping = addShipping(sub, country);
  const total = applyDiscount(withShipping, code);
  return formatPrice(total);
}

const receipt = checkout(cart, 'UK', 'WELCOME10');
console.log('Total to pay:', receipt);
`,
  },
  {
    id: 'crash',
    title: 'The crash',
    blurb: 'It throws a TypeError. Jump straight to the red room, then rewind to see which call handed it nothing.',
    code: `// Sends a welcome email to each new user, then crashes on one of them.
// Press "Jump to error", then rewind to see where the missing value came from.
const users = [
  { id: 1, name: 'Ava', email: 'ava@example.com', teamId: 10 },
  { id: 2, name: 'Ben', email: 'ben@example.com', teamId: 20 },
  { id: 3, name: 'Cal', email: 'cal@example.com', teamId: 30 },
];
const teams = [
  { id: 10, name: 'Design' },
  { id: 20, name: 'Engineering' },
];

function findTeam(id) {
  return teams.find(team => team.id === id);
}

function greeting(user) {
  const team = findTeam(user.teamId);
  return 'Welcome to ' + team.name + ', ' + user.name + '!';
}

function sendEmail(to, body) {
  console.log('to ' + to + ': ' + body);
  return true;
}

function welcomeAll(list) {
  let sent = 0;
  for (const user of list) {
    if (sendEmail(user.email, greeting(user))) sent++;
  }
  return sent;
}

welcomeAll(users);
`,
  },
  {
    id: 'fib',
    title: 'Recursion: Fibonacci',
    blurb: 'A tree of calls that keeps asking the same questions. Watch it branch, and see the hot spots.',
    code: `// The slow way to work out Fibonacci numbers: every call asks two more.
// Notice how often fib(2) and fib(1) get worked out again and again.
function fib(n) {
  if (n < 2) return n;
  return fib(n - 1) + fib(n - 2);
}

const answer = fib(7);
console.log('fib(7) =', answer);
`,
  },
  {
    id: 'sort',
    title: 'Quicksort',
    blurb: 'Watch a list get split around a pivot, again and again, until every piece is sorted.',
    code: `// Quicksort: pick a pivot, split the list around it, sort each side.
function quicksort(list) {
  if (list.length <= 1) return list;
  const pivot = list[0];
  const smaller = list.slice(1).filter(x => x < pivot);
  const larger = list.slice(1).filter(x => x >= pivot);
  return [...quicksort(smaller), pivot, ...quicksort(larger)];
}

const sorted = quicksort([38, 7, 91, 24, 3, 66, 15, 50, 72, 9]);
console.log(sorted.join(', '));
`,
  },
  {
    id: 'bank',
    title: 'A bank account',
    blurb: 'Classes and methods: follow the balance as money moves, and grab the call that refuses a payment.',
    code: `// A tiny bank: accounts, deposits, transfers, and one payment that bounces.
class Account {
  constructor(owner, balance) {
    this.owner = owner;
    this.balance = balance;
  }
  deposit(amount) {
    this.balance = this.balance + amount;
    return this.balance;
  }
  withdraw(amount) {
    if (amount > this.balance) {
      throw new Error(this.owner + ' only has £' + this.balance);
    }
    this.balance = this.balance - amount;
    return this.balance;
  }
}

function transfer(from, to, amount) {
  try {
    from.withdraw(amount);
    to.deposit(amount);
    return 'sent £' + amount;
  } catch (err) {
    return 'refused: ' + err.message;
  }
}

const ava = new Account('Ava', 120);
const ben = new Account('Ben', 30);
console.log(transfer(ava, ben, 50));
console.log(transfer(ben, ava, 200));
console.log(transfer(ben, ava, 25));
`,
  },
];
