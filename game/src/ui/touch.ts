/**
 * Touch controls for landscape phones (UX §4):
 * - left half: floating stick (move)
 * - right half: drag to look (yaw/pitch), quick horizontal flick = shoulder check (UX-121/122)
 * - buttons are separate DOM elements and handle their own pointers
 */
export interface TouchState {
  stick: { x: number; y: number }; // x = right, y = forward, length 0..1
  sprint: boolean;
  /** Accumulated look deltas since last read (radians). */
  dYaw: number;
  dPitch: number;
  /** -1 / +1 when a shoulder-check flick happened since last read. */
  flick: number;
  /** Edge-triggered button presses since last read. */
  request: boolean;
  pass: boolean;
}

const STICK_RADIUS = 60; // CSS px
const LOOK_SENS = 0.0055; // rad per CSS px
const FLICK_SPEED = 1.2; // px per ms (UX-121: 1,200dp/s)
const FLICK_MIN_PX = 60;

export const createTouchControls = (root: HTMLElement, stickEl: HTMLElement, knobEl: HTMLElement): TouchState => {
  const st: TouchState = { stick: { x: 0, y: 0 }, sprint: false, dYaw: 0, dPitch: 0, flick: 0, request: false, pass: false };
  let stickId: number | null = null;
  let stickOrigin = { x: 0, y: 0 };
  let lookId: number | null = null;
  let lookLast = { x: 0, y: 0, t: 0 };
  let lookStart = { x: 0, y: 0, t: 0 };
  let flicked = false;

  const showStick = (x: number, y: number, visible: boolean) => {
    stickEl.style.display = visible ? 'block' : 'none';
    stickEl.style.left = `${x - STICK_RADIUS}px`;
    stickEl.style.top = `${y - STICK_RADIUS}px`;
    knobEl.style.transform = 'translate(0px, 0px)';
  };

  root.addEventListener('pointerdown', (e) => {
    if (e.target !== root) return; // buttons handle themselves
    root.setPointerCapture(e.pointerId);
    if (e.clientX < window.innerWidth * 0.45 && stickId === null) {
      stickId = e.pointerId;
      stickOrigin = { x: e.clientX, y: e.clientY };
      showStick(e.clientX, e.clientY, true);
    } else if (lookId === null) {
      lookId = e.pointerId;
      lookLast = lookStart = { x: e.clientX, y: e.clientY, t: performance.now() };
      flicked = false;
    }
  });

  root.addEventListener('pointermove', (e) => {
    if (e.pointerId === stickId) {
      let dx = e.clientX - stickOrigin.x;
      let dy = e.clientY - stickOrigin.y;
      const l = Math.hypot(dx, dy);
      if (l > STICK_RADIUS) {
        dx *= STICK_RADIUS / l;
        dy *= STICK_RADIUS / l;
      }
      knobEl.style.transform = `translate(${dx}px, ${dy}px)`;
      st.stick = { x: dx / STICK_RADIUS, y: -dy / STICK_RADIUS };
      // Pushing the stick to the rim = sprint (UX-311).
      st.sprint = l > STICK_RADIUS * 1.15;
    } else if (e.pointerId === lookId) {
      const now = performance.now();
      const dx = e.clientX - lookLast.x;
      const dy = e.clientY - lookLast.y;
      const dt = Math.max(1, now - lookLast.t);
      const fastX = Math.abs(dx / dt) > FLICK_SPEED && Math.abs(e.clientX - lookStart.x) > FLICK_MIN_PX && now - lookStart.t < 200;
      if (!flicked && fastX) {
        flicked = true;
        st.flick = Math.sign(e.clientX - lookStart.x);
      }
      if (!flicked) {
        st.dYaw += dx * LOOK_SENS;
        st.dPitch -= dy * LOOK_SENS;
      }
      lookLast = { x: e.clientX, y: e.clientY, t: now };
    }
  });

  const end = (e: PointerEvent) => {
    if (e.pointerId === stickId) {
      stickId = null;
      st.stick = { x: 0, y: 0 };
      st.sprint = false;
      showStick(0, 0, false);
    } else if (e.pointerId === lookId) {
      lookId = null;
    }
  };
  root.addEventListener('pointerup', end);
  root.addEventListener('pointercancel', end);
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
