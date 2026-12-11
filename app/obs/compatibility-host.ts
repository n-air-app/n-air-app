import { BridgeError, BridgeSession } from './bridge-session';
import { createCompatibilityFacade } from './compatibility-facade';

export enum EIPCError {
  STILL_RUNNING = 259,
  VERSION_MISMATCH = 252,
  OTHER_ERROR = 253,
  MISSING_DEPENDENCY = 254,
  NORMAL_EXIT = 0,
}

type CompatibilityFacade = ReturnType<typeof createCompatibilityFacade>;

/** Owns one backend; renderer service RPC must route child-window operations to this owner. */
export class CompatibilityHost {
  private current?: { uri: string; facade: CompatibilityFacade; session: BridgeSession };

  constructor(
    private readonly createSession: () => BridgeSession,
    private readonly runtimeDirectory: string,
  ) {}

  readonly IPC = {
    host: (uri: string): EIPCError => {
      this.validateUri(uri);
      this.detachClosedSession();
      if (this.current) return EIPCError.STILL_RUNNING;
      const session = this.createSession();
      try {
        const facade = createCompatibilityFacade(session, this.runtimeDirectory);
        if (session.isClosed) throw new BridgeError('session_closed', 'Backend exited during startup');
        this.current = { uri, facade, session };
      } catch (error) {
        session.close();
        throw error;
      }
      return EIPCError.NORMAL_EXIT;
    },
    connect: (uri: string): EIPCError => {
      this.validateUri(uri);
      this.detachClosedSession();
      if (!this.current || this.current.uri !== uri) {
        throw new BridgeError('connection_unavailable', 'No backend owner is available for this endpoint');
      }
      return EIPCError.NORMAL_EXIT;
    },
    disconnect: (): void => {
      this.detachClosedSession();
      const current = this.current;
      if (!current) return;
      this.current = undefined;
      current.facade.NodeObs.OBS_API_destroyOBS_API();
    },
  };

  get facade(): CompatibilityFacade {
    this.detachClosedSession();
    if (!this.current) throw new BridgeError('session_closed', 'Backend owner is not connected');
    return this.current.facade;
  }

  private detachClosedSession(): void {
    if (this.current?.session.isClosed) this.current = undefined;
  }

  private validateUri(uri: string): void {
    if (typeof uri !== 'string' || !uri || uri.includes('\0')) {
      throw new BridgeError('invalid_argument', 'IPC endpoint must be a nonempty string without NUL');
    }
  }
}
