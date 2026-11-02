import { NodeObs } from '../../../obs-api';
import { SubstreamCommand } from '../../obs/substream-facade';

import { NamedPipeClient } from './NamedPipeClient';

export class SubstreamClient {
  private legacy = new NamedPipeClient('\\\\.\\pipe\\NAirSubstream');

  constructor(
    private readonly backend = process.env.NAIR_OBS_BACKEND,
    private readonly nativeCall = (command: SubstreamCommand, argument: Record<string, unknown>) => {
      if (!NodeObs.OBS_substream_call) throw new Error('Native substream API is unavailable');
      return NodeObs.OBS_substream_call(command, argument);
    },
  ) {}

  async call(command: SubstreamCommand, argument: Record<string, unknown> = {}): Promise<Record<string, any>> {
    if (this.backend === 'bridge') return this.nativeCall(command, argument);
    return this.legacy.call(command, argument);
  }

  close(): void {
    this.legacy.close();
  }
}
