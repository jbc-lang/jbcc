// The parts of the C runtime a unit uses. A program enables a part when
// any of its units uses it (runtimeFeatures in linker.ts), and the unit's
// own C starts some of them (renderUnit).

export class RuntimeFeatures {
  utf = false;
  callonexit = false;
  subroutineExists = false;
  session = false;
  userstats = false;
  startupClock = false;
  math = false;
  terminal = false;
  sequential = false;
  savedLists = false;
  hashedFiles = false;
  report = false;
  hush = false;
  sleep = false;
  timestamp = false;
  execute = false;
  putenv = false;
  regexp = false;
  xml = false;
  hostInfo = false;
  cache = false;
  chdir = false;
}

/** The features a program enables with a #define, in the order the
 * program's C defines them. */
export const FEATURE_MACROS: readonly (readonly [keyof RuntimeFeatures, string])[] = [
  ['callonexit', 'JBC_CALLONEXIT'],
  ['math', 'JBC_MATH'],
  ['execute', 'JBC_EXECUTE'],
  ['putenv', 'JBC_PUTENV'],
  ['regexp', 'JBC_REGEXP'],
  ['xml', 'JBC_XML'],
  ['cache', 'JBC_CACHE'],
  ['hostInfo', 'JBC_HOST_INFO'],
  ['chdir', 'JBC_CHDIR'],
  ['hush', 'JBC_HUSH'],
  ['timestamp', 'JBC_TIMESTAMP'],
  ['sleep', 'JBC_SLEEP'],
  ['sequential', 'JBC_SEQUENTIAL'],
  ['savedLists', 'JBC_SAVED_LISTS'],
  ['hashedFiles', 'JBC_HASHED_FILES'],
  ['report', 'JBC_REPORT'],
  ['terminal', 'JBC_TERMINAL'],
  ['session', 'JBC_SESSION'],
  ['userstats', 'JBC_USERSTATS'],
  ['utf', 'JBC_UTF'],
];
