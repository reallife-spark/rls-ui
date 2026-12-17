export type DiffLineKind = 'add' | 'remove';

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
}

export interface TextDiff {
  added: number;
  removed: number;
  summary: string;
  lines: DiffLine[];
}

/**
 * A real, content-derived diff for the review banner. Common prefix and suffix
 * lines are trimmed, then the remaining block is reported exactly. It is not a
 * patch format: Accept/Revert work on the whole before/after strings, so no
 * fuzzy application is needed.
 */
export function diffText(before: string, after: string, limit = 6): TextDiff {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA -= 1;
    endB -= 1;
  }
  const removed = a.slice(start, endA + 1);
  const added = b.slice(start, endB + 1);
  const lines: DiffLine[] = [
    ...removed.map(text => ({ kind: 'remove' as const, text })),
    ...added.map(text => ({ kind: 'add' as const, text })),
  ].slice(0, Math.max(0, limit));
  return {
    added: added.length,
    removed: removed.length,
    summary: `+${added.length} / −${removed.length}`,
    lines,
  };
}
