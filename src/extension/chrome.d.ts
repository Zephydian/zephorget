/** Only the parts of Chrome's extension API used here. */
declare namespace chrome {
  interface Event<F> { addListener(listener: F): void }
  namespace runtime {
    interface MessageSender { id?: string; origin?: string; url?: string }
    type OnMessage = (message: unknown, sender: MessageSender, reply: (answer: unknown) => void) => boolean | void;
    const id: string;
    const onMessage: Event<OnMessage>;
    const onMessageExternal: Event<OnMessage>;
    function getManifest(): { version: string };
    function getURL(path: string): string;
    function sendMessage(message: unknown): Promise<unknown>;
  }
  namespace storage {
    interface Area { get(key: string): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void>; remove(key: string | string[]): Promise<void>; setAccessLevel(options: { accessLevel: 'TRUSTED_CONTEXTS' }): Promise<void> }
    const local: Area;
    const session: Area;
  }
  namespace alarms {
    const onAlarm: Event<() => void>;
    function create(name: string, info: { periodInMinutes: number }): Promise<void>;
    function clear(name: string): Promise<boolean>;
  }
  namespace permissions { function contains(wanted: { origins: string[] }): Promise<boolean> }
  namespace tabs {
    interface Tab { id?: number; url?: string; pendingUrl?: string; title?: string; status?: string }
    const onRemoved: Event<(tabId: number) => void>;
    const onReplaced: Event<(added: number, removed: number) => void>;
    function create(options: { url: string; active?: boolean }): Promise<Tab>;
    function get(tabId: number): Promise<Tab>;
    function update(tabId: number, options: { url: string }): Promise<Tab | undefined>;
    function remove(tabId: number): Promise<void>;
    function query(filter: { active: boolean; currentWindow: boolean }): Promise<Tab[]>;
  }
  namespace scripting {
    type Injection = { target: { tabId: number }; injectImmediately: boolean };
    function executeScript(what: Injection & { files: string[] }): Promise<unknown>;
    function executeScript<A, R>(what: Injection & { func: (given: A) => R; args: [A] }): Promise<{ result?: Awaited<R> }[]>;
  }
}

/** The sites this extension was built for, by broker id. Filled in by scripts/build-extension.ts. */
declare const SITES: Record<string, import('../browser/protocol.ts').SiteInfo>;
