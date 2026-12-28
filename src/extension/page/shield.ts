/** While this page is in front for a moment, what the person was typing or clicking in Zephorget must not end up here. */
const KINDS = ['keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'compositionstart', 'paste', 'drop', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'click', 'auxclick', 'dblclick', 'contextmenu'];
/** It ends by itself, in case the browser stops the worker before it can say so. */
const MOST_MS = 25_000;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Only what a person does. What the agent does here isn't trusted by the browser, so it passes. */
const stop = (e: Event) => { if (!e.isTrusted) return; e.preventDefault(); e.stopImmediatePropagation(); };
export function shield(on: boolean) {
  clearTimeout(timer);
  for (const kind of KINDS) (on ? addEventListener : removeEventListener)(kind, stop, { capture: true, passive: false } as AddEventListenerOptions);
  if (on) timer = setTimeout(shield, MOST_MS, false);
}
