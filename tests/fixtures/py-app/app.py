import asyncio
from shop import Account, line_total


def subtotal(items):
    total = 0
    for item in items:
        total += line_total(item)
    return total


def fib(n):
    return n if n < 2 else fib(n - 1) + fib(n - 2)


def countdown(n):
    while n > 0:
        yield n
        n -= 1


async def fetch(name, delay):
    await asyncio.sleep(delay)
    return parse(name)


def parse(name):
    return name.upper()


async def gather():
    return await asyncio.gather(fetch("tea", 0.02), fetch("milk", 0.01))


def main():
    cart = [{"price": 2.5, "qty": 2}, {"price": 1.25, "qty": 4}]
    print("subtotal", subtotal(cart))
    print("fib", fib(6))
    print("countdown", list(countdown(3)))
    print("fetched", asyncio.run(gather()))
    ava = Account("Ava", 30)
    try:
        ava.withdraw(50)
    except ValueError as e:
        print("refused:", e)


main()
