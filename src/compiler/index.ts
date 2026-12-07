// class Compiler with every method attached: compiler.ts declares the class
// and the parts add their methods by module augmentation. Import Compiler
// from here, never from ./compiler.ts directly.

import './compiler.ts';
import './part-c.ts';
import './part-d.ts';
import './part-e.ts';
import './part-f.ts';

export { Compiler } from './compiler.ts';
