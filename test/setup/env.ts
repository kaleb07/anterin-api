import { readFileSync } from 'node:fs';
import { CONTAINERS_FILE, type ContainersInfo } from './containers-file';
import { baseTestEnv } from './test-env';

const containers = JSON.parse(readFileSync(CONTAINERS_FILE, 'utf8')) as ContainersInfo;
Object.assign(process.env, baseTestEnv(), containers);
