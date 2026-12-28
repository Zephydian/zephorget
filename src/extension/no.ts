/** `maybe`: it had already started, so nobody can be sure that it didn't happen. */
export class No extends Error { readonly code: string; readonly maybe: boolean; constructor(code: string, message: string, maybe = false) { super(message); this.code = code; this.maybe = maybe; } }
