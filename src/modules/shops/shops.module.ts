import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { PromoRulesModule } from '@/modules/promos/promo-rules.module';
import { UploadsModule } from '@/modules/uploads/uploads.module';
import {
  AdminMenuCategoriesController,
  AdminShopCategoriesController,
} from './controllers/admin-categories.controller';
import { CatalogController, FavoritesController } from './controllers/catalog.controller';
import { MerchantShopController } from './controllers/merchant-shop.controller';
import { BestSellersService } from './best-sellers.service';
import { CategoriesAdminService } from './categories-admin.service';
import { FavoritesService } from './favorites.service';
import { MenusService } from './menus.service';
import { ShopOperationsService } from './shop-operations.service';
import { ShopsProcessor } from './shops.processor';
import { ShopsRepository } from './shops.repository';
import { ShopsService } from './shops.service';

/** Bounded context katalog: warung, menu, favorit, kategori global (admin). */
@Module({
  imports: [BullModule.registerQueue({ name: QueueName.SHOPS }), UploadsModule, PromoRulesModule],
  controllers: [
    CatalogController,
    FavoritesController,
    MerchantShopController,
    AdminMenuCategoriesController,
    AdminShopCategoriesController,
  ],
  providers: [
    ShopsRepository,
    ShopsService,
    ShopOperationsService,
    ShopsProcessor,
    MenusService,
    FavoritesService,
    BestSellersService,
    CategoriesAdminService,
  ],
  exports: [ShopsService],
})
export class ShopsModule {}
