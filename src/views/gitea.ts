import { GITEA_URL, giteaSignInUrl, resolveGiteaTarget } from '../data/gitea.ts';
import type { ViewContext } from '../types.ts';

function toolbarButton(id: string, label: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.id = id;
  button.type = 'button';
  button.className = 'px-2 py-0.5 rounded border border-gh-border bg-gh-bg text-gh-text text-[10px] hover:border-gh-accent whitespace-nowrap';
  button.textContent = label;
  return button;
}

function openButton(url: string): HTMLAnchorElement {
  const button = document.createElement('a');
  button.id = 'gitea-open-browser';
  button.href = url;
  button.target = '_blank';
  button.rel = 'noopener';
  button.className = 'px-2 py-0.5 rounded border border-gh-border bg-gh-bg text-gh-text text-[10px] hover:border-gh-accent whitespace-nowrap';
  button.textContent = 'Open in browser ↗';
  return button;
}

/** The Forge workspace hosts Gitea itself, not a native API-shaped imitation. */
export function createGitea(_ctx: ViewContext, state?: Record<string, unknown>): HTMLElement {
  const element = document.createElement('section');
  element.id = 'view-gitea-workspace';
  element.dataset.view = 'gitea';

  const raw = typeof state?.url === 'string' ? state.url : GITEA_URL;
  const target = resolveGiteaTarget(raw, window.location.origin);
  const wrapper = document.createElement('div');
  wrapper.className = 'w-full h-full flex flex-col min-h-0';

  const toolbar = document.createElement('div');
  toolbar.className = 'flex items-center justify-between gap-2 px-2 py-1 border-b border-gh-border text-[10px] text-gh-muted shrink-0';
  const hint = document.createElement('span');
  hint.id = 'gitea-hint';
  hint.textContent = target.kind === 'frame'
    ? 'Private Gitea · sign in to see your repos and issues'
    : 'Gitea can only be embedded from https://real-life.dev.';
  const actions = document.createElement('div');
  actions.className = 'flex items-center gap-1.5 shrink-0';

  const openUrl = target.kind === 'frame' ? target.url : GITEA_URL;
  const reload = toolbarButton('gitea-reload', 'Reload');
  const signIn = document.createElement('a');
  signIn.id = 'gitea-signin';
  signIn.href = giteaSignInUrl();
  signIn.target = '_blank';
  signIn.rel = 'noopener';
  signIn.className = 'px-2 py-0.5 rounded border border-gh-border bg-gh-bg text-gh-text text-[10px] hover:border-gh-accent whitespace-nowrap';
  signIn.textContent = 'Sign in ↗';
  actions.append(reload, signIn, openButton(openUrl));
  toolbar.append(hint, actions);
  wrapper.appendChild(toolbar);

  if (target.kind === 'frame') {
    const frameHolder = document.createElement('div');
    frameHolder.className = 'flex-1 min-h-0 relative';
    const frame = document.createElement('iframe');
    frame.id = 'gitea-frame';
    frame.title = 'Spark Development Forge';
    frame.className = 'w-full h-full border-0 bg-white';
    frame.allow = 'clipboard-read; clipboard-write; fullscreen';
    frame.src = target.url;

    const error = document.createElement('div');
    error.id = 'gitea-error';
    error.className = 'hidden absolute inset-0 flex-col items-center justify-center gap-3 p-6 text-center bg-gh-bg text-gh-muted';
    error.innerHTML = '<p>Gitea could not be reached. Check the connection and retry, or open it in a new tab.</p>';
    const errorActions = document.createElement('div');
    errorActions.className = 'flex items-center gap-2';
    const retry = toolbarButton('gitea-retry', 'Retry');
    errorActions.append(retry, openButton(openUrl));
    error.appendChild(errorActions);

    const showError = (): void => {
      error.classList.remove('hidden');
      error.classList.add('flex');
    };
    frame.addEventListener('error', showError);
    retry.addEventListener('click', () => {
      error.classList.add('hidden');
      error.classList.remove('flex');
      frame.src = target.url;
    });
    reload.addEventListener('click', () => {
      error.classList.add('hidden');
      error.classList.remove('flex');
      // Reassigning src is the same-origin-safe reload path for the frame.
      frame.src = target.url;
    });

    frameHolder.append(frame, error);
    wrapper.appendChild(frameHolder);
  } else {
    const fallback = document.createElement('div');
    fallback.id = 'gitea-fallback';
    fallback.className = 'flex-1 min-h-0 flex flex-col items-center justify-center gap-3 text-center p-6 text-gh-muted';
    const message = document.createElement('p');
    message.textContent = 'Gitea can only be embedded from https://real-life.dev. Sign in in a new tab from here.';
    fallback.append(message, openButton(openUrl));
    reload.addEventListener('click', () => {
      // Fallback has no frame to reload; keep the control honest by opening the target.
      window.open(openUrl, '_blank', 'noopener');
    });
    wrapper.appendChild(fallback);
  }

  element.appendChild(wrapper);
  return element;
}
