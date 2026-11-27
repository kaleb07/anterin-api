import { Module } from '@nestjs/common';
import { UploadsModule } from '@/modules/uploads/uploads.module';
import { CatalogController, FavoritesController } from './controllers/catalog.controller';
import { MerchantShopController } from './controllers/merchant-shop.controller';
import { FavoritesService } from './favorites.service';
import { MenusService } from './menus.service';
import { ShopsRepository } from './shops.repository';
import { ShopsService } from './shops.service';

/** Bounded context katalog: warung, menu, favorit. */
@Module({
  imports: [UploadsModule],
  controllers: [CatalogController, FavoritesController, MerchantShopController],
  providers: [ShopsRepository, ShopsService, MenusService, FavoritesService],
  exports: [ShopsService],
})
export class ShopsModule {}
