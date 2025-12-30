import { isProduction } from "src/utils/env";

/**
 * Sanitize response data for production
 * Removes sensitive/internal details in production, keeps them in development
 */
export function sanitizeResponse<T extends Record<string, unknown>>(
  data: T
): T {
  if (!isProduction()) {
    return data;
  }

  // Fields to remove in production responses
  const internalFields = [
    "webhookValidationError",
    "stack",
    "errorDetails",
    "internalError",
    "debug",
  ];

  const sanitized = { ...data };
  for (const field of internalFields) {
    delete sanitized[field];
  }

  return sanitized;
}

/**
 * Create error response object
 * Automatically hides error details in production
 */
export function createErrorResponse(error: unknown): {
  status: string;
  message: string;
} {
  const message = isProduction()
    ? "Internal server error"
    : error instanceof Error
      ? error.message || "Internal server error"
      : String(error) || "Internal server error";

  return sanitizeResponse({
    status: "error",
    message,
    ...(error instanceof Error && !isProduction()
      ? { error: error.message }
      : {}),
  });
}
