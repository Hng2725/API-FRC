import { ApiError } from '@frc/common';
import type { OrderRecord } from '../../contracts.js';
import type { OrderQueriesRepository } from './repository.js';

export class OrderQueriesService {
  constructor(private readonly repository: OrderQueriesRepository) {}

  async listOwnOrders(buyerId: string, page: number, pageSize: number): Promise<{ items: OrderRecord[]; total: number }> {
    return this.repository.listByBuyer(buyerId.toLowerCase(), page, pageSize);
  }

  async getOwnOrder(orderId: string, buyerId: string): Promise<OrderRecord> {
    const order = await this.repository.findByIdForBuyer(orderId.toLowerCase(), buyerId.toLowerCase());
    if (!order) {
      throw new ApiError(404, 'ORDER_NOT_FOUND', 'Order not found.');
    }
    return order;
  }
}
