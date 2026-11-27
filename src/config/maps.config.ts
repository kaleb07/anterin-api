import { registerAs } from '@nestjs/config';
import { validateEnv } from './env.schema';

export const mapsConfig = registerAs('maps', () => {
  const env = validateEnv(process.env);
  return {
    /** Server key: dibatasi IP + Routes/Geocoding API. Kosong = fitur peta di-mock/nonaktif (dev). */
    serverKey: env.GOOGLE_MAPS_SERVER_KEY,
  };
});

export type MapsConfig = ReturnType<typeof mapsConfig>;
