import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createToastController } from '../../src/ui/toast';

function createMockElement() {
  const classes = new Set(['opacity-0', 'translate-y-2']);
  return {
    textContent: 'Ready',
    classList: {
      add: (...tokens: string[]) => tokens.forEach((t) => classes.add(t)),
      remove: (...tokens: string[]) => tokens.forEach((t) => classes.delete(t)),
      has: (token: string) => classes.has(token),
    },
  };
}

describe('createToastController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows message and hides after durationMs, resetting timer on rapid calls', () => {
    const el = createMockElement();
    const controller = createToastController(el as unknown as HTMLElement, 2400);

    controller.showToast('Saved snapshot');
    expect(el.textContent).toBe('Saved snapshot');
    expect(el.classList.has('opacity-0')).toBe(false);
    expect(el.classList.has('translate-y-2')).toBe(false);

    vi.advanceTimersByTime(1500);
    controller.showToast('Updated');
    expect(el.textContent).toBe('Updated');

    vi.advanceTimersByTime(1500);
    expect(el.classList.has('opacity-0')).toBe(false);

    vi.advanceTimersByTime(900);
    expect(el.classList.has('opacity-0')).toBe(true);
    expect(el.classList.has('translate-y-2')).toBe(true);
  });

  it('returns safely when no toast element exists', () => {
    const controller = createToastController(null);
    expect(() => controller.showToast('No element')).not.toThrow();
  });
});
