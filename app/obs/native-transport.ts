import { BridgeError, BridgeRequest, BridgeTransport } from './bridge-session';

export interface NativeConnection {
  request(body: string, deadlineMs: number): string;
  close(): void;
}

export interface NativeTransportAddon {
  create(executable: string, args: string[], event: (body: string | null) => void): NativeConnection;
}

export class NativeBridgeTransport implements BridgeTransport {
  private connection?: NativeConnection;
  private closed = false;
  private started = false;
  private listener?: (event: unknown) => void;
  private disconnected?: () => void;

  constructor(
    private readonly addon: NativeTransportAddon,
    private readonly executable: string,
    private readonly args: string[],
    private readonly deadlineMs = 3000,
  ) {
    if (!executable || executable.includes('\0') || args.some(arg => typeof arg !== 'string' || arg.includes('\0'))
      || !Number.isInteger(deadlineMs) || deadlineMs < 1 || deadlineMs > 60000) {
      throw new BridgeError('invalid_transport_options', 'Executable and a deadline of 1–60000ms are required');
    }
  }

  subscribe(listener: (event: unknown) => void, disconnected: () => void): () => void {
    if (this.started || this.closed) throw new BridgeError('session_closed', 'Transport cannot be subscribed twice');
    this.started = true;
    this.listener = listener;
    this.disconnected = disconnected;
    try {
      this.connection = this.addon.create(this.executable, [...this.args], body => this.receive(body));
      if (this.closed) this.connection.close();
    } catch (error) {
      this.close();
      throw error;
    }
    return () => {
      this.listener = undefined;
      this.disconnected = undefined;
    };
  }

  request(request: BridgeRequest): unknown {
    if (this.closed || !this.connection) throw new BridgeError('session_closed', 'Transport is not connected');
    try {
      const drainsOutput = ['backend.destroy', 'substream.start', 'substream.stop'].includes(request.operation);
      const deadline = drainsOutput ? 60000 : this.deadlineMs;
      return JSON.parse(this.connection.request(JSON.stringify(request), deadline));
    } catch (error) {
      this.close();
      if (error instanceof SyntaxError) {
        throw new BridgeError('invalid_reply', 'Backend reply is not valid JSON');
      }
      throw error;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.listener = undefined;
    this.disconnected = undefined;
    this.connection?.close();
  }

  private receive(body: string | null): void {
    if (this.closed) return;
    if (body === null) {
      this.fail();
      return;
    }
    let event: unknown;
    try {
      event = JSON.parse(body);
    } catch {
      this.fail();
      return;
    }
    this.listener?.(event);
  }

  private fail(): void {
    const disconnected = this.disconnected;
    try {
      this.close();
    } finally {
      disconnected?.();
    }
  }
}
