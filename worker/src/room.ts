import { DurableObject } from 'cloudflare:workers';

import type { Env } from './env';

const RING_LIMIT = 512 * 1024;

type Chunk = { offset: number; text: string };

/**
 * One instance per run. Purely a realtime pipe: the ring only serves the gap between what a
 * viewer already has and what arrives next, R2 keeps the archive. `acceptWebSocket` lets the
 * object hibernate while a viewer is connected, so an idle viewer costs nothing between chunks.
 */
export class LogRoom extends DurableObject<Env> {
  private ring: Chunk[] = [];
  private bytes = 0;
  private total = 0;
  private subscribers = new Set<WebSocket>();

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.endsWith('/done')) {
      await this.finish();
      await this.ctx.storage.setAlarm(Date.now() + 86_400_000);
      return new Response('done');
    }
    if (request.headers.get('upgrade') === 'websocket') {
      return this.upgrade(Number(url.searchParams.get('from') ?? 0));
    }

    const chunk = await request.text();
    if (!chunk) return new Response('empty', { status: 400 });

    this.ring.push({ offset: this.total, text: chunk });
    this.total += chunk.length;
    this.bytes += chunk.length;
    while (this.bytes > RING_LIMIT && this.ring.length > 1) this.bytes -= this.ring.shift()!.text.length;

    for (const socket of this.subscribers) {
      try {
        socket.send(chunk);
      } catch {
        this.subscribers.delete(socket);
      }
    }
    return new Response('ok');
  }

  /** `from` is the byte length the page already holds, so the archive is not re-sent. */
  private upgrade(from: number): Response {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server);
    this.subscribers.add(server);

    for (const chunk of this.ring) {
      const end = chunk.offset + chunk.text.length;
      if (end <= from) continue;
      server.send(chunk.offset >= from ? chunk.text : chunk.text.slice(from - chunk.offset));
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketClose(socket: WebSocket) {
    this.subscribers.delete(socket);
  }

  override async webSocketError(socket: WebSocket) {
    this.subscribers.delete(socket);
  }

  /**
   * The run is over. Everything the pagers still need lives in R2, so the ring can go; the
   * alarm is only a backstop for a run that never calls this.
   */
  private async finish() {
    for (const socket of this.subscribers) {
      try {
        socket.close(1000, 'run finished');
      } catch {}
    }
    this.subscribers.clear();
    this.ring = [];
    this.bytes = 0;
    await this.ctx.storage.deleteAll();
  }

  override async alarm() {
    await this.finish();
  }
}
