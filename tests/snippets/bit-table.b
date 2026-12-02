* Guide BITCHANGE example: bit 100 starts at zero. Each call is a statement
* of its own: TAFC PB201214 evaluates the operands of ":" from right to
* left, so two calls in one expression run in the other order there.
OLD.VAL = BITCHANGE(100)
CRT OLD.VAL
CRT BITCHECK(100)
CRT BITCHANGE(100)
CRT BITCHECK(100)
* Guide BITSET and BITRESET examples with bit 112.
CRT BITSET(112)
CRT BITSET(112)
CRT BITRESET(112)
CRT BITRESET(112)
* Guide BITLOAD example: bits beyond the 64th are reset. BITLOAD of a
* value gives 0, not the table it replaces.
X = BITSET(128)
CRT BITLOAD()
VALUE.NEW = "0123456789ABCDEF"
VALUE.OLD = BITLOAD(VALUE.NEW)
CRT VALUE.OLD
CRT BITLOAD()
CRT BITCHECK(8)
CRT BITCHECK(7)
CRT BITCHECK(128)
* Loading stops at a non-hexadecimal character.
X = BITLOAD("8z1")
CRT BITLOAD()
CRT BITCHECK(1)
* Bit 0 sets or resets the whole table, and gives 0.
CRT BITSET(0)
CRT BITLOAD()
CRT BITRESET(0)
CRT '[':BITLOAD():']'
* Codes -1 to -3 are kept as switches outside the table.
CRT BITSET(-1)
CRT BITCHECK(-1)
CRT BITCHANGE(-1)
CRT BITCHECK(-1)
CRT '[':BITLOAD():']'
