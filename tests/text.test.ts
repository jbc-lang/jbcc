// The jBC text rules that differ from JavaScript's defaults (src/jbc-text.ts),
// pinned at the edges where they reach the C or a diagnostic.
import { describe, expect, test } from 'bun:test';

import { trimSpace, trimSpaceStart } from '../src/jbc-text.ts';

// Every character str.isspace() accepts, as compiler.py trimmed lines.
const SPACES =
  '\t\n\x0b\x0c\r\x1c\x1d\x1e\x1f \x85\xa0       ' +
  '         　';

describe('jBC white space', () => {
  test('trims every Python white space character', () => {
    for (const space of SPACES) {
      expect(trimSpace(`${space}//${space}`)).toBe('//');
      expect(trimSpaceStart(`${space}#x${space}`)).toBe(`#x${space}`);
    }
  });

  test('keeps what String.prototype.trim would remove but Python does not', () => {
    expect(trimSpace('﻿//﻿')).toBe('﻿//﻿');
    expect(trimSpaceStart('﻿*')).toBe('﻿*');
  });

  test('trims what String.prototype.trim keeps', () => {
    expect(trimSpace('\x1c\x85//\x1f\x85')).toBe('//');
    expect('\x1c\x85//'.trim()).not.toBe('//');
  });

  test('leaves other characters, astral ones and lone surrogates alone', () => {
    expect(trimSpace('​ x ​')).toBe('​ x ​');
    expect(trimSpace(' \u{1f600}\u{1d7ce} ')).toBe('\u{1f600}\u{1d7ce}');
    expect(trimSpace('\ud800 \udc00')).toBe('\ud800 \udc00');
    expect(trimSpace(` \ud800`)).toBe('\ud800');
  });

  test('an all-space line trims to nothing', () => {
    expect(trimSpace(SPACES)).toBe('');
    expect(trimSpaceStart(SPACES)).toBe('');
  });
});
