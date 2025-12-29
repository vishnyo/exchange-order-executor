/**
 * Application State Service
 *
 * Single Responsibility: Manage application enable/disable state
 * - Controls whether the system is active or inactive
 * - Provides state management for the entire application
 * - Can be used to pause/resume trading operations
 */

import { LogLevel } from "../logger/logger.types";
import { logWithContext } from "../logger/logger";

export enum AppState {
  Enabled = "enabled",
  Disabled = "disabled",
}

export type StateChangeCallback = (
  newState: AppState,
  oldState: AppState
) => void;

export class AppStateService {
  private currentState: AppState = AppState.Enabled;
  private stateChangeCallbacks: Set<StateChangeCallback> = new Set();

  /**
   * Get current application state
   */
  getState(): AppState {
    return this.currentState;
  }

  /**
   * Check if application is enabled
   */
  isEnabled(): boolean {
    return this.currentState === AppState.Enabled;
  }

  /**
   * Check if application is disabled
   */
  isDisabled(): boolean {
    return this.currentState === AppState.Disabled;
  }

  /**
   * Enable the application
   */
  enable(): void {
    if (this.currentState === AppState.Enabled) {
      logWithContext(LogLevel.Debug, "Application is already enabled", {});
      return;
    }

    const oldState = this.currentState;
    this.currentState = AppState.Enabled;

    logWithContext(LogLevel.Info, "Application enabled", {
      previousState: oldState,
      newState: this.currentState,
    });

    this.notifyStateChange(this.currentState, oldState);
  }

  /**
   * Disable the application
   */
  disable(): void {
    if (this.currentState === AppState.Disabled) {
      logWithContext(LogLevel.Debug, "Application is already disabled", {});
      return;
    }

    const oldState = this.currentState;
    this.currentState = AppState.Disabled;

    logWithContext(LogLevel.Info, "Application disabled", {
      previousState: oldState,
      newState: this.currentState,
    });

    this.notifyStateChange(this.currentState, oldState);
  }

  /**
   * Toggle application state
   */
  toggle(): AppState {
    if (this.currentState === AppState.Enabled) {
      this.disable();
    } else {
      this.enable();
    }
    return this.currentState;
  }

  /**
   * Subscribe to state changes
   * @param callback - Function to call when state changes
   * @returns Unsubscribe function
   */
  onStateChange(callback: StateChangeCallback): () => void {
    this.stateChangeCallbacks.add(callback);

    // Return unsubscribe function
    return () => {
      this.stateChangeCallbacks.delete(callback);
    };
  }

  /**
   * Notify all subscribers of state change
   */
  private notifyStateChange(newState: AppState, oldState: AppState): void {
    for (const callback of this.stateChangeCallbacks) {
      try {
        callback(newState, oldState);
      } catch (error) {
        logWithContext(LogLevel.Error, "Error in state change callback", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  /**
   * Get state as string for logging/display
   */
  getStateString(): string {
    return this.currentState;
  }
}

// Export singleton instance
export const appState = new AppStateService();
