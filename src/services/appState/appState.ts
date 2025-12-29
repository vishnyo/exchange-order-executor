/**
 * Application State Service
 *
 * Single Responsibility: Manage application enable/disable state
 * - Controls whether the system is active or inactive
 * - Provides state management for the entire application
 * - Can be used to pause/resume trading operations
 */

import { LogLevel } from "src/services/logger/logger.types";
import { logWithContext } from "src/services/logger/logger";

export enum AppState {
  Enabled = "enabled",
  Disabled = "disabled",
}

export class AppStateService {
  private currentState: AppState = AppState.Enabled;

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

    this.currentState = AppState.Enabled;

    logWithContext(LogLevel.Info, "Application enabled", {
      newState: this.currentState,
    });
  }

  /**
   * Disable the application
   */
  disable(): void {
    if (this.currentState === AppState.Disabled) {
      logWithContext(LogLevel.Debug, "Application is already disabled", {});
      return;
    }

    this.currentState = AppState.Disabled;

    logWithContext(LogLevel.Info, "Application disabled", {
      newState: this.currentState,
    });
  }
}

// Export singleton instance
export const appState = new AppStateService();
