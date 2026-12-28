/** While this page is in front for a moment, what the person was typing or clicking in Zephorget must not end up here. */
const KINDS = ['keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'compositionstart', 'paste', 'drop', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'click', 'auxclick', 'dblclick', 'contextmenu'];
/** It ends by itself, in case the browser stops the worker before it can say so. */
const MOST_MS = 25_000;
/** New frames, and frames that take the keyboard, are looked for this often. */
const LOOK_MS = 50;
const HOW = { capture: true, passive: false } as AddEventListenerOptions;
let timer: ReturnType<typeof setTimeout> | undefined, looking: ReturnType<typeof setInterval> | undefined, cover: HTMLElement | undefined;
/** A dialog that opens is dealt with before anything can be clicked in it. */
const opened = new MutationObserver(() => onTop());
/** A frame that loads again keeps its window and loses its listeners, so the page in it counts. */
const covered = new Map<Window, Document>();

/** Only what a person does. What the agent does here isn't trusted by the browser, so it passes. */
const stop = (e: Event) => { if (!e.isTrusted) return; e.preventDefault(); e.stopImmediatePropagation(); };
const root = (el: Element) => (globalThis as { chrome?: { dom?: { openOrClosedShadowRoot?(el: Element): ShadowRoot | null } } }).chrome?.dom?.openOrClosedShadowRoot?.(el) ?? el.shadowRoot;

/** What has the keyboard, also inside shadow roots and frames. A frame of another website can't be listened in, so it loses the keyboard. */
function holdKeys(win: Window) {
  if (covered.get(win) !== win.document) { covered.set(win, win.document); for (const kind of KINDS) win.addEventListener(kind, stop, HOW); }
  let el = win.document.activeElement;
  for (let inner; el && (inner = root(el)?.activeElement);) el = inner;
  if (el?.tagName !== 'IFRAME' && el?.tagName !== 'FRAME') return;
  const frame = el as HTMLIFrameElement;
  if (frame.contentDocument) holdKeys(frame.contentWindow!); else frame.blur();
}
/**
 * Clicks on a frame never reach this page, so something lies on top of everything. Fully see-through, the browser would send
 * clicks straight to a frame of another website; this can't be seen, but it counts.
 */
function layCover() {
  cover = document.createElement('div');
  cover.popover = 'manual';
  for (const [name, value] of Object.entries({ position: 'fixed', inset: '0', width: '100vw', height: '100vh', 'max-width': 'none', 'max-height': 'none', margin: '0', padding: '0', border: '0', background: 'rgb(0 0 0 / 0.4%)', opacity: '1', 'pointer-events': 'auto' })) cover.style.setProperty(name, value, 'important');
  onTop();
}
/** A dialog of the page can be on top of it, or make everything outside of that dialog count for nothing. Then it goes inside, on top again. */
function onTop() {
  if (!cover) return;
  let at: Element | null = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
  for (let inner; at && at !== cover && (inner = root(at)?.elementFromPoint(innerWidth / 2, innerHeight / 2)) && inner !== at;) at = inner;
  if (at === cover) return;
  let dialog: Element | null = null;
  for (let el = at; el && !(dialog = el.closest(':modal'));) el = (el.getRootNode() as ShadowRoot).host ?? null;
  (dialog ?? document.documentElement).append(cover);
  try { cover.showPopover(); } catch { cover.style.setProperty('z-index', '2147483647', 'important'); }
}
export function shield(on: boolean) {
  if (on && cover) return; // Asked again, for a page that may be new. This one isn't.
  clearTimeout(timer); clearInterval(looking); opened.disconnect();
  cover?.remove(); cover = undefined;
  for (const win of covered.keys()) try { for (const kind of KINDS) win.removeEventListener(kind, stop, HOW); } catch { /* That frame is gone. */ }
  covered.clear();
  if (!on) return;
  layCover();
  holdKeys(window);
  opened.observe(document, { subtree: true, attributeFilter: ['open', 'popover'] });
  looking = setInterval(() => { onTop(); holdKeys(window); }, LOOK_MS);
  timer = setTimeout(shield, MOST_MS, false);
}
