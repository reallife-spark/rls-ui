import { currentConfig } from '../persistence.ts';
import type { NotificationPreferences } from '../types.ts';

export type NotificationCategory = keyof NotificationPreferences;

export function notificationsSupported(): boolean {
  return typeof Notification !== 'undefined';
}

export function notificationPermission(): NotificationPermission | 'unsupported' {
  return notificationsSupported() ? Notification.permission : 'unsupported';
}

/** Ask the browser once per user action; a stored toggle alone is not a capability. */
export async function requestNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (!notificationsSupported()) return 'unsupported';
  if (Notification.permission !== 'default') return Notification.permission;
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export interface NotificationPolicyInput {
  enabled: boolean;
  supported: boolean;
  permission: NotificationPermission | 'unsupported';
  focused: boolean;
  visible: boolean;
}

/** Pure policy shared by the sender and its tests. */
export function shouldNotify(input: NotificationPolicyInput): boolean {
  if (!input.enabled || !input.supported || input.permission !== 'granted') return false;
  // A visible, focused tab is already showing the result; do not duplicate it.
  return !(input.focused && input.visible);
}

/**
 * Send a desktop notification only when the category is enabled, the browser
 * permission is granted, and the page is not the focused tab. Mirrors the
 * mobile rule that a settings toggle is not permission.
 */
export function notify(category: NotificationCategory, title: string, body: string): boolean {
  const preferences = currentConfig().preferences;
  const allowed = shouldNotify({
    enabled: preferences.notifications[category],
    supported: notificationsSupported(),
    permission: notificationPermission(),
    focused: typeof document !== 'undefined' && document.hasFocus(),
    visible: typeof document !== 'undefined' && document.visibilityState === 'visible',
  });
  if (!allowed) return false;
  try {
    new Notification(title, { body: body.slice(0, 180), tag: `rls-ui-${category}` });
    return true;
  } catch {
    return false;
  }
}
