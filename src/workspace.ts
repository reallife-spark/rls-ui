import type { ViewNode } from './types.ts';

/** Collect every leaf view name from a workspace tree, recursively. */
export function walkViewNames(node: ViewNode): string[] {
  if (node.type === 'leaf') return [node.view];
  return node.children.flatMap(walkViewNames);
}

/** Find the first leaf node for a view type. */
export function findView(node: ViewNode, view: string): ViewNode | undefined {
  if (node.type === 'leaf') return node.view === view ? node : undefined;
  for (const child of node.children) {
    const found = findView(child, view);
    if (found) return found;
  }
  return undefined;
}

/**
 * Change one ratio in a split and rebalance its siblings proportionally so the
 * total stays 1, honouring each sibling's configured [min, max] limits.
 */
export function setSplitRatio(
  ratios: number[],
  index: number,
  value: number,
  limits?: Array<[number, number]>,
): number[] {
  if (index < 0 || index >= ratios.length) return [...ratios];
  const result = [...ratios];
  const others = ratios.map((_, i) => i).filter(i => i !== index);
  const minOf = (i: number) => limits?.[i]?.[0] ?? 0.02;
  const maxOf = (i: number) => limits?.[i]?.[1] ?? 1;

  let target = Math.min(maxOf(index), Math.max(minOf(index), value));
  target = Math.min(target, 1 - others.reduce((sum, i) => sum + minOf(i), 0));
  target = Math.max(target, 1 - others.reduce((sum, i) => sum + maxOf(i), 0));
  result[index] = target;

  const remainder = 1 - target;
  const currentSum = others.reduce((sum, i) => sum + (result[i] || 0), 0);
  others.forEach(i => {
    result[i] = currentSum > 0 ? (result[i] / currentSum) * remainder : remainder / others.length;
  });

  for (let pass = 0; pass < 8; pass++) {
    let deficit = 0;
    others.forEach(i => {
      if (result[i] < minOf(i)) { deficit += minOf(i) - result[i]; result[i] = minOf(i); }
    });
    if (deficit <= 1e-12) break;
    const donors = others.filter(i => result[i] > minOf(i) + 1e-12);
    const capacity = donors.reduce((sum, i) => sum + result[i] - minOf(i), 0);
    if (!capacity) break;
    donors.forEach(i => { result[i] -= deficit * ((result[i] - minOf(i)) / capacity); });
  }
  return result;
}
