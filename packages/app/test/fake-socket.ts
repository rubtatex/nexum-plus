import type { ServerMessage } from '@nexumplus/core/api-types';

/** Stands for the browser's WebSocket, driven by the test. */
export class FakeSocket extends EventTarget {
  static readonly instances: FakeSocket[] = [];
  static get last(): FakeSocket {
    return this.instances.at(-1)!;
  }

  readyState: number = WebSocket.CONNECTING;
  readonly sent: Record<string, unknown>[] = [];

  constructor() {
    super();
    FakeSocket.instances.push(this);
  }

  send(text: string): void {
    this.sent.push(JSON.parse(text) as Record<string, unknown>);
  }

  close(): void {
    this.readyState = WebSocket.CLOSING;
  }

  open(): void {
    this.readyState = WebSocket.OPEN;
    this.dispatchEvent(new Event('open'));
  }

  receive(message: ServerMessage): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
  }

  drop(code: number): void {
    this.readyState = WebSocket.CLOSED;
    this.dispatchEvent(Object.assign(new Event('close'), { code }));
  }
}
