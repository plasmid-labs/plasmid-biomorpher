/** Controller interface for the non-blocking in-app toast notification banner. */
export interface ToastController {
  showToast(message: string): void;
}

/**
 * Creates a toast banner controller bound to `toastEl` (or `#toast-banner` when omitted).
 * Clears any pending hide timer on subsequent notifications.
 */
export function createToastController(
  toastEl?: HTMLElement | null,
  durationMs = 2400,
): ToastController {
  let timer: ReturnType<typeof globalThis.setTimeout> | undefined;

  function resolveToastElement(): HTMLElement | null {
    if (toastEl !== undefined) return toastEl;
    return typeof document !== 'undefined' ? document.getElementById('toast-banner') : null;
  }

  function showToast(message: string): void {
    const el = resolveToastElement();
    if (!el) return;
    el.textContent = message;
    el.classList.remove('opacity-0', 'translate-y-2');
    globalThis.clearTimeout(timer);
    timer = globalThis.setTimeout(() => {
      el.classList.add('opacity-0', 'translate-y-2');
    }, durationMs);
  }

  return { showToast };
}
