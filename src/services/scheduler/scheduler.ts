import { logWithContext } from "src/services/logger/logger";
import { LogLevel } from "src/services/logger/logger.types";

export interface ScheduledTask {
  id: string;
  name: string;
  task: () => Promise<void> | void;
  intervalMs: number;
  runImmediately?: boolean;
  enabled?: boolean;
}

export class Scheduler {
  private tasks: Map<string, NodeJS.Timeout> = new Map();
  private taskConfigs: Map<string, ScheduledTask> = new Map();
  private isRunning: boolean = false;

  /**
   * Register a task to run periodically
   * @param task Task configuration
   */
  registerTask(task: ScheduledTask): void {
    if (this.taskConfigs.has(task.id)) {
      logWithContext(LogLevel.Warn, "Task already registered, replacing", {
        taskId: task.id,
        taskName: task.name,
      });
      this.unregisterTask(task.id);
    }

    this.taskConfigs.set(task.id, {
      ...task,
      enabled: task.enabled !== false, // Default to enabled
    });

    logWithContext(LogLevel.Info, "Task registered", {
      taskId: task.id,
      taskName: task.name,
      intervalMs: task.intervalMs,
      runImmediately: task.runImmediately,
    });

    // If scheduler is already running, start this task immediately
    if (this.isRunning && this.taskConfigs.get(task.id)?.enabled) {
      this.startTask(task.id);
    }
  }

  /**
   * Unregister a task
   * @param taskId Task ID to unregister
   */
  unregisterTask(taskId: string): void {
    this.stopTask(taskId);
    this.taskConfigs.delete(taskId);
    logWithContext(LogLevel.Info, "Task unregistered", {
      taskId,
    });
  }

  /**
   * Start a specific task
   * @param taskId Task ID to start
   */
  private startTask(taskId: string): void {
    const taskConfig = this.taskConfigs.get(taskId);
    if (!taskConfig || !taskConfig.enabled) {
      return;
    }

    // Stop existing task if running
    this.stopTask(taskId);

    const runTask = async () => {
      try {
        logWithContext(LogLevel.Info, "Running scheduled task", {
          taskId,
          taskName: taskConfig.name,
        });
        await taskConfig.task();
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : String(error);
        logWithContext(LogLevel.Error, "Error in scheduled task", {
          taskId,
          taskName: taskConfig.name,
          error: errorMessage,
        });
      }
    };

    // Run immediately if requested
    if (taskConfig.runImmediately) {
      runTask();
    }

    // Schedule periodic execution
    const interval = setInterval(runTask, taskConfig.intervalMs);
    this.tasks.set(taskId, interval);

    logWithContext(LogLevel.Info, "Task started", {
      taskId,
      taskName: taskConfig.name,
      intervalMs: taskConfig.intervalMs,
    });
  }

  /**
   * Stop a specific task
   * @param taskId Task ID to stop
   */
  private stopTask(taskId: string): void {
    const interval = this.tasks.get(taskId);
    if (interval) {
      clearInterval(interval);
      this.tasks.delete(taskId);
      const taskConfig = this.taskConfigs.get(taskId);
      logWithContext(LogLevel.Info, "Task stopped", {
        taskId,
        taskName: taskConfig?.name,
      });
    }
  }

  /**
   * Enable a task (if it's registered and scheduler is running)
   * @param taskId Task ID to enable
   */
  enableTask(taskId: string): void {
    const taskConfig = this.taskConfigs.get(taskId);
    if (!taskConfig) {
      logWithContext(LogLevel.Warn, "Cannot enable task: not found", {
        taskId,
      });
      return;
    }

    taskConfig.enabled = true;
    if (this.isRunning) {
      this.startTask(taskId);
    }
    logWithContext(LogLevel.Info, "Task enabled", {
      taskId,
      taskName: taskConfig.name,
    });
  }

  /**
   * Disable a task (stops it but keeps it registered)
   * @param taskId Task ID to disable
   */
  disableTask(taskId: string): void {
    const taskConfig = this.taskConfigs.get(taskId);
    if (!taskConfig) {
      logWithContext(LogLevel.Warn, "Cannot disable task: not found", {
        taskId,
      });
      return;
    }

    taskConfig.enabled = false;
    this.stopTask(taskId);
    logWithContext(LogLevel.Info, "Task disabled", {
      taskId,
      taskName: taskConfig.name,
    });
  }

  /**
   * Start the scheduler (starts all enabled tasks)
   */
  start(): void {
    if (this.isRunning) {
      logWithContext(LogLevel.Warn, "Scheduler is already running");
      return;
    }

    this.isRunning = true;
    logWithContext(LogLevel.Info, "Starting scheduler", {
      taskCount: this.taskConfigs.size,
    });

    // Start all enabled tasks
    for (const taskId of this.taskConfigs.keys()) {
      const taskConfig = this.taskConfigs.get(taskId);
      if (taskConfig?.enabled) {
        this.startTask(taskId);
      }
    }

    logWithContext(LogLevel.Info, "Scheduler started", {
      activeTasks: this.tasks.size,
    });
  }

  /**
   * Stop the scheduler (stops all tasks)
   */
  stop(): void {
    if (!this.isRunning) {
      logWithContext(LogLevel.Warn, "Scheduler is not running");
      return;
    }

    this.isRunning = false;

    // Stop all tasks
    for (const taskId of this.tasks.keys()) {
      this.stopTask(taskId);
    }

    logWithContext(LogLevel.Info, "Scheduler stopped");
  }

  /**
   * Get status of the scheduler
   */
  getStatus(): {
    isRunning: boolean;
    taskCount: number;
    activeTasks: number;
    tasks: Array<{
      id: string;
      name: string;
      enabled: boolean;
      intervalMs: number;
      isRunning: boolean;
    }>;
  } {
    return {
      isRunning: this.isRunning,
      taskCount: this.taskConfigs.size,
      activeTasks: this.tasks.size,
      tasks: Array.from(this.taskConfigs.values()).map((task) => ({
        id: task.id,
        name: task.name,
        enabled: task.enabled ?? false,
        intervalMs: task.intervalMs,
        isRunning: this.tasks.has(task.id),
      })),
    };
  }

  /**
   * Clear all tasks and stop the scheduler
   */
  clear(): void {
    this.stop();
    this.taskConfigs.clear();
    this.tasks.clear();
    logWithContext(LogLevel.Info, "Scheduler cleared");
  }
}

// Export singleton instance
export const scheduler = new Scheduler();
