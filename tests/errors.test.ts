// The text of the errors jbcc prints outside its diagnostics (src/errors.ts).
import { setDefaultTimeout, expect, test } from 'bun:test';

import { OSError, quoteText } from '../src/errors.ts';

// Clang compiles take longer than Bun's 5 s default when every core is busy.
setDefaultTimeout(60_000);

test('an OSError names its file as jbcc always printed it', () => {
  expect(new OSError(2, 'No such file or directory', 'x').message).toBe("[Errno 2] No such file or directory: 'x'");
  expect(new OSError(13, 'Permission denied').message).toBe('[Errno 13] Permission denied');
  expect(new OSError(2, 'No such file or directory', 'x').name).toBe('OSError');
});

test('quotes switch to double quotes only for a single quote alone', () => {
  expect(quoteText("it's")).toBe('"it\'s"');
  expect(quoteText('say "hi"')).toBe('\'say "hi"\'');
  expect(quoteText(`'"`)).toBe("'\\'\"'");
  expect(quoteText('a\\b')).toBe("'a\\\\b'");
});

test('escapes control, unprintable and separator characters', () => {
  expect(quoteText('\t\n\r\x00\x1f\x7f')).toBe("'\\t\\n\\r\\x00\\x1f\\x7f'");
  expect(quoteText('\x85\xa0\xad')).toBe("'\\x85\\xa0\\xad'");
  expect(quoteText('\u2028\u3000\ufeff')).toBe("'\\u2028\\u3000\\ufeff'");
  expect(quoteText('\udc80')).toBe("'\\udc80'");
  expect(quoteText('\u{e0001}')).toBe("'\\U000e0001'");
});

test('keeps printable characters, astral ones too', () => {
  expect(quoteText('caf\xe9 \u0436 \u{1f600} \u{1d400}')).toBe("'caf\xe9 \u0436 \u{1f600} \u{1d400}'");
});
