#!/usr/bin/env node
// The jbcc command: compiler.py's `if __name__ == '__main__': sys.exit(main())`.

import { setHost } from '../src/core.ts';
import { nodeHost } from '../src/node-host.ts';
import { CliExit, main } from '../src/cli.ts';

setHost(nodeHost);
let status: number;
try {
  status = main(process.argv.slice(2));
} catch (error) {
  if (!(error instanceof CliExit)) throw error;
  status = error.exitCode;
}
process.exit(status);
