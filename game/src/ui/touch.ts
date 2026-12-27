/**
 * Touch controls for landscape phones (UX §4), following what mobile shooters do:
 * - left half: stick that appears under the thumb, with a dead zone and an origin that follows the thumb,
 *   so reversing direction never needs a long drag back
 * - right half: drag to look, 1:1 with the finger (no acceleration, no gesture that takes the view over)
 * - look-around button: hold and drag to turn only the head, let go to face forward again; tap = look behind
 */
export interface TouchState {
  stick: { x: number; y: number }; // x = right, y = forward, length 0..1
  sprint: boolean;
  /** Accumulated look deltas since last read (CSS px). */
  lookX: number;
  lookY: number;
}

export const STICK = {
  radius: 60, // CSS px
  dead: 0.12,
  full: 0.85, // full jog speed before the rim, so the thumb need not be exact
  sprintOn: 1.15, // push past the rim to sprint (UX-311)...
  sprintOff: 0.95, // ...and it holds until the thumb clearly comes back
  leash: 1.35, // beyond this the origin follows the thumb
};

/** Thumb offset (px) -> stick output, sprint state and how far the origin has to follow. */
export const readStick = (dx: number, dy: number, sprinting: boolean) => {
  const l = Math.hypot(dx, dy) / STICK.radius;
  const m = Math.min(1, Math.max(0, (l - STICK.dead) / (STICK.full - STICK.dead)));
  const ux = l > 0 ? dx / (l * STICK.radius) : 0;
  const uy = l > 0 ? dy / (l * STICK.radius) : 0;
  const over = Math.max(0, l - STICK.leash) * STICK.radius;
  return { x: m ? ux * m : 0, y: m ? -uy * m : 0, sprint: l > (sprinting ? STICK.sprintOff : STICK.sprintOn), followX: ux * over, followY: uy * over };
};

export const createTouchControls = (root: HTMLElement, stickEl: HTMLElement, knobEl: HTMLElement): TouchState => {
  const st: TouchState = { stick: { x: 0, y: 0 }, sprint: false, lookX: 0, lookY: 0 };
  let stickId: number | null = null;
  let origin = { x: 0, y: 0 };
  let lookId: number | null = null;
  let lookLast = { x: 0, y: 0 };

  const placeStick = () => {
    stickEl.style.left = `${origin.x - STICK.radius}px`;
    stickEl.style.top = `${origin.y - STICK.radius}px`;
  };

  root.addEventListener('pointerdown', (e) => {
    if (e.target !== root) return; // buttons handle themselves
    root.setPointerCapture(e.pointerId);
    if (e.clientX < window.innerWidth * 0.45 && stickId === null) {
      stickId = e.pointerId;
      origin = { x: e.clientX, y: e.clientY };
      placeStick();
      knobEl.style.transform = 'translate(0px, 0px)';
      stickEl.style.display = 'block';
    } else if (lookId === null) {
      lookId = e.pointerId;
      lookLast = { x: e.clientX, y: e.clientY };
    }
  });

  root.addEventListener('pointermove', (e) => {
    if (e.pointerId === stickId) {
      const s = readStick(e.clientX - origin.x, e.clientY - origin.y, st.sprint);
      st.stick = { x: s.x, y: s.y };
      st.sprint = s.sprint;
      if (s.followX || s.followY) {
        origin = { x: origin.x + s.followX, y: origin.y + s.followY };
        placeStick();
      }
      const dx = e.clientX - origin.x;
      const dy = e.clientY - origin.y;
      const k = Math.min(1, STICK.radius / Math.max(1, Math.hypot(dx, dy)));
      knobEl.style.transform = `translate(${dx * k}px, ${dy * k}px)`;
      stickEl.classList.toggle('sprint', s.sprint);
    } else if (e.pointerId === lookId) {
      st.lookX += e.clientX - lookLast.x;
      st.lookY += e.clientY - lookLast.y;
      lookLast = { x: e.clientX, y: e.clientY };
    }
  });

  const end = (e: PointerEvent) => {
    if (e.pointerId === stickId) {
      stickId = null;
      st.stick = { x: 0, y: 0 };
      st.sprint = false;
      stickEl.style.display = 'none';
      stickEl.classList.remove('sprint');
    } else if (e.pointerId === lookId) lookId = null;
  };
  root.addEventListener('pointerup', end);
  root.addEventListener('pointercancel', end);
  return st;
};

export interface FreeLook {
  held: boolean;
  /** Horizontal drag since last read (CSS px). */
  dx: number;
}

/** Look-around button: drag while held; `onTap` when it was only tapped. */
export const bindFreeLook = (el: HTMLElement, onTap: () => void): FreeLook => {
  const st: FreeLook = { held: false, dx: 0 };
  let id: number | null = null;
  let last = 0;
  let moved = 0;
  let downAt = 0;
  el.addEventListener('pointerdown', (e) => {
    if (id !== null) return;
    e.preventDefault();
    e.stopPropagation();
    id = e.pointerId;
    last = e.clientX;
    moved = 0;
    downAt = performance.now();
    st.held = true;
    el.classList.add('down');
    el.setPointerCapture(id);
  });
  el.addEventListener('pointermove', (e) => {
    if (e.pointerId !== id) return;
    st.dx += e.clientX - last;
    moved += Math.abs(e.clientX - last);
    last = e.clientX;
  });
  const up = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    id = null;
    st.held = false;
    el.classList.remove('down');
    if (e.type === 'pointerup' && moved < 10 && performance.now() - downAt < 300) onTap();
  };
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  return st;
};

export const bindButton = (el: HTMLElement, onPress: () => void, onRelease?: () => void): void => {
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    el.classList.add('down');
    el.setPointerCapture(e.pointerId);
    onPress();
  });
  const up = () => {
    el.classList.remove('down');
    onRelease?.();
  };
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
};
