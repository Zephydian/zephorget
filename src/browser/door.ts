import { randomBytes } from 'node:crypto';
import { closeSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs';
import { Agent, request } from 'node:http';
import { join } from 'node:path';
import { Refusal } from '../core/errors.ts';
import { UNSURE } from './protocol.ts';

/**
 * How the MCP server reaches the open dashboard's browser, and nothing else of it. Each open dashboard leaves a file only
 * this person can read, with its port and a secret that works for the browser tools alone. The dashboard's own token is never in it.
 * The chat's agent gets a file and secret of its own, so the dashboard knows whose agent is asking.
 */
interface Door { port: number; secret: string; pid: number }
const NAME = /^browser-\d+\.json$/, ANY = /^browser-\d+(-chat)?\.json$/;

const running = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; } };
function read(file: string): Door | null {
  try { const door = JSON.parse(readFileSync(file, 'utf8')) as Door; return running(door.pid) ? door : null; } catch { return null; }
}
const doors = (dir: string, name = NAME) => { try { return readdirSync(dir).filter((f) => name.test(f)).map((f) => join(dir, f)); } catch { return []; } };

/** The dashboard's side. The secret has to exist before anyone can connect, so it is made first and saved once the port is known. */
export function makeDoor(dir: string) {
  const secrets = { chat: randomBytes(32).toString('base64url'), other: randomBytes(32).toString('base64url') };
  const files: { chat?: string; other?: string } = {};
  return {
    secrets, files,
    open(port: number) {
      for (const old of doors(dir, ANY)) if (!read(old)) rmSync(old, { force: true }); // Left behind by a dashboard that crashed.
      for (const who of ['chat', 'other'] as const) {
        const path = join(dir, `browser-${port}${who === 'chat' ? '-chat' : ''}.json`);
        rmSync(path, { force: true });
        const fd = openSync(path, 'wx', 0o600); // A new file, so nobody else's permissions are on it.
        try { writeSync(fd, JSON.stringify({ port, secret: secrets[who], pid: process.pid } satisfies Door)); } finally { closeSync(fd); }
        files[who] = path;
      }
    },
    close() { for (const who of ['chat', 'other'] as const) { if (files[who]) rmSync(files[who], { force: true }); delete files[who]; } },
  };
}

export type BrowserCall = (tool: string, input: unknown, signal?: AbortSignal) => Promise<unknown>;

/** The MCP server's side. The chat names its own dashboard's file; started by hand, the newest one that is open is used. */
export function throughDoor(dir: string, file?: string): BrowserCall {
  return async (tool, input, signal) => {
    const door = file ? read(file) : doors(dir).map((path) => ({ door: read(path), at: age(path) })).filter((d) => d.door).sort((a, b) => b.at - a.at)[0]?.door;
    if (!door) throw closed();
    const { status, data } = await post(door, `/browser/${tool}`, input, signal);
    if (status === 200) return data;
    if (status === 409 && typeof data.code === 'string') throw new Refusal(data.code, String(data.message));
    if (status === 400) throw new Refusal('bad_input', 'Those details don’t fit this tool');
    if (status === 401 || status === 403) throw closed();
    throw new Refusal('error', `Something went wrong inside Zephorget. ${UNSURE}`);
  };
}
const age = (path: string) => { try { return statSync(path).mtimeMs; } catch { return 0; } };
const closed = () => new Refusal('dashboard_closed', 'Zephorget isn’t open, so there is no browser to use. The user needs to open it with “npx zephorget” and keep the page open.');

/** Zephorget was reached and then went away. */
const cutOff = () => new Refusal('dashboard_closed', `Zephorget was closed in the middle of that. ${UNSURE}`);

/** With an agent of its own, so a proxy set for this computer never sees it. */
function post({ port, secret }: Door, path: string, input: unknown, signal?: AbortSignal): Promise<{ status: number; data: Record<string, unknown> }> {
  return new Promise((done, fail) => {
    let reached = false;
    const lost = () => fail(reached ? cutOff() : closed());
    const req = request({ host: '127.0.0.1', port, path, method: 'POST', signal, agent: new Agent(), headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' } }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (c: string) => { text += c; }).on('error', lost).on('end', () => {
        try { done({ status: res.statusCode!, data: JSON.parse(text) as Record<string, unknown> }); } catch { lost(); }
      });
    });
    req.on('socket', (socket) => socket.once('connect', () => { reached = true; })).on('error', lost).end(JSON.stringify(input));
  });
}
