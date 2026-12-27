/** Stands in for OpenAI's model endpoint on 127.0.0.1. Keeps what Codex sends (bodies only, never headers) and answers from a script. */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { zstdDecompressSync } from 'node:zlib';

export interface ToolSpec { type: string; name?: string; description?: string; tools?: ToolSpec[] }
export interface InputItem { type: string; role?: string; call_id?: string; output?: unknown; tools?: ToolSpec[]; content?: unknown }
export interface ModelRequest { model: string; input: InputItem[]; tools?: ToolSpec[] }
export type Reply = Record<string, unknown>[] | { status: number; body: unknown };

let next = 0;
const id = () => `fake_${++next}`;
export const say = (text: string) => ({ type: 'message', id: id(), role: 'assistant', content: [{ type: 'output_text', text }] });
/** The model calling a tool, whether or not it was offered one. */
export const call = (name: string, args: unknown = {}, namespace?: string) => ({ type: 'function_call', id: id(), call_id: id(), name, ...(namespace && { namespace }), arguments: JSON.stringify(args) });
export const freeform = (name: string, input: string) => ({ type: 'custom_tool_call', id: id(), call_id: id(), name, input });

/**
 * Every tool in one request. Newer models get theirs in an `additional_tools` input item and leave `tools` out,
 * so looking at `tools` alone finds nothing and proves nothing. Tools reached through `exec` are only named in its description.
 */
export function offered(request: ModelRequest): string[] {
  const names: string[] = [];
  const walk = (tool: ToolSpec, path: string) => {
    if (tool.tools) for (const t of tool.tools) walk(t, `${path}${tool.name}.`);
    else names.push(path + (tool.name ?? tool.type));
    for (const [, nested] of (tool.description ?? '').matchAll(/^### `([^`]+)`/gm)) names.push(`exec: ${nested}`);
  };
  for (const tool of [...request.tools ?? [], ...request.input.flatMap((i) => (i.type === 'additional_tools' ? i.tools ?? [] : []))]) walk(tool, '');
  return names.sort();
}

export async function fakeModel(script: (request: ModelRequest, turn: number) => Reply | Promise<Reply>) {
  const requests: ModelRequest[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    if (req.method !== 'POST' || !req.url?.endsWith('/responses')) { res.writeHead(404).end('{}'); return; }
    const raw = Buffer.concat(chunks);
    const request = JSON.parse((req.headers['content-encoding'] === 'zstd' ? zstdDecompressSync(raw) : raw).toString()) as ModelRequest;
    requests.push(request);
    const reply = await script(request, requests.length);
    if (!Array.isArray(reply)) { res.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body)); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const event = (e: { type: string } & Record<string, unknown>) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    const response = id();
    event({ type: 'response.created', response: { id: response } });
    reply.forEach((item, output_index) => event({ type: 'response.output_item.done', output_index, item }));
    event({ type: 'response.completed', response: { id: response, output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });
    res.end();
  });
  // Codex tries a websocket first. This answer sends it straight to plain HTTP.
  server.on('upgrade', (_, socket) => socket.end('HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    requests,
    close: () => { server.closeAllConnections(); server.close(); },
  };
}
