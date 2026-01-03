/**
 * Example usage of the Scheduler service
 *
 * This file demonstrates how to use the scheduler to run periodic tasks.
 * You can import and use the scheduler in your application like this:
 */

import { scheduler } from "./scheduler";
import { logWithContext } from "src/services/logger/logger";
import { LogLevel } from "src/services/logger/logger.types";

// Example 1: Simple periodic task
async function exampleHealthCheck() {
  logWithContext(LogLevel.Info, "Running health check");
  // Your health check logic here
}

// Example 2: Task with async operations
async function exampleDataCleanup() {
  logWithContext(LogLevel.Info, "Running data cleanup");
  // Your cleanup logic here
}

// Example 3: Task that might throw errors
async function exampleSyncTask() {
  try {
    logWithContext(LogLevel.Info, "Syncing data");
    // Your sync logic here
  } catch (error) {
    // Errors are automatically caught and logged by the scheduler
    throw error;
  }
}

// Register tasks
scheduler.registerTask({
  id: "health-check",
  name: "Health Check",
  task: exampleHealthCheck,
  intervalMs: 60000, // Run every 60 seconds
  runImmediately: false, // Don't run on registration
  enabled: true,
});

scheduler.registerTask({
  id: "data-cleanup",
  name: "Data Cleanup",
  task: exampleDataCleanup,
  intervalMs: 3600000, // Run every hour
  runImmediately: true, // Run immediately when registered
  enabled: true,
});

scheduler.registerTask({
  id: "sync-task",
  name: "Sync Task",
  task: exampleSyncTask,
  intervalMs: 300000, // Run every 5 minutes
  runImmediately: false,
  enabled: false, // Disabled by default, can be enabled later
});

// Start the scheduler (starts all enabled tasks)
scheduler.start();

// Later, you can enable/disable tasks dynamically
// scheduler.enableTask("sync-task");
// scheduler.disableTask("health-check");

// Get scheduler status
const status = scheduler.getStatus();
console.log("Scheduler status:", status);

// Stop the scheduler when shutting down
// scheduler.stop();

// Clear all tasks
// scheduler.clear();
