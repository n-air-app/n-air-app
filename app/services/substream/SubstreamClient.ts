import { NodeObs } from '../../../obs-api';
import { SubstreamCommand } from '../../obs/substream-facade';

export class SubstreamClient {
  constructor(
    private readonly backend = process.env.NAIR_OBS_BACKEND,
    private readonly nativeCall = (command: SubstreamCommand, argument: Record<string, unknown>) => {
      if (!NodeObs.OBS_substream_call) throw new Error('Native substream API is unavailable');
      return NodeObs.OBS_substream_call(command, argument);
    },
  ) {
    if (backend && backend !== 'bridge') throw new Error('Only the official bridge substream is supported');
  }

  async call(command: SubstreamCommand, argument: Record<string, unknown> = {}): Promise<Record<string, any>> {
    return this.nativeCall(command, argument);
  }

  close(): void {
    // Native substream lifetime is owned by the bridge session.
  }
}
