import { setSplitRatio } from './workspace.ts';
import type { SplitNode, ViewNode } from './types.ts';

export interface SplitRenderContext {
  renderChild(node: ViewNode, path: string): HTMLElement;
  onRatioChange(node: SplitNode, ratios: number[]): void;
}

export interface SplitterOptions {
  handle: HTMLElement;
  container: HTMLElement;
  panes: HTMLElement[];
  index: number;
  direction: SplitNode['direction'];
  ratios: number[];
  defaults: number[];
  limits?: Array<[number, number]>;
  labels: string[];
  apply: (ratios: number[]) => void;
  onDone?: (ratios: number[]) => void;
}

function applyRatio(wrapper: HTMLElement, ratio: number, direction: SplitNode['direction']): void {
  const percent = `${(ratio * 100).toFixed(4)}%`;
  if (direction === 'horizontal') wrapper.style.width = percent;
  else wrapper.style.height = percent;
}

export { applyRatio };

/** The single pointer-capture splitter implementation used by every draggable boundary. */
export function mountSplitter(options: SplitterOptions): void {
  const { handle, container, panes, index, direction, ratios, defaults, limits, labels, apply, onDone } = options;
  const shield = document.getElementById('drag-shield-overlay')!;
  const hud = document.getElementById('resize-hud-badge')!;
  const indicator = document.getElementById('layout-ratio-indicator');

  const updateHud = () => {
    const text = labels.map((label, i) => `${label} ${Math.round(ratios[i] * 100)}%`).join(' | ');
    hud.textContent = text;
    if (indicator && ratios.length === 3) indicator.textContent = text;
  };

  handle.addEventListener('pointerdown', event => {
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    handle.classList.add('active');
    shield.classList.remove('hidden');
    hud.classList.remove('hidden');
    const rect = container.getBoundingClientRect();

    const move = (moveEvent: PointerEvent) => {
      const position = direction === 'horizontal' ? moveEvent.clientX : moveEvent.clientY;
      const size = direction === 'horizontal' ? rect.width : rect.height;
      if (!size) return;
      const before = ratios.slice(0, index).reduce((sum, value) => sum + value, 0);
      const pairTotal = ratios[index] + ratios[index + 1];
      const boundary = (position - (direction === 'horizontal' ? rect.left : rect.top)) / size;
      const pairValue = Math.max(0.02, Math.min(pairTotal * 0.98, boundary - before));
      setSplitRatio(ratios, index, pairValue, limits).forEach((ratio, i) => { ratios[i] = ratio; });
      apply(ratios);
      updateHud();
    };
    const up = () => {
      handle.classList.remove('active');
      shield.classList.add('hidden');
      hud.classList.add('hidden');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      onDone?.([...ratios]);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  });

  handle.addEventListener('dblclick', () => {
    defaults.forEach((ratio, i) => { ratios[i] = ratio; });
    apply(ratios);
    hud.classList.add('hidden');
    shield.classList.add('hidden');
    onDone?.([...ratios]);
  });
}

function labelFor(node: ViewNode): string {
  if (node.type === 'leaf') {
    return ({ 'file-explorer': 'Files', graph: 'Graph', terminal: 'Terminal', studio: 'Studio', vm: 'VM', collabora: 'Desktop', opencode: 'OpenCode', gitea: 'Gitea' } as Record<string, string>)[node.view] || node.view;
  }
  // A tab group is labelled by the view it currently shows, not by its kind.
  if (node.type === 'tabs') return labelFor(node.children[node.currentTab ?? 0] ?? node.children[0]);
  return 'Split';
}

/** Build one config-driven split, including its child panes and splitter handles. */
export function mountSplit(host: HTMLElement, node: SplitNode, ctx: SplitRenderContext): HTMLElement {
  const container = document.createElement('div');
  container.dataset.split = node.id;
  // `relative` anchors the absolutely-positioned handles so they sit on the
  // pane boundaries without consuming layout width (which would skew the
  // configured 18/50/32 ratios).
  container.className = node.direction === 'horizontal'
    ? 'relative flex w-full h-full min-h-0 min-w-0'
    : 'relative flex flex-col w-full h-full min-h-0 min-w-0';

  const defaults = [...node.ratio];
  const wrappers = node.children.map((child, index) => {
    const wrapper = document.createElement('div');
    wrapper.className = 'shrink-0 min-h-0 min-w-0 overflow-hidden flex flex-col';
    applyRatio(wrapper, node.ratio[index], node.direction);
    const childElement = ctx.renderChild(child, `${node.id}:${index}`);
    childElement.style.width = '100%';
    childElement.style.height = '100%';
    wrapper.appendChild(childElement);
    return wrapper;
  });

  // The header indicator shows the configured split, not the drag HUD default.
  if (node.direction === 'horizontal' && node.children.length === 3) {
    const indicator = document.getElementById('layout-ratio-indicator');
    if (indicator) {
      indicator.textContent = node.children
        .map((child, index) => `${labelFor(child)} ${Math.round(node.ratio[index] * 100)}%`)
        .join(' | ');
    }
  }

  const handles: Array<{ el: HTMLElement; index: number }> = [];
  const positionHandles = (ratios: number[]) => {
    handles.forEach(({ el, index }) => {
      const cumulative = ratios.slice(0, index + 1).reduce((sum, value) => sum + value, 0) * 100;
      const offset = `calc(${cumulative.toFixed(4)}% - 2.5px)`;
      if (node.direction === 'horizontal') el.style.left = offset;
      else el.style.top = offset;
    });
  };
  const apply = (ratios: number[]) => {
    ratios.forEach((ratio, i) => applyRatio(wrappers[i], ratio, node.direction));
    positionHandles(ratios);
  };
  const labels = node.children.map(labelFor);

  wrappers.forEach(wrapper => container.appendChild(wrapper));
  node.children.forEach((_, index) => {
    if (index === node.children.length - 1) return;
    const handle = document.createElement('div');
    handle.dataset.splitter = `${node.id}:${index}`;
    handle.className = node.direction === 'horizontal' ? 'resizer-v' : 'resizer-h';
    handle.style.position = 'absolute';
    if (node.direction === 'horizontal') { handle.style.top = '0'; handle.style.bottom = '0'; }
    else { handle.style.left = '0'; handle.style.right = '0'; }
    handle.title = `Drag to resize ${labels[index]} / ${labels[index + 1]} (Double-click to reset)`;
    handles.push({ el: handle, index });
    mountSplitter({
      handle, container, panes: wrappers, index, direction: node.direction,
      ratios: node.ratio, defaults, limits: node.limits, labels, apply,
      onDone: () => ctx.onRatioChange(node, node.ratio),
    });
    container.appendChild(handle);
  });
  positionHandles(node.ratio);

  host.appendChild(container);
  return container;
}
