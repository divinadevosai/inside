export interface Shape {
  kind: string;
  size: number;
}

export function area(s: Shape): number {
  const scale: number = 2;
  return s.size * s.size * scale;
}
