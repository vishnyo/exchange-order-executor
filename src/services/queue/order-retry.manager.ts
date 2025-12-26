/**
 * Order Retry Manager
 * Handles retry logic for unfilled limit orders with price adjustments
 */

import type { PlaceOrderParams, OrderStatusResponse } from "../../core/types";
import { OrderSide, OrderType as OrderTypeEnum } from "../../core/types";
import { logWithContext } from "../../infrastructure/logger/logger";
import { LogLevel } from "../../infrastructure/logger/logger.types";
import type {
  IOrderOperations,
  IOrderStatusChecker,
  IWebSocketService,
} from "./queue.interfaces";
import type { QueuedRequest } from "./queue.types";

export interface RetryConfig {
  defaultRetryDelayMs: number;
  defaultPriceOffset: number;
  successCode: number;
}

/**
 * Manages retry logic for unfilled orders
 */
export class OrderRetryManager {
  private orderOperations?: IOrderOperations;
  private orderStatusChecker?: IOrderStatusChecker;
  private wsService?: IWebSocketService;
  private readonly config: RetryConfig;
  private readonly lastRetryTime: Map<string, number> = new Map();
  private readonly retryInProgress: Set<string> = new Set();

  constructor(config: RetryConfig) {
    this.config = config;
  }

  /**
   * Set order operations dependency
   */
  setOrderOperations(operations?: IOrderOperations): void {
    this.orderOperations = operations;
  }

  /**
   * Set order status checker dependency
   */
  setOrderStatusChecker(checker?: IOrderStatusChecker): void {
    this.orderStatusChecker = checker;
  }

  /**
   * Set WebSocket service dependency
   */
  setWebSocketService(service?: IWebSocketService): void {
    this.wsService = service;
  }

  /**
   * Check if an order can be retried
   */
  canRetryOrder(request: QueuedRequest): boolean {
    if (!request.orderId || !request.orderParams) {
      return false;
    }

    // Only retry limit orders with a price
    if (
      request.orderParams.orderType !== OrderTypeEnum.Limit ||
      !request.orderParams.price
    ) {
      return false;
    }

    const retryConfig = request.orderParams.limitOrderRetry || {
      enabled: true,
      priceOffset: this.config.defaultPriceOffset,
    };

    return retryConfig.enabled === true;
  }

  /**
   * Check if enough time has passed since last retry
   */
  canRetryNow(orderId: string, checkDelayMs?: number): boolean {
    const delay = checkDelayMs || this.config.defaultRetryDelayMs;
    const lastRetry = this.lastRetryTime.get(orderId) || 0;
    const timeSinceLastRetry = Date.now() - lastRetry;
    return timeSinceLastRetry >= delay;
  }

