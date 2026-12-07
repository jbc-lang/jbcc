// The compiler of one jBC unit. A Compiler (compiler.ts) holds the unit's
// state, the token cursor and the helpers every construct shares; the
// constructs are functions that take the Compiler, by concern:
//
//   unit.ts            the unit's header, statements, final checks and C
//   statements.ts      statement sequences and the dispatch on a statement's first word
//   expressions.ts     operators, primaries, built-in functions, postfix selectors
//   assignment.ts      assignment targets, ++/--, CLEAR
//   control-flow.ts    IF, CASE, LOOP, FOR, jumps and labels, STOP
//   calls.ts           CALL, DEFFUN, component and UTF calls, DEFC
//   matrices.ts        DIM, COMMON and MAT statements
//   dynamic-arrays.ts  INS, DEL, REMOVE, FIND, LOCATE, CHANGE and the like
//   files.ts           OPEN, READ, WRITE, DELETE, locks, transactions, tapes
//   select-lists.ts    SELECT, READNEXT and saved lists
//   io.ts              PRINT, PRINTER, HEADING, EXECUTE, GET(ARG.)
//   features.ts        the parts of the C runtime a unit uses
//   sets.ts            set operations for the assignment facts

export { Compiler, type ApiCall, type CompilerOptions, type ComponentMember } from './compiler.ts';
export { FEATURE_MACROS, RuntimeFeatures } from './features.ts';
