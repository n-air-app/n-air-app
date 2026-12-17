import { mutation, StatefulService } from './core';

export interface SnackbarState {
  latest: {
    position: 'main' | 'niconico';
    message: string;
    action: {
      label: string;
    } | undefined;
    hideDelay: number;
  } | null;
}

const DEFAULT_HIDE_DELAY = 5000; // 5 seconds

export class SnackbarService extends StatefulService<SnackbarState> {
  static initialState: SnackbarState = {
    latest: null,
  };

  private actionCallback: (() => void) | undefined;

  show({
    position,
    message,
    action,
    hideDelay = DEFAULT_HIDE_DELAY,
  }: {
    position: 'main' | 'niconico';
    message: string;
    action?: { label: string; onClick: () => void };
    hideDelay?: number;
  }) {
    this.actionCallback = action?.onClick;
    this.setState({
      latest: {
        position,
        message,
        action: action ? { label: action.label } : undefined,
        hideDelay: hideDelay || DEFAULT_HIDE_DELAY,
      },
    });
  }

  runAction(): void {
    if (!this.state.latest?.action) return;

    const action = this.actionCallback;
    action?.();
    this.hide();
  }

  hide() {
    this.actionCallback = undefined;
    this.setState({ latest: null });
  }

  setState(state: SnackbarState) {
    this.SET_STATE(state);
  }

  @mutation()
  SET_STATE(nextState: SnackbarState): void {
    this.state = nextState;
  }
}
