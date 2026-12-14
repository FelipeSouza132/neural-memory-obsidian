import type { PointerState } from './types';

interface Track {
  x: number;
  y: number;
  sx: number;
  sy: number;
  t0: number;
}

/** Entrada unificada mouse / toque / caneta via Pointer Events (funciona no Safari iOS). */
export class Input {
  readonly pointer: PointerState = { nx: 0, ny: 0, px: 0, py: 0, inside: false, down: false, type: 'mouse' };
  onDragStart?: () => void;
  onDrag?: (dx: number, dy: number) => void;
  onDragEnd?: () => void;
  onTap?: (px: number, py: number) => void;
  onDoubleTap?: (px: number, py: number) => void;
  onPinch?: (ratio: number) => void;
  onWheel?: (delta: number) => void;
  onHover?: (px: number, py: number) => void;

  private tracks = new Map<number, Track>();
  private pinchDist = 0;
  private moved = 0;
  private lastTap = 0;
  private rect: DOMRect;

  constructor(private el: HTMLElement) {
    this.rect = el.getBoundingClientRect();
    el.style.touchAction = 'none';
    el.addEventListener('pointerdown', this.down);
    el.addEventListener('pointermove', this.move);
    el.addEventListener('pointerup', this.up);
    el.addEventListener('pointercancel', this.up);
    el.addEventListener('pointerleave', this.leave);
    el.addEventListener('wheel', this.wheel, { passive: false });
    el.addEventListener('contextmenu', this.noCtx);
  }

  dispose() {
    const el = this.el;
    el.removeEventListener('pointerdown', this.down);
    el.removeEventListener('pointermove', this.move);
    el.removeEventListener('pointerup', this.up);
    el.removeEventListener('pointercancel', this.up);
    el.removeEventListener('pointerleave', this.leave);
    el.removeEventListener('wheel', this.wheel);
    el.removeEventListener('contextmenu', this.noCtx);
  }

  refreshRect() {
    this.rect = this.el.getBoundingClientRect();
  }

  private noCtx = (e: Event) => e.preventDefault();

  private setPos(e: PointerEvent) {
    const r = this.rect.width ? this.rect : (this.rect = this.el.getBoundingClientRect());
    const p = this.pointer;
    p.px = e.clientX - r.left;
    p.py = e.clientY - r.top;
    p.nx = (p.px / r.width) * 2 - 1;
    p.ny = -((p.py / r.height) * 2 - 1);
    p.type = (e.pointerType as PointerState['type']) || 'mouse';
  }

  private down = (e: PointerEvent) => {
    this.refreshRect();
    this.setPos(e);
    try {
      this.el.setPointerCapture(e.pointerId);
    } catch {
      /* alguns navegadores recusam em pointers sintéticos */
    }
    this.tracks.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t0: performance.now() });
    this.pointer.down = true;
    this.pointer.inside = true;
    if (this.tracks.size === 1) {
      this.moved = 0;
      this.onDragStart?.();
    } else if (this.tracks.size === 2) {
      this.pinchDist = this.currentPinch();
    }
  };

  private currentPinch(): number {
    const [a, b] = [...this.tracks.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  private move = (e: PointerEvent) => {
    this.setPos(e);
    this.pointer.inside = true;
    const t = this.tracks.get(e.pointerId);
    if (!t) {
      this.onHover?.(this.pointer.px, this.pointer.py);
      return;
    }
    const dx = e.clientX - t.x;
    const dy = e.clientY - t.y;
    t.x = e.clientX;
    t.y = e.clientY;
    this.moved += Math.abs(dx) + Math.abs(dy);
    if (this.tracks.size === 1) {
      this.onDrag?.(dx, dy);
    } else if (this.tracks.size >= 2) {
      const d = this.currentPinch();
      if (this.pinchDist > 0 && d > 0) this.onPinch?.(d / this.pinchDist);
      this.pinchDist = d;
    }
  };

  private up = (e: PointerEvent) => {
    const t = this.tracks.get(e.pointerId);
    this.tracks.delete(e.pointerId);
    try {
      this.el.releasePointerCapture(e.pointerId);
    } catch {
      /* noop */
    }
    if (!t) return;
    if (this.tracks.size === 0) {
      this.pointer.down = false;
      if (e.pointerType !== 'mouse') this.pointer.inside = false;
      this.onDragEnd?.();
      const dur = performance.now() - t.t0;
      if (this.moved < 10 && dur < 450 && e.type === 'pointerup') {
        this.setPos(e);
        const now = performance.now();
        if (now - this.lastTap < 320) {
          this.onDoubleTap?.(this.pointer.px, this.pointer.py);
          this.lastTap = 0;
        } else {
          this.lastTap = now;
          this.onTap?.(this.pointer.px, this.pointer.py);
        }
      }
    } else if (this.tracks.size === 1) {
      this.pinchDist = 0;
    }
  };

  private leave = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && !this.pointer.down) this.pointer.inside = false;
  };

  private wheel = (e: WheelEvent) => {
    e.preventDefault();
    const k = e.deltaMode === 1 ? 33 : 1;
    this.onWheel?.(e.deltaY * k);
  };
}
