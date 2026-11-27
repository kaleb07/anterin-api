import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** File berisi URL container hasil globalSetup, dibaca tiap worker Jest. */
export const CONTAINERS_FILE = join(tmpdir(), 'anterin-api-e2e-containers.json');

export interface ContainersInfo {
  DATABASE_URL: string;
  REDIS_URL: string;
}
