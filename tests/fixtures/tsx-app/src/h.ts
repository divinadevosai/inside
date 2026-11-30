// a tiny stand-in for React.createElement, so the test needs no packages
export const Fragment = 'fragment';
export function h(tag: string, props: Record<string, unknown> | null, ...children: unknown[]): string {
  const inner = children.flat().join('');
  return tag === Fragment ? inner : `<${tag}>${inner}</${tag}>`;
}
