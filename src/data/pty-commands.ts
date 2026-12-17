// Cockpit verbs are intercepted before a line reaches the real shell. Every
// other command (pipes, ANSI programs, arbitrary shell syntax) passes through.
const COCKPIT_VERBS = new Set(['help', 'ls', 'cd', 'clear', 'studio', 'vm', 'desktop', 'graph', 'focus']);
// These collide with ordinary shell usage ("ls -la", "help gcc", "clear -x"),
// so only the bare verb is a cockpit command; with arguments they run in bash.
const BARE_ONLY_VERBS = new Set(['help', 'ls', 'clear']);
// A line is only intercepted when it is a bare cockpit verb with simple
// arguments. Any shell operator means the user wants the real shell, even when
// the line starts with a cockpit verb (e.g. "ls | sort" or "cd x && make").
const SHELL_OPERATORS = /[|;&<>$`(){}]/;

export function isCockpitCommand(raw: string): boolean {
  const command = raw.trim();
  if (SHELL_OPERATORS.test(command)) return false;
  const parts = command.split(/\s+/);
  const verb = parts[0]?.toLowerCase();
  if (!verb || !COCKPIT_VERBS.has(verb)) return false;
  return !(BARE_ONLY_VERBS.has(verb) && parts.length > 1);
}

/** Applies the same line-editing rules xterm input uses, without a DOM. */
export function updateCommandLine(line: string, data: string): string {
  // Control keys that abort or redraw the line clear the local buffer too, so
  // a later real command cannot be mistaken for a cockpit verb. Scan the whole
  // chunk: a pasted "help\x03" must reset just as a lone Ctrl-C does.
  if (/[\x03\x04\x0c\x15]/.test(data)) return '';
  // Cursor/paste sequences contain ESC. Ignore the whole chunk rather than let
  // stray sequence bytes such as "[A" pollute the local line buffer.
  if (data.includes('\x1b')) return line;
  // Fold left-to-right so an interleaved backspace edits text in this chunk,
  // not text typed earlier: "help\x7f" must leave "hel", not "help".
  for (const char of data) {
    if (char === '\x7f') line = line.slice(0, -1);
    else if (char >= ' ') line += char;
  }
  return line;
}
