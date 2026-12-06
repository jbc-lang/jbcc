// class Compiler with every method attached: core.ts declares the class
// and the parts add their methods by module augmentation. Import Compiler
// from here, never from ./core.ts directly.

import './core.ts';
import './part-c.ts';
import './part-d.ts';
import './part-e.ts';
import './part-f.ts';

export { Compiler } from './core.ts';
