// Preloaded by bun test (bunfig.toml): removes the test processes'
// temporary directories after their last test.

import { afterAll } from 'bun:test';

import { removeTemporaries } from './support.ts';

afterAll(removeTemporaries);
