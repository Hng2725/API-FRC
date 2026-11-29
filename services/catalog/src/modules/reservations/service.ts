import { setTimeout as delay } from 'node:timers/promises';
import { ApiError, type Clock } from '@frc/common';
import { allocationFingerprint } from './dto.js';
import type { AllocationInput, AllocationSnapshot, ReleaseResult, ReservationRepository } from './types.js';

export class ReservationsService {
  constructor(
    private readonly reservations: ReservationRepository,
    private readonly clock: Clock,
    private readonly afterReserveDelayMs = 0,
  ) {
    if (!Number.isInteger(afterReserveDelayMs) || afterReserveDelayMs < 0) {
      throw new Error('FAULT_AFTER_RESERVE_DELAY_MS must be a non-negative integer.');
    }
  }

  async allocate(input: AllocationInput): Promise<AllocationSnapshot> {
    const outcome = await this.reservations.allocate(input, allocationFingerprint(input), this.clock.now());
    if (outcome.kind === 'rejected') {
      throw new ApiError(outcome.error.httpStatus, outcome.error.code, outcome.error.message);
    }
    // Fault hook runs strictly after DB commit and before HTTP response for both fresh allocations and replays.
    if (this.afterReserveDelayMs > 0) {
      await delay(this.afterReserveDelayMs);
    }
    return outcome.snapshot;
  }

  async release(orderId: string): Promise<ReleaseResult> {
    return this.reservations.release(orderId);
  }
}
