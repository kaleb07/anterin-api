import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';

@Injectable()
export class FavoritesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(userId: string): Promise<{ shopId: string; createdAt: Date }[]> {
    return this.prisma.favoriteShop.findMany({
      where: { userId, shop: { isActive: true } },
      select: { shopId: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** Idempoten. Hanya warung aktif yang bisa difavoritkan. */
  async add(userId: string, shopId: string): Promise<void> {
    const shop = await this.prisma.shop.findUnique({
      where: { id: shopId },
      select: { isActive: true },
    });
    if (!shop?.isActive) throw new NotFoundException();
    await this.prisma.favoriteShop.upsert({
      where: { userId_shopId: { userId, shopId } },
      create: { userId, shopId },
      update: {},
    });
  }

  async remove(userId: string, shopId: string): Promise<void> {
    await this.prisma.favoriteShop.deleteMany({ where: { userId, shopId } });
  }
}
