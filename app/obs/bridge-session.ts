export type BridgeValue = null | boolean | number | string | BridgeValue[] | { [key: string]: BridgeValue };

export interface BridgeRequest {
  version: 1;
  session: string;
  sequence: number;
  operation: string;
  args: BridgeValue[];
}

export interface BridgeTransport {
  request(request: BridgeRequest): unknown;
  subscribe(listener: (event: unknown) => void, disconnected: () => void): () => void;
  close(): void;
}

export interface BridgeHandle {
  readonly session: string;
  readonly kind: string;
  readonly id: string;
}

export class BridgeError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'BridgeError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValue(value: unknown, depth = 0): value is BridgeValue {
  if (depth > 64) return false;
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return Array.from(value).every(item => isValue(item, depth + 1));
  return isRecord(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
    && Object.values(value).every(item => isValue(item, depth + 1));
}

export class BridgeSession {
  private sequence = 0;
  private active = true;
  private callbacksStopped = false;
  private inRequest = false;
  private readonly handles = new WeakSet<BridgeHandle>();
  private readonly listeners = new Map<string, Set<(value: BridgeValue) => void>>();
  private readonly unsubscribe: () => void;

  constructor(
    readonly id: string,
    private readonly transport: BridgeTransport,
    private readonly callbackError: (error: unknown) => void,
  ) {
    if (!id) throw new BridgeError('invalid_session', 'Session identity is required');
    this.unsubscribe = transport.subscribe(event => this.receive(event), () => this.close());
    if (!this.active) this.unsubscribe();
  }

  get isClosed(): boolean {
    return !this.active;
  }

  request(operation: string, args: BridgeValue[] = []): BridgeValue {
    this.assertActive();
    if (this.inRequest) throw new BridgeError('reentrant_request', 'Cannot request during a synchronous request');
    if (!operation || !isValue(args)) throw new BridgeError('invalid_request', 'Invalid operation or arguments');
    const sequence = ++this.sequence;
    this.inRequest = true;
    let reply: unknown;
    try {
      reply = this.transport.request({ version: 1, session: this.id, sequence, operation, args });
    } catch (error) {
      this.close();
      throw error;
    } finally {
      this.inRequest = false;
    }
    this.assertActive();
    if (!isRecord(reply) || reply.version !== 1 || reply.session !== this.id || reply.sequence !== sequence) {
      return this.invalidReply();
    }
    if (reply.ok === true && isValue(reply.value)) return reply.value;
    if (reply.ok === false && isRecord(reply.error) && typeof reply.error.code === 'string'
      && typeof reply.error.message === 'string') {
      const error = new BridgeError(reply.error.code, reply.error.message);
      if (error.code === 'event_queue_overflow' || error.code === 'event_delivery_failed') this.close();
      throw error;
    }
    return this.invalidReply();
  }

  createHandle(kind: string, id: string): BridgeHandle {
    this.assertActive();
    if (!kind || !id) throw new BridgeError('invalid_handle', 'Handle kind and identity are required');
    const handle = Object.freeze({ session: this.id, kind, id });
    this.handles.add(handle);
    return handle;
  }

  resolveHandle(handle: BridgeHandle, kind: string): string {
    this.assertActive();
    if (!this.handles.has(handle) || handle.kind !== kind) {
      throw new BridgeError('invalid_handle', 'Foreign, released or incorrectly typed handle');
    }
    return handle.id;
  }

  hasHandle(handle: BridgeHandle): boolean {
    return this.active && this.handles.has(handle);
  }

  releaseHandle(handle: BridgeHandle): void {
    this.handles.delete(handle);
  }

  subscribe(event: string, listener: (value: BridgeValue) => void): () => void {
    this.assertActive();
    if (this.callbacksStopped) throw new BridgeError('callbacks_stopped', 'Backend callbacks have been stopped');
    const listeners = this.listeners.get(event) ?? new Set();
    const registered = (value: BridgeValue) => listener(value);
    listeners.add(registered);
    this.listeners.set(event, listeners);
    return () => {
      listeners.delete(registered);
      if (!listeners.size && this.listeners.get(event) === listeners) this.listeners.delete(event);
    };
  }

  stopCallbacks(): void {
    this.callbacksStopped = true;
    this.listeners.clear();
  }

  close(): void {
    if (!this.active) return;
    this.active = false;
    this.listeners.clear();
    try {
      this.unsubscribe?.();
    } finally {
      this.transport.close();
    }
  }

  private assertActive(): void {
    if (!this.active) throw new BridgeError('session_closed', 'Backend session is closed');
  }

  private invalidReply(): never {
    this.close();
    throw new BridgeError('invalid_reply', 'Backend returned an invalid or mismatched reply');
  }

  private receive(event: unknown): void {
    if (!this.active || !isRecord(event) || event.session !== this.id) return;
    if (event.version !== 1 || typeof event.event !== 'string' || !isValue(event.value)) {
      this.close();
      return;
    }
    if (this.callbacksStopped) return;
    const name = event.event;
    const value = event.value;
    const listeners = [...(this.listeners.get(name) ?? [])];
    // Deliver only after the synchronous reply, so callbacks can safely call getters.
    queueMicrotask(() => {
      for (const listener of listeners) {
        if (!this.active || !this.listeners.get(name)?.has(listener)) continue;
        try {
          listener(value);
        } catch (error) {
          try {
            this.callbackError(error);
          } catch {
            // An error reporter must not interrupt other OBS callbacks.
          }
        }
      }
    });
  }
}
