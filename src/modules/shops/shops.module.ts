import { Module } from '@nestjs/common';
import { PromoRulesModule } from '@/modules/promos/promo-rules.module';
import { UploadsModule } from '@/modules/uploads/uploads.module';
import { CatalogController, FavoritesController } from './controllers/catalog.controller';
import { MerchantShopController } from './controllers/merchant-shop.controller';
import { BestSellersService } from './best-sellers.service';
import { FavoritesService } from './favorites.service';
import { MenusService } from './menus.service';
import { ShopsRepository } from './shops.repository';
import { ShopsService } from './shops.service';

/** Bounded context katalog: warung, menu, favorit. */
@Module({
  imports: [UploadsModule, PromoRulesModule],
  controllers: [CatalogController, FavoritesController, MerchantShopController],
  providers: [ShopsRepository, ShopsService, MenusService, FavoritesService, BestSellersService],
  exports: [ShopsService],
})
export class ShopsModule {}
