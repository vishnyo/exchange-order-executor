import { LogLevel, PlaceOrderParams } from "../../types";
import { logWithContext } from "../logger/logger";

type RequestQueueItem = {
  request: PlaceOrderParams;
  status: RequestQueueStatus;
};

const requestsQueue = new Map<string, RequestQueueItem>();

export enum RequestQueueStatus {
  Pending = "pending",
  PlacingOrder = "placing order",
  OrderPlaced = "order placed",
  OrderFilled = "order filled",
  Failed = "failed",
}

export function addRequestToQueue(id: string, request: PlaceOrderParams) {
  requestsQueue.set(id, { request, status: RequestQueueStatus.Pending });
}

export function updateRequestInQueue(id: string, status: RequestQueueStatus) {
  const request = requestsQueue.get(id);
  if (!request) {
    logWithContext(
      LogLevel.Error,
      `Failed to update request in queue: Request with id ${id} not found`
    );
    return;
  }

  requestsQueue.set(id, { ...request, status });
}

export function getRequestFromQueue(id: string) {
  return requestsQueue.get(id);
}

export function removeRequestFromQueue(id: string) {
  requestsQueue.delete(id);
}
