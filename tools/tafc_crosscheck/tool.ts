// How the TAFC tools end: runTool turns main's result into the exit
// status, and fail stops a tool with a message on stderr and status 1.

import { CommandLineExit } from '../../src/command-line.ts';

/** A tool stopping: the message for stderr, if any, and the status. */
export class ToolExit {
  constructor(
    readonly status: number,
    readonly message: string | null = null,
  ) {}
}

/** Stop the tool with message on stderr and status 1. */
export function fail(message: string): never {
  throw new ToolExit(1, message);
}

/** Run main and exit with its status: its number (0 when it returns
 * nothing), a ToolExit's or a CommandLineExit's. */
export async function runTool(main: () => unknown): Promise<never> {
  let status = 0;
  try {
    const result = await main();
    status = typeof result === 'number' ? result : 0;
  } catch (error) {
    if (error instanceof CommandLineExit) status = error.exitCode;
    else if (error instanceof ToolExit) {
      if (error.message !== null) process.stderr.write(`${error.message}\n`);
      status = error.status;
    } else throw error;
  }
  // Let stdout drain before exiting.
  await new Promise<void>((resolve) => process.stdout.write('', () => resolve()));
  process.exit(status);
}
