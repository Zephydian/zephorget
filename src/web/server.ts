import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZodError, z } from 'zod';
import { Bridge } from '../browser/bridge.ts';
import { makeDoor } from '../browser/door.ts';
import { EXTENSION_ID } from '../browser/protocol.ts';
import { claudeCode } from '../chat/claude.ts';
import { Chat, type ChatOptions } from '../chat/session.ts';
import { Refusal } from '../core/errors.ts';
import { FIELDS } from '../core/fields.ts';
import type { Keychain } from '../core/keychain.ts';
import { Owner } from '../core/owner.ts';
import type { Recipe } from '../core/recipe.ts';
import { deleteEverything, openStore, type Clock } from '../core/store.ts';
import { Reminders } from '../remind/schedule.ts';
import { buildView } from './view.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml' };
const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin',
};

const id = z.uuid();
const bodies = {
  approve: z.strictObject({ listing_ids: z.array(id).min(1).max(100), include_optional: z.array(z.enum(FIELDS)).default([]) }),
  resolve: z.strictObject({ listing_id: id, event: z.enum(['by_hand', 'dismiss']) }),
  check: z.strictObject({ listing_id: id, seen: z.enum(['listed', 'not_listed']) }),
  search: z.strictObject({ broker_id: z.string(), outcome: z.enum(['listed', 'not_listed']), url: z.url().optional() }),
  chat: z.strictObject({ text: z.string().trim().min(1).max(4000) }),
};

export interface DashboardOptions {
  dir: string; keychain: Keychain; recipes: ReadonlyMap<string, Recipe>; clock?: Clock; port?: number;
  /** Stops when no page has asked for anything for this long. */
  idleMs?: number; chat?: Partial<ChatOptions>; /** Gives the chat's agent Zephorget's own browser. Not offered to anyone yet. */ ownBrowser?: boolean; reminders?: Reminders; onClose?: () => void;
}