  /**
   * Retry an unfilled order with price adjustment
   */
  async retryOrder(
    symbol: string,
    orderId: string,
    orderParams: PlaceOrderParams,
    updateRequestCallback: (newOrderId: string) => void,
    markFilledCallback: (symbol: string, orderId: string) => void,
    markCanceledCallback: (symbol: string, orderId: string) => void
  ): Promise<boolean> {
    const retryKey = `${symbol}:${orderId}`;

    // Prevent duplicate retries
    if (this.retryInProgress.has(retryKey)) {
      logWithContext(LogLevel.Debug, "Retry already in progress for order", {
        symbol,
        orderId,
      });
      return false;
    }

    if (!this.orderOperations || !this.orderStatusChecker) {
      return false;
    }

    // Only retry limit orders
    if (orderParams.orderType !== OrderTypeEnum.Limit || !orderParams.price) {
      return false;
    }

    const retryConfig = orderParams.limitOrderRetry || {
      enabled: true,
      priceOffset: this.config.defaultPriceOffset,
    };

    if (!retryConfig.enabled) {
      return false;
    }

    this.retryInProgress.add(retryKey);

    try {
      // Check if order is already filled
      const orderStatus = await this.orderStatusChecker.checkOrderStatus(
        orderId,
        symbol
      );
      if (orderStatus.filled) {
        markFilledCallback(symbol, orderId);
        return true;
      }

      // Cancel the original order
      const cancelResult = await this.orderOperations.cancelOrder(
        orderId,
        symbol
      );
      if (!cancelResult.success) {
        logWithContext(LogLevel.Warn, "Failed to cancel order for retry", {
          orderId,
          symbol,
          error: cancelResult.error,
        });
      }

      // Get current market price
      const currentPrice = await this.orderOperations.getCurrentPrice(symbol);
      if (!currentPrice) {
        logWithContext(
          LogLevel.Error,
          "Failed to get current market price for retry",
          {
            orderId,
            symbol,
          }
        );
        return false;
      }

      // Get instrument info for tick size
      const instrumentInfo =
        await this.orderOperations.getInstrumentInfo(symbol);

      // Calculate new price with offset
      const priceOffset =
        retryConfig.priceOffset || this.config.defaultPriceOffset;
      const newPrice = this.calculatePriceWithOffset(
        currentPrice,
        priceOffset,
        orderParams.side,
        instrumentInfo?.tickSize
      );

      logWithContext(
        LogLevel.Info,
        "Retrying pending order with adjusted price",
        {
          symbol,
          originalOrderId: orderId,
          side: orderParams.side,
          quantity: orderParams.quantity,
          originalPrice: orderParams.price,
          newPrice: newPrice.toFixed(2),
          currentPrice,
          offsetPercent: (priceOffset * 100).toFixed(4),
        }
      );

      // Place new order with adjusted price
      const retryParams: PlaceOrderParams = {
        ...orderParams,
        price: newPrice,
        limitOrderRetry: { enabled: false }, // Disable retry for retry orders
      };

      const retryResult = await this.orderOperations.placeOrder(retryParams);

      if (retryResult.success && retryResult.orderId) {
        const oldOrderId = orderId;
        const newOrderId = retryResult.orderId;

        // Clean up old order tracking
        this.lastRetryTime.delete(oldOrderId);
        this.retryInProgress.delete(retryKey);

        // Update the request with new order ID
        updateRequestCallback(newOrderId);
        this.lastRetryTime.set(newOrderId, Date.now());

        // Subscribe to WebSocket updates for new order
        if (this.wsService) {
          this.wsService.subscribeToOrder(newOrderId, (event) => {
            if (event.filled) {
              logWithContext(
                LogLevel.Info,
                "Retried order filled via WebSocket",
                {
                  symbol,
                  orderId: newOrderId,
                  status: event.status,
                  filledQty: event.filledQty,
                  avgPrice: event.avgPrice,
                }
              );
              markFilledCallback(symbol, newOrderId);
            } else if (
              event.status === "Cancelled" ||
              event.status === "Rejected" ||
              event.status === "Canceled"
            ) {
              markCanceledCallback(symbol, newOrderId);
              logWithContext(
                LogLevel.Info,
                "Retried order canceled/rejected via WebSocket",
                {
                  symbol,
                  orderId: newOrderId,
                  status: event.status,
                }
              );
            }
          });
        }

        logWithContext(LogLevel.Info, "Order retried successfully", {
          symbol,
          originalOrderId: oldOrderId,
          newOrderId: newOrderId,
        });
        return false; // Not filled yet, but retry was successful
      } else {
        logWithContext(LogLevel.Error, "Failed to retry order", {
          symbol,
          originalOrderId: orderId,
          error: retryResult.error,
        });
        return false;
      }
    } finally {
      this.retryInProgress.delete(retryKey);
    }
  }

  /**
   * Calculate price with offset for retry
   */
  private calculatePriceWithOffset(
    currentPrice: number,
    priceOffset: number,
    side: OrderSide,
    tickSize?: string
  ): number {
    // For Buy orders, increase price (more aggressive)
    // For Sell orders, decrease price (more aggressive)
    const offsetAmount = currentPrice * priceOffset;
    let newPrice: number;
    if (side === OrderSide.Buy) {
      newPrice = currentPrice + offsetAmount;
    } else {
      newPrice = currentPrice - offsetAmount;
    }

    // Round to valid tick size if available
    if (tickSize) {
      const tick = parseFloat(tickSize);
      if (tick > 0) {
        newPrice = Math.round(newPrice / tick) * tick;
        const decimals = tickSize.includes(".")
          ? tickSize.split(".")[1].length
          : 0;
        newPrice = parseFloat(newPrice.toFixed(decimals));
      }
    }

    return newPrice;
  }

  /**
   * Clear retry tracking for an order
   */
  clearRetryTracking(orderId: string): void {
    this.lastRetryTime.delete(orderId);
    // Note: retryInProgress is cleared in the finally block of retryOrder
  }
}
