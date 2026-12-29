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
    interface Area { get(key: string | string[]): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void>; remove(key: string | string[]): Promise<void>; setAccessLevel(options: { accessLevel: 'TRUSTED_CONTEXTS' }): Promise<void> }
    const local: Area;
    const session: Area;
  }
  namespace alarms {
    const onAlarm: Event<() => void>;
    function create(name: string, info: { periodInMinutes: number }): Promise<void>;
    function clear(name: string): Promise<boolean>;
  }
  namespace permissions {
    interface Some { origins: string[] }
    const onRemoved: Event<(what: Some) => void>;
    function contains(wanted: Some): Promise<boolean>;
    function request(wanted: Some): Promise<boolean>;
    function remove(what: Some): Promise<boolean>;
  }
  namespace tabs {
    interface Tab { id?: number; url?: string; pendingUrl?: string; title?: string; status?: string; active?: boolean; windowId?: number; groupId?: number; index?: number; discarded?: boolean }
    const onRemoved: Event<(tabId: number) => void>;
    const onUpdated: Event<(tabId: number, what: { status?: string }) => void>;
    const onReplaced: Event<(added: number, removed: number) => void>;
    function create(options: { url: string; active?: boolean; windowId?: number; index?: number }): Promise<Tab>;
    function ungroup(tabId: number): Promise<void>;
    function group(options: { tabIds: [number]; groupId?: number; createProperties?: { windowId: number } }): Promise<number>;
    function get(tabId: number): Promise<Tab>;
    function update(tabId: number, options: { url?: string; active?: boolean; autoDiscardable?: boolean }): Promise<Tab | undefined>;
    function remove(tabId: number): Promise<void>;
    function query(filter: { active?: true; currentWindow?: true; windowId?: number; url?: string }): Promise<Tab[]>;
    function move(tabId: number, to: { windowId: number; index: number }): Promise<Tab>;
  }
  namespace tabGroups {
    function get(groupId: number): Promise<{ windowId: number; title?: string; color: string }>;
    function query(options: { title: string; color: string; windowId: number }): Promise<{ id: number }[]>;
    function update(groupId: number, options: { title?: string; color: string }): Promise<unknown>;
  }
  namespace windows {
    interface Window { id?: number; focused: boolean; state?: string; tabs?: tabs.Tab[] }
    function get(windowId: number): Promise<Window>;
    function update(windowId: number, options: { focused: true; state?: 'normal' }): Promise<Window>;
    function create(options: { url?: string; tabId?: number; focused: boolean }): Promise<Window | undefined>;
  }
  namespace scripting {
    type Injection = { target: { tabId: number; documentIds?: string[] }; injectImmediately: boolean };
    function executeScript(what: Injection & { files: string[] }): Promise<{ documentId: string }[]>;
    function executeScript<A, R>(what: Injection & { func: (given: A) => R; args: [A] }): Promise<{ result?: Awaited<R> }[]>;
  }
}

/** The sites this extension was built for, by broker id. Filled in by scripts/build-extension.ts. */
declare const SITES: Record<string, import('../browser/protocol.ts').SiteInfo>;
