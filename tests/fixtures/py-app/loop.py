def day(d):
    s = 0
    for i in range(200):
        s += i * d
    return s


def report():
    return sum(day(d) for d in range(6000))


report()