export async function startDashboard(options: DashboardOptions) {
  const { dir, keychain, recipes, idleMs = 3 * 60_000 } = options;
  const store = await openStore(dir, keychain, options.clock);
  const owner = new Owner(store, recipes);
  const door = makeDoor(dir);
  const chat = new Chat({ dir, driver: claudeCode(), ...(options.ownBrowser && { browser: () => door.files.chat ?? null }), ...options.chat });
  const bridge = new Bridge({ store, recipes, port: () => (server.address() as AddressInfo).port, /** Started by hand, the MCP server could belong to any agent, so nobody is named then. */ company: () => (options.ownBrowser ? chat.receiver : '') });
  const reminders = options.reminders ?? new Reminders(dir);
  // Keeps the schedule working after an update moved Node or Zephorget.
  if (store.settings().reminders === 'on') await reminders.turnOn(recipes).catch(() => owner.saveSettings({ reminders: 'off' }));
  const token = randomBytes(32).toString('base64url');
  const logos = [...recipes.keys()].filter((name) => existsSync(join(root, 'brokers/logos', `${name}.png`)));
  let lastSeen = Date.now();
  let closing: Promise<void> | undefined;

  const actions: Record<string, (body: unknown) => unknown> = {
    'GET /api/view': () => {
      // Sites with no public search are offered on the Review screen once there are details to send.
      if (store.hasProfile()) owner.offerUnsearched();
      return { ...buildView(store, owner, recipes), logos, can_remind: reminders.supported, extension: bridge.state, agent_tabs: bridge.hasTabs };
    },
    'GET /api/chat': () => ({ state: chat.state, messages: chat.messages, agent: chat.agent }),
    'POST /api/chat': (b) => { chat.send(bodies.chat.parse(b).text); return {}; },
    'POST /api/chat/stop': () => { chat.stop(); return {}; },
    'POST /api/profile': (b) => { owner.saveProfile(b); return {}; },
    'POST /api/settings': async (b) => {
      const changes = z.record(z.string(), z.unknown()).parse(b);
      if (changes.reminders === 'on') await reminders.turnOn(recipes);
      if (changes.reminders === 'off') await reminders.turnOff();
      owner.saveSettings(changes);
      return {};
    },
    'POST /api/reminders/test': async () => { await reminders.test(recipes); return {}; },
    'POST /api/approve': (b) => { const { listing_ids, include_optional } = bodies.approve.parse(b); return owner.approve(listing_ids, { include_optional }); },
    'POST /api/resolve': (b) => { const { listing_id, event } = bodies.resolve.parse(b); return owner.resolve(listing_id, event); },
    'POST /api/check': (b) => { const { listing_id, seen } = bodies.check.parse(b); return owner.recordCheck(listing_id, seen); },
    'POST /api/search': (b) => {
      const { broker_id, outcome, url } = bodies.search.parse(b);
      return owner.recordSearch(broker_id, outcome, outcome === 'listed' ? [{ url, shown: 'Added by hand', reason: 'You said this is you', match: 'strong' }] : []);
    },
    'POST /api/extension/busy': () => { bridge.busy(); return {}; },
    'POST /api/extension/show': () => { bridge.show(); return {}; },
    'POST /api/extension/code': () => ({ code: bridge.newCode() }),
    'POST /api/delete-everything': async (b) => {
      z.strictObject({ confirm: z.literal('delete everything') }).parse(b);
      chat.stop();
      door.close();
      const forgotten = await bridge.forget();
      await reminders.turnOff();
      store.close();
      await deleteEverything(dir, keychain);
      // A browser that was busy asks again soon, and then hears that the pairing is over.
      setTimeout(() => void close(), forgotten ? 500 : 35_000).unref();
      return { extension_forgotten: forgotten };
    },
  };

  const server = createServer(async (req, res) => {
    const address = server.address() as AddressInfo | null;
    const send = (status: number, body: string | Buffer, type = 'application/json') => { res.writeHead(status, { ...HEADERS, 'Content-Type': type }).end(body); };
    const answer = async (work: () => unknown) => {
      try {
        send(200, JSON.stringify(await work() ?? {}));
      } catch (error) {
        if (error instanceof Refusal) send(409, JSON.stringify({ code: error.code, message: error.message }));
        else if (error instanceof ZodError) send(400, JSON.stringify({ code: 'invalid', message: 'Some details need fixing', fields: Object.fromEntries(error.issues.map((i) => [String(i.path[0] ?? ''), i.message])) }));
        else send(500, '{"message":"Something went wrong inside Zephorget"}');
      }
    };
    // A web page elsewhere can point its own name at this computer. Only the real address is accepted.
    const self = `127.0.0.1:${address?.port}`;
    const { origin } = req.headers;
    // The one exception: our own extension, and only for its own requests. Saying it's the extension isn't enough; each one is signed too.
    const extension = origin === `chrome-extension://${EXTENSION_ID}`;
    if (req.headers.host !== self || (origin && origin !== `http://${self}` && !extension)) return send(403, '{"message":"Not allowed"}');
    const path = new URL(req.url ?? '/', `http://${self}`).pathname;
    if (extension !== path.startsWith('/extension/')) return send(403, '{"message":"Not allowed"}');
    if (extension) {
      if (req.method !== 'POST') return send(403, '{"message":"Not allowed"}');
      const gone = new AbortController();
      res.on('close', () => gone.abort());
      return answer(async () => bridge.extension(path.slice(11), await readJson(req), gone.signal));
    }
    if (path.startsWith('/browser/')) {
      // For the agent's MCP server. No page has any business here, not even ours.
      if (origin || req.method !== 'POST') return send(403, '{"message":"Not allowed"}');
      const fromChat = tokenMatches(req, door.secrets.chat);
      if (!fromChat && !tokenMatches(req, door.secrets.other)) return send(401, '{"message":"Not allowed"}');
      lastSeen = Date.now();
      const gone = new AbortController();
      res.on('close', () => gone.abort());
      return answer(async () => bridge.tool(path.slice(9), await readJson(req), fromChat, gone.signal));
    }
    if (!path.startsWith('/api/')) return sendFile(path, recipes, send);
    if (!tokenMatches(req, token)) return send(401, '{"message":"This link has expired. Open Zephorget again."}');
    const action = actions[`${req.method} ${path}`];
    if (!action) return send(404, '{"message":"Not found"}');
    lastSeen = Date.now();
    return answer(async () => action(req.method === 'POST' ? await readJson(req) : undefined));
  });

  const timer = setInterval(() => { if (Date.now() - lastSeen > idleMs && chat.state !== 'working' && !bridge.waiting) void close(); }, Math.min(idleMs, 5000));
  timer.unref();
  function close(): Promise<void> {
    return closing ??= (async () => {
      clearInterval(timer);
      // The page is gone, so the session is over: the agent closes its tabs first.
      await chat.end();
      await bridge.close();
      door.close();
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      try { store.close(); } catch { /* already closed */ }
      options.onClose?.();
    })();
  }

  await new Promise<void>((ready, fail) => server.once('error', fail).listen(options.port ?? 0, '127.0.0.1', ready));
  const { port } = server.address() as AddressInfo;
  door.open(port);
  // After the #, so the token is never sent in a request line or saved in a log.
  return { url: `http://127.0.0.1:${port}/#${token}`, port, token, close };
}

function tokenMatches(req: IncomingMessage, token: string) {
  const given = Buffer.from(req.headers.authorization ?? '');
  const wanted = Buffer.from(`Bearer ${token}`);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req as AsyncIterable<Buffer>) {
    if ((size += chunk.length) > 100_000) throw new Refusal('too_big', 'That is too much to send at once');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new Refusal('bad_request', 'That could not be read'); }
}

/** Only named files are served: the page itself, its fonts, and logos of brokers we know. */
function sendFile(path: string, recipes: ReadonlyMap<string, Recipe>, send: (status: number, body: string | Buffer, type?: string) => void) {
  const logo = /^\/logos\/([a-z0-9-]+)\.png$/.exec(path)?.[1];
  const file = path === '/' ? join(root, 'dist/ui/index.html')
    : /^\/(app\.(js|css)|icon\.svg|fonts\/[a-z0-9-]+\.woff2)$/.test(path) ? join(root, 'dist/ui', path)
      : logo && recipes.has(logo) ? join(root, 'brokers/logos', `${logo}.png`) : null;
  if (!file || !existsSync(file)) return send(404, 'Not found', 'text/plain');
  send(200, readFileSync(file), TYPES[extname(file)]);
}
