import { sql } from 'drizzle-orm';
import { products } from './db/schema';

/**
 * Produk yang perlu perhatian stok: total stok ≤ ambang ATAU ada ukuran yang stoknya ≤ ambang (ukuran habis
 * ikut terhitung walau total stok produk masih banyak). Dipakai kartu dashboard dan filter "stok menipis".
 */
export const anyLowStock = (lowStock: number) =>
	sql`(${products.stock} <= ${lowStock} OR EXISTS (SELECT 1 FROM product_sizes ps WHERE ps.product_id = ${products.id} AND ps.stock <= ${lowStock}))`;
