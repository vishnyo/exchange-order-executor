import { LogLevel, PlaceOrderParams } from "../../types";
import { logWithContext } from "../logger/logger";

type RequestQueueItem = {
  request: PlaceOrderParams;
  status: RequestQueueStatus;
};

const requestsQueue = new Map<string, RequestQueueItem[]>();

export enum RequestQueueStatus {
  Processing = "processing",
  Retrying = "retrying",
  Completed = "completed",
  Failed = "failed",
}

/**
 [requestId] -> [RequestQueueItem, RequestQueueItem, ...]
 [requestId] -> [RequestQueueItem, RequestQueueItem, ...]
 [requestId] -> [RequestQueueItem, RequestQueueItem, ...]
 */

export function addRequestToQueue(queueId: string, request: PlaceOrderParams) {
  if (requestsQueue.has(queueId)) {
    const currentQueue = requestsQueue.get(queueId);
    if (currentQueue) {
      currentQueue.push({ request, status: RequestQueueStatus.Processing });
    }
  } else {
    requestsQueue.set(queueId, [
      { request, status: RequestQueueStatus.Processing },
    ]);
  }
}

export function updateQueueItemStatus(
  queueId: string,
  {
    requestId,
    status,
  }: {
    requestId: string;
    status: RequestQueueStatus;
  }
) {
  const queue = requestsQueue.get(queueId);
  if (!queue) {
    logWithContext(
      LogLevel.Error,
      `Updating queue item status with queue id ${queueId} not found`
    );
    return;
  }
  const request = queue.find((item) => item.request.requestId === requestId);
  if (!request) {
    logWithContext(
      LogLevel.Error,
      `Updating queue item status with request id ${requestId} not found`
    );
    return;
  }
  request.status = status;
}

export function getQueueByQueueId(queueId: string) {
  if (!requestsQueue.has(queueId)) {
    logWithContext(
      LogLevel.Error,
      `Getting queue with id ${queueId} not found`
    );
    return;
  }

  return requestsQueue.get(queueId);
}

export function removeQueueByQueueId(queueId: string) {
  if (!requestsQueue.has(queueId)) {
    logWithContext(
      LogLevel.Error,
      `Removing queue with id ${queueId} not found`
    );
    return;
  }
  requestsQueue.delete(queueId);
}
