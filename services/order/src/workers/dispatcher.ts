import { jsonLogger, type Logger } from '@frc/common';
import type { LifecycleDeps, ReconcileCancellations } from '../contracts.js';
import { MAX_RECONCILE_BATCH, reconcilePendingOrders, type PlacementReconcilerDeps } from '../modules/placement/reconciler.js';

export const DEFAULT_DISPATCHER_INTERVAL_MS = 5000;

export interface OrderDispatcherOptions {
  reconcilePlacement: (limit: number) => Promise<void>;
  reconcileCancellations?: (limit: number) => Promise<void>;
  intervalMs?: number;
  batchLimit?: number;
  logger?: Logger;
}

export class OrderDispatcher {
  private readonly intervalMs: number;
  private readonly batchLimit: number;
  private readonly logger: Logger;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private stopped = false;
  private inFlight: Promise<void> | null = null;

  constructor(private readonly options: OrderDispatcherOptions) {
    this.intervalMs = options.intervalMs ?? DEFAULT_DISPATCHER_INTERVAL_MS;
    if (!Number.isInteger(this.intervalMs) || this.intervalMs < 1) {
      throw new Error('Dispatcher intervalMs must be a positive integer.');
    }
    const requestedBatch = options.batchLimit ?? MAX_RECONCILE_BATCH;
    if (!Number.isInteger(requestedBatch) || requestedBatch < 1) {
      throw new Error('Dispatcher batchLimit must be a positive integer.');
    }
    this.batchLimit = Math.min(requestedBatch, MAX_RECONCILE_BATCH);
    this.logger = options.logger ?? jsonLogger;
  }

  start(startOptions: { runImmediately?: boolean } = {}): void {
    if (this.timer || this.stopped) return;
    this.timer = setInterval(() => {
      void this.runOnce();
    }, this.intervalMs);
    if (startOptions.runImmediately) {
      void this.runOnce();
    }
  }

  async runOnce(): Promise<boolean> {
    if (this.stopped || this.running) {
      return false;
    }

    this.running = true;
    const task = (async () => {
      try {
        await this.options.reconcilePlacement(this.batchLimit);
      } catch (error) {
        this.logger({
          service: 'order',
          event: 'dispatcher_branch_failed',
          branch: 'placement',
          errorType: error instanceof Error ? error.name : 'unknown',
        });
      }

      if (this.options.reconcileCancellations) {
        try {
          await this.options.reconcileCancellations(this.batchLimit);
        } catch (error) {
          this.logger({
            service: 'order',
            event: 'dispatcher_branch_failed',
            branch: 'cancellation',
            errorType: error instanceof Error ? error.name : 'unknown',
          });
        }
      }
    })();

    this.inFlight = task;
    try {
      await task;
    } finally {
      this.running = false;
      this.inFlight = null;
    }
    return true;
  }

  stopTimer(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async stop(): Promise<void> {
    this.stopTimer();
    if (this.inFlight) {
      await this.inFlight;
    }
  }
}

export interface CreateOrderDispatcherDeps {
  placement: PlacementReconcilerDeps;
  lifecycle?: {
    deps: LifecycleDeps;
    reconcileCancellations: ReconcileCancellations;
  };
  intervalMs?: number;
  batchLimit?: number;
  logger?: Logger;
}

export function createOrderDispatcher(deps: CreateOrderDispatcherDeps): OrderDispatcher {
  const logger = deps.logger ?? deps.placement.logger ?? jsonLogger;
  return new OrderDispatcher({
    reconcilePlacement: limit => reconcilePendingOrders({ ...deps.placement, logger }, limit),
    ...(deps.lifecycle
      ? {
          reconcileCancellations: limit => deps.lifecycle!.reconcileCancellations(deps.lifecycle!.deps, limit),
        }
      : {}),
    ...(deps.intervalMs !== undefined ? { intervalMs: deps.intervalMs } : {}),
    ...(deps.batchLimit !== undefined ? { batchLimit: deps.batchLimit } : {}),
    logger,
  });
}
