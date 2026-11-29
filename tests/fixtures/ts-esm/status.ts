// an enum needs real code generated, so this file goes through transform mode and a line map
export enum Status {
  Ok,
  Broken,
}

export function check(n: number): Status {
  if (n > 10) {
    throw new Error('too big: ' + n);
  }
  return Status.Ok;
}
