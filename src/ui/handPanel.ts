// Floating controls of the Hand tool: grip, twist, pose and Hold, plus keyboard shortcuts.
import { HAND_POSES, type HandTool } from '../physics/handGrab/handTool';
import { isOneOf } from './sidebar';

export interface HandPanel {
  sync(): void;
}

export function createHandPanel(hand: HandTool): HandPanel {
  const panel = document.getElementById('hand-panel');
  const grip = document.getElementById('slider-hand-grip');
  const twist = document.getElementById('slider-hand-twist');
  const hold = document.getElementById('btn-hand-hold');
  const poses = [...document.querySelectorAll<HTMLElement>('[data-hand-pose]')];

  if (grip instanceof HTMLInputElement) grip.addEventListener('input', () => hand.set({ grip: Number(grip.value) }));
  if (twist instanceof HTMLInputElement) twist.addEventListener('input', () => hand.set({ twistDeg: Number(twist.value) }));
  hold?.addEventListener('click', () => (hand.settings.hold ? hand.release() : hand.set({ hold: true })));
  for (const btn of poses) {
    btn.addEventListener('click', () => {
      const pose = btn.dataset.handPose;
      if (isOneOf(HAND_POSES, pose)) hand.set({ pose });
    });
  }

  window.addEventListener('keydown', (e) => {
    if (!hand.active || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    const { twistDeg, depthMM } = hand.settings;
    if (e.code === 'KeyQ') hand.set({ twistDeg: twistDeg - 3 });
    else if (e.code === 'KeyE') hand.set({ twistDeg: twistDeg + 3 });
    else if (e.code === 'KeyW') hand.set({ depthMM: depthMM + 2 });
    else if (e.code === 'KeyS') hand.set({ depthMM: depthMM - 2 });
    else if (e.code === 'KeyH' && !e.repeat) { if (hand.settings.hold) hand.release(); else hand.set({ hold: true }); }
    else if (e.code === 'Escape') hand.release();
  });

  return {
    sync(): void {
      panel?.classList.toggle('hidden', !hand.active);
      panel?.classList.toggle('flex', hand.active);
      const s = hand.settings;
      if (grip instanceof HTMLInputElement) grip.value = String(s.grip);
      if (twist instanceof HTMLInputElement) twist.value = String(s.twistDeg);
      const mark = (el: HTMLElement, on: boolean): void => {
        el.setAttribute('aria-pressed', String(on));
        for (const c of ['bg-sky-500', 'text-slate-950']) el.classList.toggle(c, on);
        el.classList.toggle('text-slate-300', !on);
      };
      for (const btn of poses) mark(btn, btn.dataset.handPose === s.pose);
      if (hold) mark(hold, s.hold);
    },
  };
}
