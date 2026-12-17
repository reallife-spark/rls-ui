import type { ViewContext, ViewName } from '../types.ts';
import { createFileExplorer } from './file-explorer.ts';
import { createGraph, disposeGraph } from './graph.ts';
import { createTerminal } from './terminal.ts';
import { createOpenCode } from './opencode.ts';
import { createStudio } from './studio.ts';
import { createCollabora } from './collabora.ts';
import { createVm } from './vm.ts';
import { createGitea } from './gitea.ts';
import { createLocalAi } from './local-ai.ts';

/** The lifecycle contract every view implements (Obsidian ItemView-style). */
export interface ViewDefinition {
  id: ViewName;
  mount(container: HTMLElement, ctx: ViewContext, state?: Record<string, unknown>): void;
  update?(state?: unknown): void;
  unmount?(): void;
}

function fromFactory(
  id: ViewName,
  factory: (ctx: ViewContext, state?: Record<string, unknown>) => HTMLElement,
  unmount?: () => void,
): ViewDefinition {
  return {
    id,
    mount(container, ctx, state) {
      const element = factory(ctx, state);
      element.style.width = '100%';
      element.style.height = '100%';
      container.appendChild(element);
    },
    unmount,
  };
}

/** Single source of truth for view types; used by the shell to mount workspace leaves. */
export const VIEW_REGISTRY: Record<ViewName, ViewDefinition> = {
  'file-explorer': fromFactory('file-explorer', createFileExplorer),
  graph: fromFactory('graph', createGraph, disposeGraph),
  terminal: fromFactory('terminal', createTerminal),
  studio: fromFactory('studio', createStudio),
  collabora: fromFactory('collabora', createCollabora),
  vm: fromFactory('vm', createVm),
  opencode: fromFactory('opencode', createOpenCode),
  gitea: fromFactory('gitea', createGitea),
  'local-ai': fromFactory('local-ai', createLocalAi),
};
