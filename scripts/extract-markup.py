"""Regenerate src/views/markup.ts from the frozen prototype's exact markup."""
import re
from pathlib import Path

root = Path(__file__).resolve().parent.parent
target = root / 'src/views/markup.ts'
if 'export const officeMarkup' in target.read_text():
    raise SystemExit(
        'src/views/markup.ts is now hand-maintained (officeMarkup). '
        'Extraction from the frozen prototype would revert the Collabora view; do not regenerate.'
    )
src = (root / 'docs/prototype/index.html').read_text().splitlines()
ranges = {
    'headerMarkup': (132, 171),
    'overlayMarkup': (173, 179),
    'fileExplorerMarkup': (184, 234),
    'centerHeaderMarkup': (246, 303),
    'graphMarkup': (308, 370),
    'graphPaneMarkup': (309, 332),
    'terminalPaneMarkup': (337, 369),
    'studioMarkup': (375, 465),
    'vmMarkup': (470, 560),
    'openCodeMarkup': (570, 649),
}
out = [
    '// Generated from docs/prototype/index.html — exact prototype markup, inline handlers removed.',
    '// Regenerate with: python3 scripts/extract-markup.py',
    '',
]
for name, (start, end) in ranges.items():
    text = '\n'.join(src[start - 1:end])
    text = re.sub(r'onclick="triggerQuickPrompt\(\'([^\']*)\'\)"', r'data-quick-prompt="\1"', text)
    text = re.sub(r'onclick="setCenterMode\(\'([^\']+)\'\)"', r'data-workspace="\1"', text)
    text = re.sub(r'onclick="setStudioSubMode\(\'([^\']+)\'\)"', r'data-studio-mode="\1"', text)
    text = re.sub(r'onclick="applyOpenCodeUiMutation\(\'([^\']+)\'\)"', r'data-ui-mutation="\1"', text)
    for call, attribute in {
        'requestOpenCodeDocEdit()': 'data-doc-edit="true"',
        'acceptAiDocDiff()': 'data-accept-diff="true"',
        'rejectAiDocDiff()': 'data-reject-diff="true"',
        'toggleVmInputCapture()': 'data-vm-capture="true"',
        'resetVmGuestWindows()': 'data-vm-reset="true"',
        'triggerAiVmAutomation()': 'data-vm-automate="true"',
    }.items():
        text = text.replace(f'onclick="{call}"', attribute)
    text = re.sub(r'\s+onclick="[^"]*"', '', text)
    text = text.replace('\\', '\\\\').replace('`', '\\`').replace('${', '\\${')
    out.append(f'export const {name} = `{text}`;\n')
target = root / 'src/views/markup.ts'
target.parent.mkdir(parents=True, exist_ok=True)
target.write_text('\n'.join(out))
print(f'{target.relative_to(root)}: {target.stat().st_size} bytes')
