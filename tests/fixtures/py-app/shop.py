# helpers the main script imports, so the trace covers more than one file
class Account:
    def __init__(self, owner, balance):
        self.owner = owner
        self.balance = balance

    def withdraw(self, amount):
        if amount > self.balance:
            raise ValueError(f"{self.owner} only has £{self.balance}")
        self.balance -= amount
        return self.balance


def line_total(item):
    return item["price"] * item["qty"]
