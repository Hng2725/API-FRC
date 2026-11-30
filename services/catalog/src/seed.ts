import { readFile } from 'node:fs/promises';
import type { Pool } from 'pg';
import { isRecord, systemClock, type Clock } from '@frc/common';

const DEMO_OFFER_IDS = {
  merchantAPublished: 'aaaa1111-1111-4111-8111-111111111111',
  merchantBPublished: 'aaaa2222-2222-4222-8222-222222222222',
  merchantADraft: 'aaaa3333-3333-4333-8333-333333333333',
} as const;

interface DemoAccount {
  id: string;
  email: string;
  roles: string[];
}

function parseMerchantIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new Error('Invalid demo accounts fixture.');
  const merchants: string[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.email !== 'string' || !Array.isArray(item.roles)) {
      throw new Error('Invalid demo account entry.');
    }
    const entry = item as unknown as DemoAccount;
    if (entry.roles.includes('MERCHANT')) {
      merchants.push(entry.id);
    }
  }
  if (merchants.length < 2) {
    throw new Error('At least two demo merchant accounts are required in fixtures/demo-accounts.json.');
  }
  return merchants;
}

export async function seed(pool: Pool, clock: Clock = systemClock): Promise<void> {
  const raw = JSON.parse(await readFile(new URL('../../../fixtures/demo-accounts.json', import.meta.url), 'utf8')) as unknown;
  const [merchantA, merchantB] = parseMerchantIds(raw);
  const nowMs = clock.now().getTime();
  const hour = 60 * 60 * 1000;
  const iso = (offsetMs: number) => new Date(nowMs + offsetMs).toISOString();

  const offers = [
    {
      id: DEMO_OFFER_IDS.merchantAPublished,
      merchantId: merchantA,
      title: 'Cơm gà xối mỡ cứu hộ cuối ca',
      description: 'Suất ăn chuẩn bị trong ngày, đóng hộp giữ nhiệt.',
      originalPrice: 50000,
      price: 25000,
      totalQuantity: 10,
      saleStartAt: iso(-1 * hour),
      pickupStartAt: iso(2 * hour),
      pickupEndAt: iso(4 * hour),
      status: 'PUBLISHED',
    },
    {
      id: DEMO_OFFER_IDS.merchantBPublished,
      merchantId: merchantB,
      title: 'Combo bánh mì + sữa đậu nành',
      description: 'Phần bánh tươi cuối buổi chiều.',
      originalPrice: 40000,
      price: 20000,
      totalQuantity: 5,
      saleStartAt: iso(-0.5 * hour),
      pickupStartAt: iso(3 * hour),
      pickupEndAt: iso(5 * hour),
      status: 'PUBLISHED',
    },
    {
      id: DEMO_OFFER_IDS.merchantADraft,
      merchantId: merchantA,
      title: 'Bún thịt nướng (bản nháp demo)',
      description: 'Offer DRAFT để merchant A kiểm tra chỉnh sửa và publish.',
      originalPrice: 55000,
      price: 28000,
      totalQuantity: 8,
      saleStartAt: iso(1 * hour),
      pickupStartAt: iso(4 * hour),
      pickupEndAt: iso(6 * hour),
      status: 'DRAFT',
    },
  ];

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const offer of offers) {
      await client.query(
        `INSERT INTO offers (id, merchant_id, title, description, original_price, price, total_quantity, remaining_quantity, sale_start_at, pickup_start_at, pickup_end_at, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8, $9, $10, $11)
         ON CONFLICT (id) DO NOTHING`,
        [
          offer.id,
          offer.merchantId,
          offer.title,
          offer.description,
          offer.originalPrice,
          offer.price,
          offer.totalQuantity,
          offer.saleStartAt,
          offer.pickupStartAt,
          offer.pickupEndAt,
          offer.status,
        ],
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
