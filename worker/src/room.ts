import { DurableObject } from 'cloudflare:workers';

import type { Env } from './env';

const RING_LIMIT = 512 * 1024;

/**
 * One instance per run. Purely a realtime pipe: the ring buffer only serves the replay a new
 * subscriber needs, R2 keeps the archive. `acceptWebSocket` lets the object hibernate while a
 * viewer is connected, so an idle viewer costs nothing between chunks.
 */
export class LogRoom extends DurableObject<Env> {
  private ring: string[] = [];
  private bytes = 0;
  private subscribers = new Set<WebSocket>();

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get('upgrade') === 'websocket') return this.upgrade();

    const chunk = await request.text();
    if (!chunk) return new Response('empty', { status: 400 });

    this.ring.push(chunk);
    this.bytes += chunk.length;
    while (this.bytes > RING_LIMIT && this.ring.length > 1) this.bytes -= this.ring.shift()!.length;

    for (const socket of this.subscribers) {
      try {
        socket.send(chunk);
      } catch {
        this.subscribers.delete(socket);
      }
    }
    return new Response('ok');
  }

  private upgrade(): Response {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server);
    this.subscribers.add(server);
    if (this.ring.length > 0) server.send(this.ring.join(''));

    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketClose(socket: WebSocket) {
    this.subscribers.delete(socket);
  }

  override async webSocketError(socket: WebSocket) {
    this.subscribers.delete(socket);
  }
}
