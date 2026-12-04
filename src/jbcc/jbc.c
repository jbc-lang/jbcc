/* jbcc runtime for straight-line programs. Values are immutable strings. */
#include "jbc.h"

/* Private names the generated code uses, exported with the jbc_ prefix
   that jbc.h declares them by; undefined at the end. */
#define numeric_error jbc_numeric_error
#define assign_value jbc_assign_value
#define file_result jbc_file_result
#define file_succeeded jbc_file_succeeded
#define change_substrings jbc_change_substrings
#define buffers jbc_buffers
#define select_lists jbc_select_lists
#define seq_depth jbc_seq_depth

struct jbc_buffer *buffers;
const char *jbc_command_line = "";
static int command_argc, next_argument = 1;
static char **command_argv;
const char *jbc_input_prompt = "?";
/* INPUTNULL: the character that INPUT @ reads as an empty answer. */
static char input_null_char;

void jbc_inputnull(const char *value)
{
    input_null_char = *value ? *value : '_';
}

#ifdef JBC_TERMINAL
/* INPUT @ with only the INPUTNULL character gives an empty value; plain
   INPUT keeps it, as TAFC PB201214 does (guide, INPUTNULL). */
size_t jbc_size(const char *value);

static const char *input_null_value(const char *value, const char *cursor)
{
    return cursor && input_null_char && value[0] == input_null_char && jbc_size(value) == 1 ? ""
                                                                                    : value;
}
#endif
/* 1 under prime emulation (the default, as in T24), 0 under jbase. The
   generated main clears it for --emulation jbase. */
int jbc_emulation_prime = 1;

struct input_chunk {
    struct input_chunk *next;
    size_t offset, length;
    unsigned char bytes[];
};

static struct input_chunk *input_data;
static struct input_chunk **input_data_tail = &input_data;

static void fail(const char *message)
{
    fprintf(stderr, "jbcc runtime: %s\n", message);
    jbc_terminate(EXIT_FAILURE);
}

/* Buffers allocated so far, and when jbc_collect last ran. */
static size_t allocated_buffers, collected_at;
/* Set when a sequential file opens: freeing a buffer can then close it,
   so collections run at once (jbc_collect). */
static int sequential_opened;

static char *allocate(size_t length)
{
    if (length >= SIZE_MAX - sizeof(struct jbc_buffer))
        fail("value is too large");
    struct jbc_buffer *buffer = malloc(sizeof *buffer + length + 1);
    if (!buffer)
        fail("out of memory");
    buffer->next = buffers;
    buffer->length = SIZE_MAX;
    ++allocated_buffers;
    buffers = buffer;
    return buffer->text;
}

/* A runtime copy of at most limit bytes of text. */
static const char *copy_text(const char *text, size_t limit)
{
    size_t length = strlen(text);
    if (length > limit) length = limit;
    char *out = allocate(length);
    memcpy(out, text, length);
    out[length] = '\0';
    return out;
}

/* Buffers whose text holds byte 0, found by text address in an open
   addressing table (NUL-BYTES.md). Every other value is a C string. */
#define NUL_TOMBSTONE ((const char *)&nul_table)
static const char **nul_table;
static size_t nul_capacity, nul_count, nul_used;

static struct jbc_buffer *buffer_of(const char *text)
{
    return (struct jbc_buffer *)(void *)(text - offsetof(struct jbc_buffer, text));
}

static size_t nul_slot(const char *text)
{
    size_t h = (size_t)(uintptr_t)text;
    h ^= h >> 15;
    h *= (size_t)2654435761u;
    h ^= h >> 13;
    return h & (nul_capacity - 1);
}

static int nul_find(const char *text, size_t *found)
{
    if (!nul_count) return 0;
    for (size_t i = nul_slot(text);; i = (i + 1) & (nul_capacity - 1)) {
        if (!nul_table[i]) return 0;
        if (nul_table[i] == text) {
            *found = i;
            return 1;
        }
    }
}

static void nul_insert(const char *text)
{
    if (2 * (nul_used + 1) > nul_capacity) {
        const char **old = nul_table;
        size_t old_capacity = nul_capacity;
        nul_capacity = nul_capacity ? 2 * nul_capacity : 64;
        while (2 * (nul_count + 1) > nul_capacity) nul_capacity *= 2;
        nul_table = calloc(nul_capacity, sizeof *nul_table);
        if (!nul_table) fail("out of memory");
        nul_used = 0;
        for (size_t i = 0; i < old_capacity; ++i) {
            if (!old[i] || old[i] == NUL_TOMBSTONE) continue;
            size_t j = nul_slot(old[i]);
            while (nul_table[j]) j = (j + 1) & (nul_capacity - 1);
            nul_table[j] = old[i];
            ++nul_used;
        }
        free(old);
    }
    size_t i = nul_slot(text);
    while (nul_table[i] && nul_table[i] != NUL_TOMBSTONE) i = (i + 1) & (nul_capacity - 1);
    if (!nul_table[i]) ++nul_used;
    nul_table[i] = text;
    ++nul_count;
}

static void nul_forget(struct jbc_buffer *buffer)
{
    size_t i;
    if (buffer->length != SIZE_MAX && nul_find(buffer->text, &i)) {
        nul_table[i] = NUL_TOMBSTONE;
        --nul_count;
    }
}

/* Values that hold a floating-point number, by text address: TAFC PB201214
   keeps a division's result, and SADD, SSUB, SMUL and SDIV's, as a double,
   and so does arithmetic on one. Used as a count or position it rounds to
   the nearest integer, where a decimal truncates: STR('x', 7 / 2) is xxxx
   (tests/tafc/float-positions.b). Only buffers jbcc made are marked, and a
   buffer leaves the set when it is freed. */
static const char **float_table;
static size_t float_capacity, float_count, float_used;

static size_t float_slot(const char *text)
{
    size_t h = (size_t)(uintptr_t)text;
    h ^= h >> 15;
    h *= (size_t)2654435761u;
    h ^= h >> 13;
    return h & (float_capacity - 1);
}

static int float_find(const char *text, size_t *found)
{
    if (!float_count) return 0;
    for (size_t i = float_slot(text);; i = (i + 1) & (float_capacity - 1)) {
        if (!float_table[i]) return 0;
        if (float_table[i] == text) {
            *found = i;
            return 1;
        }
    }
}

static int is_floating(const char *text)
{
    size_t i;
    return float_find(text, &i);
}

static void float_insert(const char *text)
{
    if (2 * (float_used + 1) > float_capacity) {
        const char **old = float_table;
        size_t old_capacity = float_capacity;
        float_capacity = float_capacity ? 2 * float_capacity : 64;
        while (2 * (float_count + 1) > float_capacity) float_capacity *= 2;
        float_table = calloc(float_capacity, sizeof *float_table);
        if (!float_table) fail("out of memory");
        float_used = 0;
        for (size_t i = 0; i < old_capacity; ++i) {
            if (!old[i] || old[i] == NUL_TOMBSTONE) continue;
            size_t k = float_slot(old[i]);
            while (float_table[k]) k = (k + 1) & (float_capacity - 1);
            float_table[k] = old[i];
            ++float_used;
        }
        free(old);
    }
    size_t i = float_slot(text);
    while (float_table[i] && float_table[i] != NUL_TOMBSTONE) i = (i + 1) & (float_capacity - 1);
    if (!float_table[i]) ++float_used;
    float_table[i] = text;
    ++float_count;
}

static void forget_buffer(struct jbc_buffer *buffer)
{
    size_t i;
    nul_forget(buffer);
    if (float_find(buffer->text, &i)) {
        float_table[i] = NUL_TOMBSTONE;
        --float_count;
    }
}

/* value as a floating-point number: a fresh copy, marked. A whole number
   is marked too, as arithmetic on it stays floating: (5/2)+(5/2)-2.5 is a
   floating 2.5. */
static const char *floating(const char *value)
{
    if (is_floating(value)) return value;
    size_t length = strlen(value);
    char *copy = memcpy(allocate(length), value, length + 1);
    float_insert(copy);
    return copy;
}


/* The byte length of a value, which may hold byte 0. */
size_t jbc_size(const char *value)
{
    size_t i;
    if (nul_find(value, &i)) return buffer_of(value)->length;
    return strlen(value);
}

/* End a buffer filled with length bytes; one that holds byte 0 records its
   length. Returns the text. */
static char *finish_bytes(char *text, size_t length)
{
    text[length] = '\0';
    if (memchr(text, '\0', length)) {
        buffer_of(text)->length = length;
        nul_insert(text);
    }
    return text;
}

/* Byte order with length as the tie-break, as TAFC compares strings. */
static int compare_bytes(const char *left, const char *right)
{
    size_t a = jbc_size(left), b = jbc_size(right);
    int order = memcmp(left, right, a < b ? a : b);
    if (order) return order;
    return a < b ? -1 : a > b;
}

static void free_storages(void);
#ifdef JBC_UTF
static int utf_holds(const char *value);
static int utf_report(void);
#endif
#ifdef JBC_REPORT
static void finish_reports(void);
#endif
#ifdef JBC_SEQUENTIAL
static int release_sequential(const char *token);
#endif

static void drop_input_chunk(void)
{
    struct input_chunk *chunk = input_data;
    input_data = chunk->next;
    if (!input_data) input_data_tail = &input_data;
    free(chunk);
}

void jbc_cleardata(void)
{
    while (input_data) drop_input_chunk();
}

const char *jbc_take_data(void)
{
    size_t length = 0;
    for (const struct input_chunk *chunk = input_data; chunk; chunk = chunk->next)
        length += chunk->length - chunk->offset;
    char *out = allocate(length), *write = out;
    while (input_data) {
        memcpy(write, input_data->bytes + input_data->offset, input_data->length - input_data->offset);
        write += input_data->length - input_data->offset;
        drop_input_chunk();
    }
    return finish_bytes(out, length);
}

void jbc_data(const char *text)
{
    size_t length = jbc_size(text);
    if (length >= SIZE_MAX - sizeof(struct input_chunk)) fail("DATA input is too large");
    struct input_chunk *chunk = malloc(sizeof *chunk + length + 1);
    if (!chunk) fail("out of memory");
    chunk->next = NULL;
    chunk->offset = 0;
    chunk->length = length + 1;
    for (size_t i = 0; i < length; ++i) {
        unsigned char c = (unsigned char)text[i];
        chunk->bytes[i] = c == 254 ? '\n' : c;
    }
    chunk->bytes[length] = '\n';
    *input_data_tail = chunk;
    input_data_tail = &chunk->next;
}

static void write_return_list(void);

void jbc_finish(void)
{
#ifdef JBC_UTF
    int utf_status = utf_report();
#endif
    /* Before the buffers that hold the list are freed. */
    write_return_list();
    jbc_run_exit_callbacks();
#ifdef JBC_REPORT
    finish_reports();
#endif
    jbc_cleardata();
    free_storages();
    free(nul_table);
    nul_table = NULL;
    nul_capacity = nul_count = nul_used = 0;
    while (buffers) {
        struct jbc_buffer *next = buffers->next;
#ifdef JBC_SEQUENTIAL
        release_sequential(buffers->text);
#endif
        free(buffers);
        buffers = next;
    }
#ifdef JBC_UTF
    if (utf_status) exit(utf_status);
#endif
}

void jbc_init_arguments(int argc, char **argv)
{
    command_argc = argc;
    command_argv = argv;
    size_t length = argc ? (size_t)argc - 1 : 0;
    for (int i = 0; i < argc; ++i) {
        size_t bytes = strlen(argv[i]);
        if (bytes > SIZE_MAX - length) fail("command line is too large");
        length += bytes;
    }
    char *out = allocate(length), *write = out;
    for (int i = 0; i < argc; ++i) {
        if (i) *write++ = ' ';
        size_t bytes = strlen(argv[i]);
        memcpy(write, argv[i], bytes);
        write += bytes;
    }
    *write = '\0';
    jbc_command_line = out;
}

const char *jbc_concat(const char *left, const char *right)
{
    size_t a = jbc_size(left), b = jbc_size(right);
    if (b > SIZE_MAX - a)
        fail("value is too large");
    char *out = allocate(a + b);
    memcpy(out, left, a);
    memcpy(out + a, right, b);
    return finish_bytes(out, a + b);
}

/* Compare decimal text directly so significant digits survive on every target. */
struct decimal {
    const char *whole, *fraction;
    size_t digits, places;
    int sign;
};

static int parse_decimal(const char *text, struct decimal *n)
{
    n->sign = *text == '-' ? -1 : 1;
    if (*text == '+' || *text == '-') ++text;
    n->whole = text;
    n->digits = strspn(text, "0123456789");
    text += n->digits;
    if (*text == '.') ++text;
    n->fraction = text;
    n->places = strspn(text, "0123456789");
    if (text[n->places] || (!n->digits && !n->places)) return 0;
    while (n->digits && *n->whole == '0') {
        ++n->whole;
        --n->digits;
    }
    while (n->places && n->fraction[n->places - 1] == '0') --n->places;
    if (!n->places && !n->digits) n->sign = 0;
    return 1;
}

static const char *trim_blanks(const char *text);
static int fmt_number(const char **text, struct decimal *n);

/* A sign, a point or a sign and a point, with no digits: TAFC PB201214 takes
   it as zero, so it is false in a condition (tests/tafc/string-truth-*.b). */
static int sign_point_only(const char *value)
{
    if (*value == '+' || *value == '-') ++value;
    if (*value == '.') ++value;
    return !*value;
}

/* TAFC PB201214 (tests/tafc/emulation-rules-*.b): the empty string is
   numeric. Under prime, spaces and tabs around a number are skipped and a
   lone sign or point is not a number; under jbase a sign, a point or a sign
   and a point are numeric and blanks are not (tests/tafc/string-truth-jbase.b). */
const char *jbc_num(const char *value)
{
    if (!*value) return "1";
    if (jbc_emulation_prime) value = trim_blanks(value);
    else if (sign_point_only(value)) return "1";
    struct decimal n;
    return parse_decimal(value, &n) ? "1" : "0";
}

/* -1 preserves jbcc's default formatting until a PRECISION statement runs. */
int jbc_precision = -1;

/* Round a decimal half away from zero to precision places, as TAFC reads a
   number at the current precision (TAFC-CROSSCHECK.md, "TAFC's number
   model"). A carry rewrites the digits into a new buffer. */
static void limit_places(struct decimal *n, int precision)
{
    if (precision < 0 || n->places <= (size_t)precision) return;
    int carry = n->fraction[precision] >= '5';
    n->places = (size_t)precision;
    if (carry) {
        size_t length = n->digits + n->places;
        char *digits = allocate(length + 2);
        digits[0] = '0';
        memcpy(digits + 1, n->whole, n->digits);
        memcpy(digits + 1 + n->digits, n->fraction, n->places);
        size_t i = length + 1;
        while (i-- > 0) {
            if (digits[i] == '9') digits[i] = '0';
            else { ++digits[i]; break; }
        }
        digits[length + 1] = '\0';
        size_t whole = n->digits + 1;
        n->whole = digits;
        n->digits = whole;
        n->fraction = digits + whole;
        while (n->digits && *n->whole == '0') {
            ++n->whole;
            --n->digits;
        }
    }
    while (n->places && n->fraction[n->places - 1] == '0') --n->places;
    if (!n->places && !n->digits) n->sign = 0;
}

/* The integer a position, count or code takes from a number: TAFC PB201214
   rounds it to the PRECISION in force and then truncates, so under
   PRECISION 0 S[1.5] is S[2] and STR('x', 1.5) is xx (tests/tafc/
   precision-integers.b). */
static int64_t whole_number(struct decimal n)
{
    limit_places(&n, jbc_precision < 0 ? 4 : jbc_precision);
    if (n.digits > 18) return n.sign < 0 ? INT64_MIN : INT64_MAX;
    int64_t value = 0;
    for (size_t i = 0; i < n.digits; ++i) value = value * 10 + (n.whole[i] - '0');
    return n.sign * value;
}

/* A number's integer as a position or count takes it: rounded to the nearest
   when the value is floating, else at the PRECISION and truncated. */
static void position_rounding(const char *text, struct decimal *n)
{
    if (is_floating(text)) limit_places(n, 0);
}

/* Leading and trailing spaces and tabs around a number are skipped. */
static const char *trim_blanks(const char *text)
{
    size_t start = strspn(text, " \t"), end = strlen(text);
    while (end > start && (text[end - 1] == ' ' || text[end - 1] == '\t')) --end;
    if (start == 0 && text[end] == '\0') return text;
    char *out = allocate(end - start);
    memcpy(out, text + start, end - start);
    out[end - start] = '\0';
    return out;
}

int jbc_truth(const char *value)
{
    struct decimal n;
    /* Prime ignores spaces and tabs around a number: ' ' is false. */
    if (jbc_emulation_prime) value = trim_blanks(value);
    if (!parse_decimal(value, &n)) return !sign_point_only(value);
    limit_places(&n, jbc_precision);
    return n.sign != 0;
}

static int compare_decimals(struct decimal a, struct decimal b, int precision)
{
    /* From PRECISION 16 TAFC PB201214 compares every digit
       (tests/tafc/compare-precision.b). */
    if (precision >= 16) precision = -1;
    limit_places(&a, precision);
    limit_places(&b, precision);
    if (a.sign != b.sign) return a.sign - b.sign;
    if (a.digits != b.digits) return (a.digits > b.digits ? 1 : -1) * a.sign;
    int cmp = memcmp(a.whole, b.whole, a.digits);
    if (!cmp) {
        size_t common = a.places < b.places ? a.places : b.places;
        cmp = memcmp(a.fraction, b.fraction, common);
        if (!cmp) cmp = (a.places > b.places) - (a.places < b.places);
    }
    return ((cmp > 0) - (cmp < 0)) * a.sign;
}

int jbc_compare(const char *left, const char *right, int precision)
{
    struct decimal a, b;
    int numbers = parse_decimal(left, &a) && parse_decimal(right, &b);
    /* Under prime, numbers with blanks around them compare as numbers, as
       NUM takes them: " 1" = "1" (TAFC PB201214, tests/tafc/compare-blanks.b). */
    if (!numbers && jbc_emulation_prime && (strpbrk(left, " \t") || strpbrk(right, " \t")))
        numbers = *trim_blanks(left) && *trim_blanks(right) && parse_decimal(trim_blanks(left), &a)
                  && parse_decimal(trim_blanks(right), &b);
    if (!numbers) return compare_bytes(left, right);
    return compare_decimals(a, b, precision);
}

void numeric_error(const char *file, int line, int column, const char *message)
{
    fprintf(stderr, "%s:%d:%d: %s\n", file, line, column, message);
    jbc_terminate(EXIT_FAILURE);
}

/* A runtime error TAFC PB201214 reports itself: its message goes to standard
   output and, as its debugger cannot read a terminal there, the program ends
   with status 99 (tests/tafc/runtime-errors*.b). jbcc also reports the
   location on standard error. variable is NULL for messages without a Var
   line. */
static void tafc_runtime_error(const char *id, const char *text, const char *variable,
                               const char *file, int line, int column)
{
    const char *source = strrchr(file, '/');
    source = source ? source + 1 : file;
    if (variable)
        printf(" ** Error [ %s ] **\n%s ,\nVar %s , Line %5d , Source %s\n", id, text, variable,
               line, source);
    else
        printf(" ** Error [ %s ] **\n%s , Line %5d , Source %s\n", id, text, line, source);
    fflush(stdout);
    fprintf(stderr, "%s:%d:%d: %s\n", file, line, column, text);
    jbc_terminate(99);
}

/* INPUT or IN found the input at its end: TAFC PB201214 cannot read standard
   input and stops with status 6 (tests/tafc/runtime-errors*.b). */
void jbc_input_ended(const char *statement, const char *file, int line, int column)
{
    const char *source = strrchr(file, '/');
    printf(" ** Error [ STDIN ] **\nError getting input from STDIN , errno = 0\n"
           "Line %5d , Source %s\n", line, source ? source + 1 : file);
    fflush(stdout);
    fprintf(stderr, "%s:%d:%d: %s reached the end of input\n", file, line, column, statement);
    jbc_terminate(6);
}

int jbc_transaction(int sync, const char *note, const char *file, int line, int column,
                    const char *message)
{
    (void)sync;
    (void)note;
    numeric_error(file, line, column, message);
    return 0;
}

const char *jbc_get_argument(const char *position, const char *file, int line, int column)
{
    uintmax_t index = (uintmax_t)next_argument;
    if (position) {
        struct decimal n;
        if (!parse_decimal(position, &n) || n.places)
            numeric_error(file, line, column, "GET (ARG.) requires an integer index");
        if (n.sign < 0) return NULL;
        if (n.sign > 0) index = strtoumax(n.whole, NULL, 10);
    }
    if (index >= (uintmax_t)command_argc) return NULL;
    next_argument = (int)index + 1;
    return command_argv[index];
}

const char *jbc_sentence(const char *position, const char *file, int line, int column)
{
    if (!position || !*position) return jbc_command_line;
    struct decimal n;
    if (!parse_decimal(position, &n) || n.places)
        numeric_error(file, line, column, "SENTENCE requires an integer index");
    if (n.sign < 0) return "";
    uintmax_t index = n.sign == 0 ? 0 : strtoumax(n.whole, NULL, 10);
    return index < (uintmax_t)command_argc ? command_argv[index] : "";
}

#ifdef JBC_HUSH
#include <fcntl.h>
#include <unistd.h>

int jbc_hushed;

void jbc_hush(const char *value, const char *file, int line, int column)
{
    static int saved_out, saved_err;
    int enabled = !jbc_hushed;
    if (value) {
        struct decimal n;
        if (!parse_decimal(value, &n))
            numeric_error(file, line, column, "HUSH requires a numeric operand");
        enabled = n.sign != 0;
    }
    if (enabled == jbc_hushed) return;
    if (fflush(stdout) || fflush(stderr))
        numeric_error(file, line, column, "cannot flush output for HUSH");
    if (enabled) {
        saved_out = fcntl(STDOUT_FILENO, F_DUPFD_CLOEXEC, 3);
        saved_err = fcntl(STDERR_FILENO, F_DUPFD_CLOEXEC, 3);
        int sink = open("/dev/null", O_WRONLY);
        if (saved_out < 0 || saved_err < 0 || sink < 0 ||
            dup2(sink, STDOUT_FILENO) < 0 || dup2(sink, STDERR_FILENO) < 0)
            numeric_error(file, line, column, "cannot suppress terminal output");
        close(sink);
    } else {
        if (dup2(saved_err, STDERR_FILENO) < 0 || dup2(saved_out, STDOUT_FILENO) < 0)
            numeric_error(file, line, column, "cannot restore terminal output");
        close(saved_err);
        close(saved_out);
    }
    jbc_hushed = enabled;
}
#else
#define jbc_hushed 0
#endif

static int64_t integer(const char *s, const char *file, int line, int column)
{
    (void)file, (void)line, (void)column;
    errno = 0;
    intmax_t n = strtoimax(s, NULL, 10);
    /* Past 64 bits TAFC PB201214 runs on with the most negative integer,
       as an x86 conversion gives it: STR('x', 99999999999999999999) is ''
       and CHAR of such a number byte 0 (tests/tafc/no-stops.b). */
    if (errno == ERANGE || n > INT64_MAX || n < INT64_MIN) return INT64_MIN;
    return (int64_t)n;
}

int jbc_jump_index(const char *value, int count, int gosub, const char *file, int line, int column)
{
    struct decimal n;
    /* TAFC PB201214 truncates a fraction (ON 2.7 is ON 2), and takes text
       that is not a number as 0, out of range (tests/tafc/text-operands.b). */
    if (!parse_decimal(value, &n)) value = "0", parse_decimal(value, &n);
    if (n.sign > 0 && n.digits) {
        errno = 0;
        uintmax_t index = strtoumax(n.whole, NULL, 10);
        if (!errno && index <= (uintmax_t)count) return (int)index;
    }
    /* Out of range, ON GOTO goes on at the next statement, as TAFC PB201214
       does without a message (tests/tafc/on-goto-range.b). ON GOSUB stops
       TAFC in its debugger, whose message names the first or last label;
       jbcc warns and takes that label. */
    if (!gosub) return 0;
#ifdef JBCC_ON_FALLTHROUGH
    return 0;
#else
    int position = n.sign > 0 && n.digits ? count : 1;
    fprintf(stderr, "%s:%d:%d: warning: ON selector out of range, using label %d\n",
            file, line, column, position);
    return position;
#endif
}

void jbc_set_precision(const char *value, const char *file, int line, int column)
{
    struct decimal n;
    if (!parse_decimal(value, &n) || n.sign < 0 || n.places)
        numeric_error(file, line, column, "PRECISION requires a nonnegative integer");
    int64_t places = integer(value, file, line, column);
    if (places > INT_MAX) numeric_error(file, line, column, "PRECISION out of range");
    jbc_precision = (int)places;
}

static int multiply_overflows(int64_t a, int64_t b)
{
    if (a > 0) return b > INT64_MAX / a || b < INT64_MIN / a;
    if (a < 0 && b < 0) return a < INT64_MAX / b;
    if (a < 0 && b > 0) return a < INT64_MIN / b;
    return 0;
}

/* Exact decimals for arithmetic, as TAFC PB201214 computes
   (TAFC-CROSSCHECK.md, "TAFC's number model"): an operand is rounded half
   away from zero to the precision P, + and - are exact, and * and / are
   exact and then truncated toward zero to P. Integers have no size limit.
   A value is its decimal digits without leading zeros (none for zero), the
   number of those digits after the point, and a sign. */
struct exact {
    char *digits;
    size_t length, scale;
    int negative;
};

static void exact_normalize(struct exact *n)
{
    size_t lead = 0;
    while (lead < n->length && n->digits[lead] == '0') ++lead;
    n->digits += lead;
    n->length -= lead;
    while (n->scale && n->length && n->digits[n->length - 1] == '0') {
        --n->length;
        --n->scale;
    }
    if (!n->length) {
        n->scale = 0;
        n->negative = 0;
    }
}

/* Parse text and round it half away from zero to places. */
static int exact_parse(const char *text, size_t places, struct exact *n)
{
    struct decimal d;
    if (!parse_decimal(trim_blanks(text), &d)) return 0;
    size_t kept = d.places < places ? d.places : places;
    n->digits = allocate(d.digits + kept + 1);
    n->digits[0] = '0'; /* room for a carry */
    memcpy(n->digits + 1, d.whole, d.digits);
    memcpy(n->digits + 1 + d.digits, d.fraction, kept);
    n->length = d.digits + kept + 1;
    n->scale = kept;
    n->negative = d.sign < 0;
    if (d.places > places && d.fraction[places] >= '5') {
        size_t i = n->length;
        while (i-- > 0) {
            if (n->digits[i] == '9') n->digits[i] = '0';
            else { ++n->digits[i]; break; }
        }
    }
    exact_normalize(n);
    return 1;
}

static void exact_operand(const char *text, int places, struct exact *n)
{
    if (!exact_parse(text, (size_t)places, n)) fail("arithmetic requires numeric operands");
}

/* Digits of n with zeros appended to reach scale. */
static char *exact_scaled(struct exact n, size_t scale, size_t *length)
{
    size_t extra = scale - n.scale;
    *length = n.length + extra;
    char *out = allocate(*length);
    memcpy(out, n.digits, n.length);
    memset(out + n.length, '0', extra);
    out[*length] = '\0';
    return out;
}

static int digits_compare(const char *a, size_t na, const char *b, size_t nb)
{
    while (na && *a == '0') { ++a; --na; }
    while (nb && *b == '0') { ++b; --nb; }
    if (na != nb) return na > nb ? 1 : -1;
    int cmp = memcmp(a, b, na);
    return (cmp > 0) - (cmp < 0);
}

static char *digits_add(const char *a, size_t na, const char *b, size_t nb, size_t *n)
{
    size_t size = (na > nb ? na : nb) + 1;
    char *out = allocate(size);
    int carry = 0;
    for (size_t i = 0; i < size; ++i) {
        int sum = carry + (i < na ? a[na - 1 - i] - '0' : 0) + (i < nb ? b[nb - 1 - i] - '0' : 0);
        out[size - 1 - i] = (char)('0' + sum % 10);
        carry = sum / 10;
    }
    out[size] = '\0';
    *n = size;
    return out;
}

/* a - b for a >= b. */
static char *digits_subtract(const char *a, size_t na, const char *b, size_t nb, size_t *n)
{
    char *out = allocate(na);
    int borrow = 0;
    for (size_t i = 0; i < na; ++i) {
        int d = (a[na - 1 - i] - '0') - borrow - (i < nb ? b[nb - 1 - i] - '0' : 0);
        borrow = d < 0;
        out[na - 1 - i] = (char)('0' + (d < 0 ? d + 10 : d));
    }
    out[na] = '\0';
    *n = na;
    return out;
}

static char *digits_multiply(const char *a, size_t na, const char *b, size_t nb, size_t *n)
{
    size_t size = na + nb;
    unsigned *sums = calloc(size ? size : 1, sizeof *sums);
    if (!sums) fail("out of memory");
    for (size_t i = 0; i < na; ++i)
        for (size_t j = 0; j < nb; ++j)
            sums[i + j + 1] += (unsigned)(a[i] - '0') * (unsigned)(b[j] - '0');
    char *out = allocate(size);
    unsigned carry = 0;
    for (size_t k = size; k-- > 0;) {
        unsigned v = sums[k] + carry;
        out[k] = (char)('0' + v % 10);
        carry = v / 10;
    }
    free(sums);
    out[size] = '\0';
    *n = size;
    return out;
}

/* Truncated quotient of two digit strings, divisor nonzero. */
static char *digits_divide(const char *a, size_t na, const char *b, size_t nb, size_t *n)
{
    /* A zero divisor would subtract nothing forever; callers check for it
       first, so this only guards against a slip. */
    if (digits_compare(b, nb, "0", 1) == 0) {
        *n = 1;
        return strcpy(allocate(1), "0");
    }
    char *out = allocate(na ? na : 1);
    char *rest = allocate(nb + 1);
    size_t used = 0;
    for (size_t i = 0; i < na; ++i) {
        rest[used++] = a[i];
        int q = 0;
        while (digits_compare(rest, used, b, nb) >= 0) {
            size_t length;
            char *difference = digits_subtract(rest, used, b, nb, &length);
            memcpy(rest, difference, length);
            used = length;
            ++q;
        }
        out[i] = (char)('0' + q);
        /* Keep the remainder short so it never outgrows its buffer. */
        size_t lead = 0;
        while (lead + 1 < used && rest[lead] == '0') ++lead;
        memmove(rest, rest + lead, used - lead);
        used -= lead;
    }
    out[na] = '\0';
    *n = na;
    return out;
}

static struct exact exact_arithmetic(char op, struct exact x, struct exact y, int places)
{
    struct exact r = {"", 0, 0, 0};
    if (op == '+' || op == '-') {
        if (op == '-') y.negative = !y.negative && y.length;
        size_t scale = x.scale > y.scale ? x.scale : y.scale, na, nb;
        char *a = exact_scaled(x, scale, &na), *b = exact_scaled(y, scale, &nb);
        r.scale = scale;
        if (x.negative == y.negative) {
            r.digits = digits_add(a, na, b, nb, &r.length);
            r.negative = x.negative;
        } else if (digits_compare(a, na, b, nb) >= 0) {
            r.digits = digits_subtract(a, na, b, nb, &r.length);
            r.negative = x.negative;
        } else {
            r.digits = digits_subtract(b, nb, a, na, &r.length);
            r.negative = y.negative;
        }
    } else if (op == '*') {
        r.digits = digits_multiply(x.digits, x.length, y.digits, y.length, &r.length);
        r.scale = x.scale + y.scale;
        r.negative = x.negative != y.negative;
        if (r.scale > (size_t)places) {
            size_t drop = r.scale - (size_t)places;
            r.length = drop < r.length ? r.length - drop : 0;
            r.scale = (size_t)places;
        }
    } else {
        /* x/y truncated to places: (X * 10^(sy+places)) / (Y * 10^sx). */
        struct exact numerator = x, denominator = y;
        size_t nn, nd;
        char *a = exact_scaled(numerator, numerator.scale + y.scale + (size_t)places, &nn);
        char *b = exact_scaled(denominator, denominator.scale + x.scale, &nd);
        r.digits = digits_divide(a, nn, b, nd, &r.length);
        r.scale = (size_t)places;
        r.negative = x.negative != y.negative;
    }
    exact_normalize(&r);
    return r;
}

static const char *exact_text(struct exact n)
{
    if (!n.length) return "0";
    size_t whole = n.length > n.scale ? n.length - n.scale : 0;
    size_t size = (size_t)n.negative + (whole ? whole : 1) + (n.scale ? 1 + n.scale : 0);
    char *out = allocate(size), *w = out;
    if (n.negative) *w++ = '-';
    if (whole) {
        memcpy(w, n.digits, whole);
        w += whole;
    } else {
        *w++ = '0';
    }
    if (n.scale) {
        *w++ = '.';
        size_t pad = n.scale - (n.length - whole);
        memset(w, '0', pad);
        memcpy(w + pad, n.digits + whole, n.length - whole);
        w += n.scale;
    }
    *w = '\0';
    return out;
}

#ifdef JBC_MATH
/* A math function's double result, rounded half away from zero to the
   precision, as TAFC's JRunDRoundValue does: EXP(1) is 2.7183. TAFC
   multiplies the double by 10^precision, rounds that to a whole number and
   prints its digits, so a result with more than 15 or so digits shows the
   product's own: PWR(2, 31.5) is 3037000499.9761 under PRECISION 4, where
   the exact double would round down, and 3037000499.976049664 under
   PRECISION 9 (tests/tafc/snippet-sweep-functions.b). */
static const char *format_decimal(long double result)
{
    int places = jbc_precision < 0 ? 4 : jbc_precision;
    char text[LDBL_MAX_10_EXP + 64];
    double scaled = (double)result * pow(10.0, places);
    if (isfinite(scaled)) {
        /* Past 2^52 a double is already whole. */
        if (fabs(scaled) < 4503599627370496.0) scaled = scaled < 0 ? -floor(0.5 - scaled) : floor(scaled + 0.5);
        char digits[DBL_MAX_10_EXP + 8], *w = text;
        int length = snprintf(digits, sizeof digits, "%.0f", fabs(scaled));
        int whole = length > places ? length - places : 0;
        if (scaled < 0) *w++ = '-';
        if (!whole) *w++ = '0';
        memcpy(w, digits, (size_t)whole);
        w += whole;
        if (places) *w++ = '.';
        for (int i = length - whole; i < places; ++i) *w++ = '0';
        strcpy(w, digits + whole);
    } else {
        snprintf(text, sizeof text, "%.*Lf", places + 8 > 40 ? places + 8 : 40, result);
    }
    struct exact n;
    if (!exact_parse(text, (size_t)places, &n)) return "0";
    return exact_text(n);
}
#endif

/* An arithmetic operand as TAFC PB201214 reads it (tests/tafc/
   nonnumeric-operands.b): prime skips spaces and tabs around a number; an
   empty string, a lone sign or a lone point is 0; anything else that is
   not a decimal number warns and is 0, and execution continues. */
static const char *numeric_operand(const char *text, const char *file, int line, int column)
{
    struct decimal n;
    if (jbc_emulation_prime) text = trim_blanks(text);
    if (parse_decimal(text, &n)) return text;
    if (sign_point_only(text)) return "0";
    fprintf(stderr, "%s:%d:%d: warning: Non-numeric value -- ZERO USED\n", file, line, column);
    return "0";
}

/* Masked decimal conversions MDn, MRn and MLn as TAFC PB201214 applies
   them (tests/tafc/md-masks.b): M, D, R or L, n decimal places, an optional
   scaling digit m (default n), then any of Z (zero gives ''), "," (thousands
   separator), "$" (prefix), "-" or M (trailing minus), C (CR), D (DB),
   E (<negative>), P (no scaling when the value has a point) and T
   (truncate instead of rounding half away from zero). OCONV divides by
   10^m; ICONV multiplies and rounds to a whole number. */
struct md_mask {
    char justify, sign;
    int places, scale, zero, thousands, dollar, keep_point, truncate, plain;
};

static int md_parse(const char *mask, struct md_mask *md)
{
    /* MD alone: OCONV gives the number as written, ICONV rounds it as MD0
       does (TAFC PB201214, tests/tafc/md-mt-codes-t24.b). */
    if (!strcmp(mask, "MD")) {
        memset(md, 0, sizeof *md);
        md->justify = 'D';
        md->plain = 1;
        return 1;
    }
    if (mask[0] != 'M' || !mask[1] || !strchr("DRL", mask[1]) || mask[2] < '0' || mask[2] > '9')
        return 0;
    memset(md, 0, sizeof *md);
    md->justify = mask[1];
    const char *p = mask + 2;
    md->places = *p++ - '0';
    md->scale = *p >= '0' && *p <= '9' ? *p++ - '0' : md->places;
    for (; *p; ++p) {
        if (*p == 'Z') md->zero = 1;
        else if (*p == ',') md->thousands = 1;
        else if (*p == '$') md->dollar = 1;
        else if (*p == 'P') md->keep_point = 1;
        else if (*p == 'T') md->truncate = 1;
        else if (strchr("-MCDE", *p) && !md->sign) md->sign = *p == 'M' ? '-' : *p;
        else return 0;
    }
    return 1;
}

/* n rounded half away from zero (or truncated) to places. */
static struct exact exact_round(struct exact n, size_t places, int truncate)
{
    if (n.scale <= places) return n;
    size_t drop = n.scale - places;
    int up = 0;
    if (!truncate && drop <= n.length) up = n.digits[n.length - drop] >= '5';
    struct exact r = n;
    r.length = n.length > drop ? n.length - drop : 0;
    r.scale = places;
    r.digits = allocate(r.length + 1);
    r.digits[0] = '0';
    memcpy(r.digits + 1, n.digits, r.length);
    ++r.length;
    if (up) {
        size_t i = r.length;
        while (i-- > 0) {
            if (r.digits[i] == '9') r.digits[i] = '0';
            else { ++r.digits[i]; break; }
        }
    }
    int negative = n.negative;
    exact_normalize(&r);
    r.negative = negative && r.length;
    return r;
}

/* The digits of n with exactly places decimals and optional grouping. */
static const char *fixed_digits(struct exact n, size_t places, int thousands)
{
    size_t frac = n.scale, whole = n.length > frac ? n.length - frac : 0;
    size_t size = (whole ? whole : 1) + (whole / 3) + 1 + places + 1;
    char *out = allocate(size), *w = out;
    if (!whole) *w++ = '0';
    for (size_t i = 0; i < whole; ++i) {
        if (thousands && i && (whole - i) % 3 == 0) *w++ = ',';
        *w++ = n.digits[i];
    }
    if (places) {
        *w++ = '.';
        size_t present = n.length - whole;
        for (size_t i = 0; i < places; ++i) {
            size_t lead = frac - present;
            *w++ = i < lead ? '0' : i - lead < present ? n.digits[whole + i - lead] : '0';
        }
    }
    *w = '\0';
    return out;
}

/* Commas before the point of a number are dropped, and commas alone are
   0: OCONV('1,234', 'MD2') is 12.34 and OCONV(',', 'MD2') 0.00, where
   '1, 2' and '1.2,3' stay text (TAFC PB201214,
   tests/tafc/conversion-text.b). */
static const char *without_commas(const char *value)
{
    const char *point = strchr(value, '.');
    if (!strchr(value, ',') || (point && strchr(point, ','))) return value;
    size_t n = strlen(value);
    char *out = allocate(n), *write = out;
    for (const char *p = value; *p; ++p)
        if (*p != ',') *write++ = *p;
    *write = '\0';
    return *out ? out : "0";
}

/* A lone point is 0 and a lone minus -0 to MD, MR, ML and FMT:
   OCONV('-', 'MD3-') is 0.000- and FMT('-', 'R2') -0.00 (TAFC PB201214,
   tests/tafc/conversion-input.b). */
static const char *lone_number(const char *text)
{
    if (!strcmp(text, ".")) return "0";
    if (!strcmp(text, "-") || !strcmp(text, "-.")) return "-0";
    return text;
}

static const char *md_output(const char *value, const struct md_mask *md)
{
    /* Blanks alone are '' too: MR gives 0.00 and MD '' (TAFC PB201214,
       tests/tafc/conversion-text.b). */
    int empty = !value[strspn(value, " ")];
    if (empty && md->justify != 'R') return "";
    const char *text = empty ? "0" : without_commas(value);
    text = lone_number(text);
    struct decimal check;
    /* The number as FMT reads it (fmt_number): '+5' is text, and leading
       zeros stay, shifted with the digits: OCONV('0001234', 'MD2') is
       00012.34 (TAFC PB201214, tests/tafc/fmt-number-text.b). */
    if (!fmt_number(&text, &check)) return value;
    if (md->plain) return text;
    size_t written = check.digits;
    parse_decimal(text, &check);
    struct exact n;
    exact_parse(text, check.places, &n);
    /* A minus sign stays on zero: OCONV('-0', 'MD2') is -0.00 (TAFC
       PB201214, tests/tafc/conversion-input.b). */
    int negative = check.sign < 0 || *text == '-';
    size_t scale = md->keep_point && strchr(text, '.') ? 0 : (size_t)md->scale;
    n.scale += scale;
    n = exact_round(n, (size_t)md->places, md->truncate);
    if (md->zero && !n.length) return "";
    const char *digits = fixed_digits(n, (size_t)md->places, 0);
    size_t whole = strcspn(digits, "."), wanted = written > scale ? written - scale : 0;
    if (!md->zero && wanted > whole) {
        char *padded = allocate(strlen(digits) + wanted - whole);
        memset(padded, '0', wanted - whole);
        strcpy(padded + (wanted - whole), digits);
        digits = padded;
        whole = wanted;
    }
    if (md->thousands && whole > 3) {
        /* Group the whole digits in threes, leading zeros among them:
           OCONV('0050', 'MD0,') is 0,050. */
        size_t length = strlen(digits), commas = (whole - 1) / 3;
        char *grouped = allocate(length + commas), *g = grouped;
        for (size_t i = 0; i < length; ++i) {
            if (i && i < whole && (whole - i) % 3 == 0) *g++ = ',';
            *g++ = digits[i];
        }
        *g = '\0';
        digits = grouped;
    }
    const char *before = "", *after = "";
    switch (md->sign) {
    case '-': after = negative ? "-" : " "; break;
    case 'C': after = negative ? "CR" : "  "; break;
    case 'D': after = negative ? "  " : "DB"; break;
    case 'E': before = negative ? "<" : " "; after = negative ? ">" : " "; break;
    default: before = negative ? "-" : ""; break;
    }
    size_t size = 1 + strlen(before) + strlen(digits) + strlen(after);
    char *out = allocate(size);
    snprintf(out, size + 1, "%s%s%s%s", md->dollar ? "$" : "", before, digits, after);
    return out;
}

static const char *md_input(const char *value, const struct md_mask *md, int *status)
{
    /* Prime skips blanks around the number: ICONV(' 3 ', 'MD2') is 300,
       and blanks alone are 0 (TAFC PB201214, tests/tafc/conversion-input.b). */
    if (jbc_emulation_prime) {
        int blanks = *value != '\0';
        value = trim_blanks(value);
        if (blanks && !*value) return "0";
    }
    if (!strcmp(value, ".")) return "0"; /* ICONV('.', 'MD0') is 0 */
    size_t length = strlen(value);
    char *plain = allocate(length), *w = plain;
    for (const char *p = value; *p; ++p)
        if (*p != ',') *w++ = *p;
    *w = '\0';
    struct decimal check;
    if (!*plain || !parse_decimal(plain, &check)) {
        *status = 1;
        return "";
    }
    struct exact n;
    exact_parse(plain, check.places, &n);
    size_t shift = (size_t)md->scale;
    if (n.scale >= shift) {
        n.scale -= shift;
    } else if (n.length) {
        size_t extra = shift - n.scale;
        char *digits = allocate(n.length + extra);
        memcpy(digits, n.digits, n.length);
        memset(digits + n.length, '0', extra);
        n.digits = digits;
        n.length += extra;
        n.scale = 0;
    }
    *status = 0;
    return exact_text(exact_round(n, 0, 0));
}

static const char *arithmetic(char op, const char *left, const char *right,
                              int warn_on_zero_divisor, const char *file, int line, int column)
{
    struct decimal lhs, rhs;
    left = numeric_operand(left, file, line, column);
    right = numeric_operand(right, file, line, column);
    parse_decimal(left, &lhs);
    parse_decimal(right, &rhs);
    /* The divisor is read at the PRECISION: under the default 4,
       '0.000001' is 0 and 12 / '0.000001' a division by zero (TAFC
       PB201214, tests/tafc/no-stops.b). jbcc's long division would never
       end on it. */
    if (op == '/' && rhs.sign) {
        struct exact divisor;
        exact_operand(right, jbc_precision < 0 ? 4 : jbc_precision, &divisor);
        if (!divisor.length) rhs.sign = 0;
    }
    /* A zero divisor warns and gives 0, and execution continues, as TAFC
       does under prime; under jbase TAFC enters its debugger, which ends a
       program that has no terminal, so jbcc stops there. */
    if (op == '/' && rhs.sign == 0 && !jbc_emulation_prime)
        numeric_error(file, line, column, "division by zero");
    if (op == '/' && rhs.sign == 0) {
        fprintf(stderr, "%s:%d:%d: warning: %sdivision by zero\n", file, line, column,
                warn_on_zero_divisor ? "DIVS: " : "");
        return "0";
    }

    if (op != '/' && !strchr(left, '.') && !strchr(right, '.') && lhs.digits < 19 &&
        rhs.digits < 19) {
        int64_t a = integer(left, file, line, column);
        int64_t b = integer(right, file, line, column);
        int64_t result;
        if (op == '+') {
            if ((b > 0 && a > INT64_MAX - b) || (b < 0 && a < INT64_MIN - b))
                goto exact;
            result = a + b;
        } else if (op == '-') {
            if ((b > 0 && a < INT64_MIN + b) || (b < 0 && a > INT64_MAX + b))
                goto exact;
            result = a - b;
        } else {
            if (multiply_overflows(a, b))
                goto exact;
            result = a * b;
        }
        char *out = allocate(20);
        snprintf(out, 21, "%" PRId64, result);
        return out;
    }

exact:;
    int places = jbc_precision < 0 ? 4 : jbc_precision;
    struct exact x, y;
    exact_operand(left, places, &x);
    exact_operand(right, places, &y);
    return exact_text(exact_arithmetic(op, x, y, places));
}

const char *jbc_arithmetic(char op, const char *left, const char *right,
                           const char *file, int line, int column)
{
    return arithmetic(op, left, right, 0, file, line, column);
}

/* A number as it is, or 0 for text, without a warning. */
const char *jbc_quiet_number(const char *value)
{
    struct decimal n;
    return parse_decimal(trim_blanks(value), &n) ? value : "0";
}

static const char *div_value(const char *dividend, const char *divisor,
                    const char *file, int line, int column)
{
    /* TAFC PB201214 takes '' and text as 0 without a warning, and gives 0
       for a zero divisor (tests/tafc/zero-positions.b). */
    struct decimal a, b;
    if (!parse_decimal(trim_blanks(dividend), &a)) return "0";
    if (!parse_decimal(trim_blanks(divisor), &b) || !b.sign) return "0";
    return jbc_arithmetic('/', dividend, divisor, file, line, column);
}

const char *jbc_div(const char *dividend, const char *divisor, const char *file, int line, int column)
{
    return floating(div_value(dividend, divisor, file, line, column));
}

static const char *add_sum_item(const char *total, const char *item, struct decimal b,
                                const char *file, int line, int column);

/* Marks above the reduction level delimit independent totals. */
static const char *sum_elements(const char *source, unsigned level, const char *file, int line, int column)
{
    size_t capacity = strlen(source);
    char *item = strcpy(allocate(capacity), source);
    char *out = NULL;
    size_t used = 0;
    const char *total = "0";
    /* A total whose elements are all empty is left out with its mark when
       that mark is two or more levels above the one summed: summing
       subvalues, an empty field goes (1\2^^3 gives 3^3) but an empty value
       stays 0 (1\2]]3 gives 3]0]3) (TAFC PB201214, tests/tafc/sum-levels.b). */
    int empty = 1;
    unsigned previous = 0;
    for (char *p = item; ; ++p) {
        unsigned char mark = (unsigned char)*p;
        if (mark && (mark < 252 || mark > 254)) continue;
        *p = '\0';
        if (*item) empty = 0;
        struct decimal n;
        /* Under prime blanks round a number are skipped: SUM(' 12 ') is 12
           (tests/tafc/fuzz-batch-1.b). */
        const char *number = jbc_emulation_prime ? trim_blanks(item) : item;
        if (parse_decimal(number, &n))
            total = add_sum_item(total, number, n, file, line, column);
        if (!mark || mark > level) {
            unsigned bound = mark ? mark : previous;
            if (empty && bound > level + 1) {
                if (!mark) {
                    if (!out) return "0";
                    /* The last total is empty: drop the mark before it. */
                    out[used - 1] = '\0';
                    return out;
                }
                previous = mark;
                item = p + 1;
                continue;
            }
            if (!mark && !out) return total;
            empty = 1;
            previous = mark;
            size_t bytes = strlen(total);
            if (bytes >= SIZE_MAX - used) fail("SUM result is too large");
            size_t required = used + bytes + 1;
            if (!out || required > capacity) {
                if (capacity < required)
                    capacity = required <= SIZE_MAX / 2 ? required * 2 : required;
                char *larger = allocate(capacity);
                if (used) memcpy(larger, out, used);
                out = larger;
            }
            memcpy(out + used, total, bytes);
            used += bytes;
            out[used++] = (char)mark;
            if (!mark) return out;
            total = "0";
        }
        item = p + 1;
    }
}

const char *jbc_sum(const char *source, const char *file, int line, int column)
{
    /* The lowest mark present sets the reduction level for the entire array. */
    unsigned level = 254;
    for (const unsigned char *p = (const unsigned char *)source; *p; ++p)
        if (*p >= 252 && *p < level) level = *p;

    return sum_elements(source, level, file, line, column);
}

const char *jbc_summation(const char *source, const char *file, int line, int column)
{
    return sum_elements(source, 254, file, line, column);
}

/* TAFC PB201214 starts FOR at 0 when its value is empty or text that is
   not a number (tests/tafc/for-empty-bounds.b, text-operands.b). */
const char *jbc_for_start(const char *value)
{
    struct decimal n;
    return parse_decimal(value, &n) ? value : "0";
}

int jbc_for_test(const char *value, const char *limit, const char *step,
                 const char *file, int line, int column)
{
    struct decimal n;
    /* TAFC PB201214 takes an empty or text value or bound as 0, and an
       empty step runs no iteration (tests/tafc/for-empty-bounds.b,
       text-operands.b). */
    if (!*step) return 0;
    if (!parse_decimal(value, &n)) value = "0";
    if (!parse_decimal(limit, &n)) limit = "0";
    if (!parse_decimal(step, &n))
        numeric_error(file, line, column, "FOR requires numeric bounds and step");
    /* Under prime a step whose whole part is 0 (0, 0.5, -0.25) runs no
       iteration and leaves the variable as it was, as in TAFC PB201214; a
       step of 1 or more keeps its fraction (tests/tafc/for-small-steps.b). */
    if (jbc_emulation_prime && strspn(n.whole, "0") >= n.digits) return 0;
    int cmp = jbc_compare(value, limit, jbc_precision);
    return n.sign < 0 ? cmp >= 0 : cmp <= 0;
}

/* A matrix element by its matrix_index offset: in a unit test, SIZE_MAX
   names none, and a spare that reads as '' stands for it. */
jbc_variable *jbc_element(jbc_variable *base, size_t index)
{
#ifdef JBC_UTF
    static jbc_variable outside;
    if (index == SIZE_MAX) {
        outside = (jbc_variable){"", 0, 0};
        return &outside;
    }
#endif
    return &base[index];
}

int jbc_callj(const char *class_name, const char *method, const char *argument,
              jbc_variable *result, const char *file, int line, int column)
{
    (void)class_name;
    (void)method;
    (void)argument;
    (void)result;
    numeric_error(file, line, column, "CALLJ requires a JVM backend");
    return 0;
}

jbc_variable select_lists[12];
/* SELECT TO 11 and the like: TAFC PB201214 compiles a list number past 10
   and cannot change the constant, so the list goes nowhere. */
jbc_variable jbc_constant_list;
jbc_variable jbc_record_id = {"", 0, 0};
jbc_variable jbc_record = {"", 0, 0};
jbc_variable jbc_filename = {"", 0, 0};
jbc_variable jbc_company_no = {"", 0, 0};
jbc_variable jbc_user_return_code = {"0", 0, 0};
jbc_variable jbc_application_id = {"", 0, 0};

void assign_value(jbc_variable *slot, const char *value)
{
    slot->value = value;
    slot->remove_offset = 0;
    slot->array_list = 0;
}

const char *jbc_getenv(const char *name, jbc_variable *out)
{
    const char *found = *name && !strchr(name, '=') ? getenv(name) : NULL;
    const char *value = found && *found ? strcpy(allocate(strlen(found)), found) : "";
    if (!out) return value;
    assign_value(out, value);
    return found ? "1" : "0";
}

#ifdef JBC_PUTENV
const char *jbc_putenv(const char *assignment)
{
    const char *equals = strchr(assignment, '=');
    if (!equals || equals == assignment) return "0";
    size_t length = (size_t)(equals - assignment);
    char *name = malloc(length + 1);
    if (!name) return "0";
    memcpy(name, assignment, length);
    name[length] = '\0';
    int status = setenv(name, equals + 1, 1);
    free(name);
    return status == 0 ? "1" : "0";
}
#endif

#ifdef JBC_CHDIR
#include <unistd.h>

const char *jbc_chdir(const char *path)
{
    return *path && chdir(path) == 0 ? "1" : "0";
}

const char *jbc_getcwd(jbc_variable *target)
{
    size_t size = 256;
    for (;;) {
        char *buffer = allocate(size);
        if (getcwd(buffer, size)) {
            assign_value(target, buffer);
            return "1";
        }
        if (errno != ERANGE || size > SIZE_MAX / 2) return "0";
        size *= 2;
    }
}
#endif

static struct jbc_slots *storages;

/* The elements of all storages, which pace collections (jbc_collect). */
static size_t storage_elements;

static struct jbc_slots *storage(size_t count, const char *name)
{
    if (name) {
        for (struct jbc_slots *s = storages; s; s = s->next)
            if (s->name && strcmp(name, s->name) == 0) return s;
#ifdef JBC_COMMON_SIZES
        /* Units may declare a block with fewer or more members, which they
           share by position (TAFC PB201214, tests/tafc/common-members.b). */
        size_t largest = jbc_common_size(name);
        if (largest > count) count = largest;
#endif
    }
    if (count > (SIZE_MAX - sizeof(struct jbc_slots)) / sizeof(jbc_variable))
        fail("storage too large");
    struct jbc_slots *s = calloc(1, sizeof *s + count * sizeof(jbc_variable));
    if (!s) fail("out of memory");
    s->count = count;
    s->name = name;
    s->next = storages;
    storages = s;
    storage_elements += count;
    /* Named storage is COMMON. Prime starts COMMON scalars and matrix
       elements at 0 (named_common and unnamed_common = zero in TAFC's
       Config_EMULATE; tests/tafc/common-*.b); jbase leaves them unassigned. */
    if (name && jbc_emulation_prime)
        for (size_t i = 0; i < count; ++i) s->values[i].value = "0";
    return s;
}

jbc_variable *jbc_storage(size_t count, const char *name)
{
    return storage(count, name)->values;
}

/* Unnamed COMMON is the block named "" and its matrices are keyed ":<member>". */
void jbc_clearcommon(void)
{
    for (struct jbc_slots *s = storages; s; s = s->next)
        if (s->name && (!*s->name || *s->name == ':'))
            for (size_t i = 0; i < s->count; ++i) assign_value(&s->values[i], "0");
}

int jbc_dimension(const char *text, const char *file, int line, int column)
{
    struct decimal n;
    /* Prime: a dimension of 0 or '' gives 10 elements, as TAFC PB201214
       does (tests/tafc/dim-zero.b); T24 code dimensions with COMMON
       counts such as V before they are set. */
    if (jbc_emulation_prime && (!*text || (parse_decimal(text, &n) && !n.digits && !n.places)))
        return 10;
    if (!parse_decimal(text, &n) || n.sign <= 0 || n.places || n.digits > 10)
        numeric_error(file, line, column, "expected a positive integer dimension");
    int64_t bound = integer(text, file, line, column);
    if (bound >= INT32_MAX) numeric_error(file, line, column, "dimensioned array is too large");
    return (int)bound;
}

#ifdef JBC_UTF
static void utf_matrix_moved(const jbc_variable *from, const struct jbc_slots *to);
#endif

/* A local matrix with new bounds: the first elements keep their values,
   and the rest start unassigned. */
static struct jbc_slots *resize_storage(struct jbc_slots *s, int rank, const int *bounds,
                                        size_t count)
{
    struct jbc_slots **link = &storages;
    while (*link != s) link = &(*link)->next;
    struct jbc_slots *grown = storage(count, NULL);
    storages = grown->next;
    grown->next = s->next;
    *link = grown;
    size_t kept = count < s->count ? count : s->count;
    memcpy(grown->values, s->values, kept * sizeof *s->values);
    grown->bounds = s->bounds;
    memcpy(grown->bounds, bounds, (size_t)rank * sizeof *bounds);
    grown->rank = rank;
    storage_elements -= s->count;
#ifdef JBC_UTF
    utf_matrix_moved(s->values, grown);
#endif
    free(s);
    return grown;
}

/* The slots with a zero subscript, element 0 among them, start out
   unassigned but read as '' without a warning, as TAFC PB201214 has it:
   UNASSIGNED(A(0)) is 1 after DIM, and A(0) + 1 is 1 with no NULL USED
   (tests/tafc/matread-excess.b, tests/snippets/assigned.b). */
static const char zero_slot_value[] = "";

int jbc_unassigned_value(const char *value)
{
    return !value || value == zero_slot_value;
}

static struct jbc_slots *zero_subscripts_empty(struct jbc_slots *s)
{
    for (size_t offset = 0; offset < s->count; ++offset) {
        if (s->values[offset].value) continue;
        size_t rest = offset;
        int zero = 0;
        for (int d = s->rank - 1; d >= 0 && !zero; --d) {
            size_t extent = (size_t)s->bounds[d] + 1;
            zero = rest % extent == 0;
            rest /= extent;
        }
        if (zero) s->values[offset].value = zero_slot_value;
    }
    return s;
}

static struct jbc_slots *matrix_storage(struct jbc_slots *previous, const char *key,
                                        int rank, const int *bounds, const char *mismatch,
                                        const char *file, int line, int column);

struct jbc_slots *jbc_matrix_storage(struct jbc_slots *previous, const char *key,
                                     int rank, const int *bounds, const char *mismatch,
                                     const char *file, int line, int column)
{
    return zero_subscripts_empty(matrix_storage(previous, key, rank, bounds, mismatch, file, line, column));
}

static struct jbc_slots *matrix_storage(struct jbc_slots *previous, const char *key,
                                        int rank, const int *bounds, const char *mismatch,
                                        const char *file, int line, int column)
{
    size_t count = 1;
    for (int i = 0; i < rank; ++i) {
        size_t extent = (size_t)bounds[i] + 1;
        if (count > INT32_MAX / extent)
            numeric_error(file, line, column, "dimensioned array is too large");
        count *= extent;
    }
    struct jbc_slots *s = previous ? previous : storage(count, key);
    size_t bytes = (size_t)rank * sizeof *bounds;
    if (!s->bounds) {
        s->bounds = malloc(bytes);
        if (!s->bounds) fail("out of memory");
        memcpy(s->bounds, bounds, bytes);
        s->rank = rank;
    } else if (s->rank != rank && !key && !mismatch) {
        /* A local DIM can change the number of dimensions too, keeping the
           elements in their linear order (TAFC PB201214,
           tests/tafc/matrix-shapes.b). */
        int *grown = realloc(s->bounds, bytes);
        if (!grown) fail("out of memory");
        s->bounds = grown;
        return resize_storage(s, rank, bounds, count);
    } else if (s->rank != rank) {
        if (!mismatch) mismatch = key ? "incompatible COMMON matrix dimensions"
                                      : "incompatible local matrix dimensions";
        numeric_error(file, line, column, mismatch);
    } else if (memcmp(s->bounds, bounds, bytes)) {
        /* TAFC PB201214 (tests/tafc/dim-again.b, common-dims.b): a COMMON
           matrix keeps the dimensions it was first given, and a local
           matrix's DIM, run again, resizes it and keeps the elements in
           their linear order. */
        if (key) return s;
        return resize_storage(s, rank, bounds, count);
    }
    return s;
}

void jbc_dimension_mat_parameter(jbc_matrix *matrix, struct jbc_slots **owned,
                                 int rank, const int *bounds, const char *file, int line, int column)
{
    if (!matrix->rank) {
        struct jbc_slots *s = jbc_matrix_storage(NULL, NULL, rank, bounds, NULL, file, line, column);
        *owned = s;
        *matrix = (jbc_matrix){s->values, s->bounds, s->rank, s->count};
    }
    /* Otherwise the caller's matrix keeps its dimensions, as in TAFC
       PB201214 (tests/tafc/mat-param-dim.b). */
}

void jbc_release(jbc_variable *slots)
{
    struct jbc_slots **link = &storages;
    while ((*link)->values != slots) link = &(*link)->next;
    struct jbc_slots *s = *link;
    *link = s->next;
    storage_elements -= s->count;
    free(s->bounds);
    free(s);
}

static void free_storages(void)
{
    while (storages) jbc_release(storages->values);
}

/* The values the matrices hold, as an open-addressing set of pointers, so
   that a collection checks each buffer once instead of scanning every
   element for each (T24 programs hold thousands of COMMON elements). */
struct value_set {
    const char **slots;
    size_t mask;
};

static size_t value_hash(const char *value)
{
    return (size_t)(((uintptr_t)value >> 4) * (uintptr_t)0x9E3779B97F4A7C15u);
}

static void value_set_add(struct value_set *set, const char *value)
{
    if (!value) return;
    size_t at = value_hash(value) & set->mask;
    while (set->slots[at] && set->slots[at] != value) at = (at + 1) & set->mask;
    set->slots[at] = value;
}

/* The values the storages hold and, from live, the frame's variables. */
static struct value_set storage_values(const char ***live)
{
    size_t count = 0;
    for (struct jbc_slots *s = storages; s; s = s->next) count += s->count;
    for (const char ***slot = live; *slot; ++slot) ++count;
    size_t capacity = 64;
    while (capacity < count * 2) capacity *= 2;
    struct value_set set = {calloc(capacity, sizeof *set.slots), capacity - 1};
    if (!set.slots) fail("out of memory");
    for (struct jbc_slots *s = storages; s; s = s->next)
        for (size_t i = 0; i < s->count; ++i) value_set_add(&set, s->values[i].value);
    for (const char ***slot = live; *slot; ++slot) value_set_add(&set, **slot);
    return set;
}

static int value_set_has(const struct value_set *set, const char *value)
{
    for (size_t at = value_hash(value) & set->mask; set->slots[at]; at = (at + 1) & set->mask)
        if (set->slots[at] == value) return 1;
    return 0;
}

/* set: the matrices' values, or NULL to scan them. */
static int held_in_storage(const char *value, const struct value_set *set)
{
    if (jbc_record_id.value == value || jbc_record.value == value || jbc_filename.value == value
        || jbc_company_no.value == value || jbc_user_return_code.value == value
        || jbc_application_id.value == value) return 1;
    for (size_t i = 0; i < sizeof select_lists / sizeof select_lists[0]; ++i)
        if (select_lists[i].value == value) return 1;
#ifdef JBC_UTF
    if (utf_holds(value)) return 1;
#endif
    if (set) return value_set_has(set, value);
    for (struct jbc_slots *s = storages; s; s = s->next)
        for (size_t i = 0; i < s->count; ++i)
            if (s->values[i].value == value) return 1;
    return 0;
}

void jbc_matrix_fill(jbc_variable *dest, size_t count, const char *value)
{
    for (size_t i = 0; i < count; ++i) assign_value(&dest[i], value);
}


/* Convert a zero-based ordinal among the one-based elements to a storage
   offset. Each dimension also has a zero subscript in jbcc's storage. */
static size_t matrix_element_offset(size_t ordinal, int rank, const int *bounds)
{
    size_t offset = 0, stride = 1;
    for (int d = rank - 1; d >= 0; --d) {
        size_t bound = (size_t)bounds[d];
        offset += (ordinal % bound + 1) * stride;
        ordinal /= bound;
        stride *= bound + 1;
    }
    return offset;
}

static size_t matrix_elements(int rank, const int *bounds)
{
    size_t total = 1;
    for (int d = 0; d < rank; ++d) total *= (size_t)bounds[d];
    return total;
}

/* MAT A = x: every element from 1 up, and '' for element 0 whatever x is,
   as TAFC PB201214 does (tests/tafc/matrix-element-zero-cleared.b); the
   other zero subscripts are left alone. */
void jbc_matrix_assign(jbc_variable *dest, int rank, const int *bounds, const char *value)
{
    size_t total = matrix_elements(rank, bounds);
    assign_value(&dest[0], "");
    for (size_t i = 0; i < total; ++i) assign_value(&dest[matrix_element_offset(i, rank, bounds)], value);
}

void jbc_matrix_copy(jbc_matrix dest, jbc_matrix src, const char *name,
                     const char *file, int line, int column)
{
    /* An unassigned element copies as unassigned, read as '' (TAFC
       PB201214, tests/tafc/unassigned-matrix.b). */
    (void)name, (void)file, (void)line, (void)column;
    /* Identical shapes also have matching zero-subscript slots. Vector
       copies are contiguous even when their extents differ. */
    if (dest.rank == src.rank && (src.rank == 1 ||
        !memcmp(dest.bounds, src.bounds, src.rank * sizeof *src.bounds))) {
        size_t count = dest.count < src.count ? dest.count : src.count;
        for (size_t i = 0; i < count; ++i) assign_value(&dest.values[i], src.values[i].value);
        return;
    }

    assign_value(&dest.values[0], src.values[0].value);
    size_t count = matrix_elements(src.rank, src.bounds);
    size_t capacity = matrix_elements(dest.rank, dest.bounds);
    for (size_t i = 0; i < count && i < capacity; ++i) {
        size_t from = matrix_element_offset(i, src.rank, src.bounds);
        size_t to = matrix_element_offset(i, dest.rank, dest.bounds);
        assign_value(&dest.values[to], src.values[from].value);
    }
}

static size_t matrix_position(const char *value, size_t fallback, size_t total,
                              const char *statement, const char *file, int line, int column)
{
    if (!value) return fallback;
    struct decimal n;
    if (!parse_decimal(value, &n) || n.places) {
        fprintf(stderr, "%s:%d:%d: %s requires integer positions\n", file, line, column, statement);
        jbc_terminate(EXIT_FAILURE);
    }
    int64_t pos = integer(value, file, line, column);
    if (pos == -1) return fallback;
    /* TAFC PB201214 reads a position past the last element as the last
       one, and a start of 0 as 1 (tests/tafc/matbuild-element-zero.b). */
    if (pos > 0 && (uint64_t)pos > total && total) return total;
    if (!pos && fallback == 1) return 1;
    if (pos < 1 || (uint64_t)pos > total) {
        fprintf(stderr, "%s:%d:%d: %s position out of bounds\n", file, line, column, statement);
        jbc_terminate(EXIT_FAILURE);
    }
    return (size_t)pos;
}

static const char *matbuild(const jbc_variable *src, int rank, const int *bounds,
                         const char *start, const char *end, const char *delimiter,
                         const char *name, int trim, const char *file, int line, int column)
{
    (void)name; /* unassigned elements are '' (tests/tafc/unassigned-matrix.b) */
    size_t total = matrix_elements(rank, bounds);
    size_t first = matrix_position(start, 1, total, "MATBUILD", file, line, column);
    size_t last = matrix_position(end, total, total, "MATBUILD", file, line, column);
    /* The statement leaves its variable alone when the start is past the
       end (TAFC PB201214, tests/tafc/matbuild-element-zero.b). */
    if (trim && first > last) return NULL;
    /* Under prime, element 0 holds what MATREAD or MATPARSE left over, and
       the statement puts it after the elements it was asked for, whatever
       the range: MATBUILD R FROM M, 1, 2 gives M(1), M(2) and M(0). */
    const char *zero = trim && jbc_emulation_prime ? src[0].value : NULL;
    if (zero && !*zero) zero = NULL;
    /* An empty delimiter is a field mark. */
    char mark = *delimiter ? *delimiter : (char)254;
    size_t length = last - first + (zero ? 1 + strlen(zero) : 0);
    for (size_t i = first; i <= last; ++i) {
        const char *value = src[matrix_element_offset(i - 1, rank, bounds)].value;
        if (!value) value = ""; /* as '' (tests/tafc/unassigned-matrix.b) */
        size_t bytes = strlen(value);
        if (bytes > SIZE_MAX - length) fail("MATBUILD result is too large");
        length += bytes;
    }
    char *out = allocate(length);
    char *write = out;
    for (size_t i = first; i <= last; ++i) {
        if (i != first) *write++ = mark;
        const char *value = src[matrix_element_offset(i - 1, rank, bounds)].value;
        if (!value) value = "";
        size_t bytes = strlen(value);
        memcpy(write, value, bytes);
        write += bytes;
    }
    if (zero) {
        *write++ = mark;
        size_t bytes = strlen(zero);
        memcpy(write, zero, bytes);
        write += bytes;
    }
    /* TAFC PB201214 drops the delimiters the text ends with, so trailing
       empty elements are left out with or without an end position, and so
       is a last element that is the delimiter itself
       (tests/tafc/matbuild-trailing.b, matrix-element-zero-cleared.b). */
    while (trim && write > out && write[-1] == mark) --write;
    *write = '\0';
    return out;
}

/* The MATBUILD statement; the runtime's own records keep every field. */
const char *jbc_matbuild(const jbc_variable *src, int rank, const int *bounds,
                         const char *start, const char *end, const char *delimiter,
                         const char *name, const char *file, int line, int column)
{
    return matbuild(src, rank, bounds, start, end, delimiter, name, 1, file, line, column);
}

static int64_t index_value(const char *text);

static size_t matrix_index(int rank, const int *bounds, int count, const char **indices,
                           int reading, const char *file, int line, int column)
{
    /* TAFC PB201214 takes subscripts a MAT parameter's matrix lacks as 1:
       X(2) of a caller's A(3,2) is A(2,1) (tests/tafc/mat-param-rank.b). */
    if (rank < count)
        numeric_error(file, line, column, "wrong number of matrix subscripts");
    size_t offset = 0;
    for (int i = 0; i < rank; ++i) {
        /* TAFC: '' and text that is not a number are 0, and a fraction
           truncates (tests/tafc/array-index-conversion.b,
           matrix-text-subscript.b). */
        int64_t v = i < count ? index_value(indices[i]) : 1;
        /* TAFC reads a negative subscript as 1 (T24 code reads R.NEW(V-9)
           before V is set) and stops when one is assigned
           (tests/tafc/array-index-conversion.b). */
        if (v < 0 && reading) v = 1;
#ifdef JBC_UTF
        /* In a unit test, one assigned goes to element 0 (inferred: R19
           tests pass whose targets assign R.NEW(V-9) with V unset, as
           STORE.OVERRIDE does, so TAFJ doesn't stop there). */
        if (v < 0) v = 0;
#endif
        if (v < 0 || v > INT32_MAX) {
            char message[96];
            snprintf(message, sizeof message, "invalid matrix subscript '%.40s'", indices[i]);
            numeric_error(file, line, column, message);
        }
#ifdef JBC_UTF
        /* In a unit test, a subscript past the bounds names no element
           (jbc_element): a read gives '' and an assignment is lost
           (inferred: R19 tests pass whose targets go past T's or R.NEW's
           bounds, so TAFJ doesn't stop there). */
        if (v > bounds[i]) return SIZE_MAX;
#endif
        if (v > bounds[i])
            tafc_runtime_error("ARRAY_SUBS", "Array subscript out of range", NULL, file, line, column);
        offset = offset * ((size_t)bounds[i] + 1) + (size_t)v;
    }
    return offset;
}

size_t jbc_matrix_index(int rank, const int *bounds, int count, const char **indices,
                        const char *file, int line, int column)
{
    return matrix_index(rank, bounds, count, indices, 0, file, line, column);
}

size_t jbc_matrix_read_index(int rank, const int *bounds, int count, const char **indices,
                             const char *file, int line, int column)
{
    return matrix_index(rank, bounds, count, indices, 1, file, line, column);
}

/* Keep live values and leave allocations made by calling bodies alone. */
void jbc_collect(struct jbc_buffer *mark, const char ***live)
{
    /* A collection checks each pending buffer against the values the
       storages hold. With many elements (T24 programs hold thousands in
       COMMON), it waits for a buffer per eight elements and then hashes
       the values once, so that its cost per buffer stays constant; a few
       elements are scanned at once. Freeing a buffer can close a
       sequential file, so those programs collect at once. */
    if (!sequential_opened && allocated_buffers - collected_at < storage_elements / 8) return;
    collected_at = allocated_buffers;
    struct value_set set = {NULL, 0};
    if (storage_elements >= 256) set = storage_values(live);
    struct jbc_buffer **link = &buffers;
    while (*link != mark) {
        struct jbc_buffer *buffer = *link;
        int is_live = 0;
        if (set.slots) {
            is_live = value_set_has(&set, buffer->text);
        } else {
            const char ***slot = live;
            while (*slot && **slot != buffer->text) ++slot;
            is_live = *slot != NULL;
        }
        if (is_live || buffer->text == jbc_input_prompt ||
            held_in_storage(buffer->text, set.slots ? &set : NULL)) {
            link = &buffer->next;
        } else {
            *link = buffer->next;
#ifdef JBC_SEQUENTIAL
            release_sequential(buffer->text);
#endif
            forget_buffer(buffer);
            free(buffer);
        }
    }
    free(set.slots);
}

/* Locate a component at this level, recurse within its byte range, then
   splice the replacement back into the enclosing value. */
static const char *array_part(const char *s, size_t len, const int64_t *index,
                              int count, int level, const char *replacement, int inserting)
{
    if (level == count) {
        if (replacement) return replacement;
        char *out = allocate(len);
        memcpy(out, s, len);
        return finish_bytes(out, len);
    }
    unsigned char mark = (unsigned char)(254 - level);
    size_t begin = 0, end = 0, padding = 0;
    int64_t target = index[level];
    if (target == -1 && replacement) {
        begin = end = len;
        padding = len != 0;
    } else {
        if (target < 1) return "";
        for (int64_t n = 1; n < target; ++n) {
            const char *next = memchr(s + begin, mark, len - begin);
            if (!next) {
                if (!replacement) return "";
                if ((uintmax_t)(target - n) > SIZE_MAX) fail("dynamic array is too large");
                padding = (size_t)(target - n);
                begin = len;
                break;
            }
            begin = (size_t)(next - s) + 1;
        }
        const char *next = memchr(s + begin, mark, len - begin);
        end = next ? (size_t)(next - s) : len;
    }
    const char *part;
    if (inserting && level + 1 == count && len && target > 0 && !padding) {
        /* Keep the existing component (including an empty one) after the insertion. */
        part = jbc_concat(replacement, (const char[]){(char)mark, 0});
        end = begin;
    } else {
        part = array_part(s + begin, end - begin, index, count, level + 1, replacement, inserting);
    }
    if (!replacement) return part;
    size_t bytes = jbc_size(part), kept = len - (end - begin);
    if (padding > SIZE_MAX - kept || bytes > SIZE_MAX - kept - padding)
        fail("dynamic array is too large");
    char *out = allocate(kept + padding + bytes);
    memcpy(out, s, begin);
    memset(out + begin, mark, padding);
    memcpy(out + begin + padding, part, bytes);
    memcpy(out + begin + padding + bytes, s + end, len - end);
    return finish_bytes(out, kept + padding + bytes);
}

/* A dynamic-array index or matrix subscript as TAFC PB201214 takes it
   (tests/tafc/array-index-conversion.b): blanks around a number are
   skipped, a fraction is truncated, and text that is not a number is 0. */
static int64_t index_value(const char *text)
{
    struct decimal n;
    const char *trimmed = trim_blanks(text);
    if (!*trimmed || !parse_decimal(trimmed, &n)) return 0;
    position_rounding(text, &n);
    return whole_number(n);
}

/* Updates TAFC PB201214 makes its own way (tests/tafc/replace-positions.b):
   - <f,0,s> with s not 0 reads the field as subvalues alone, value marks
     and all: <1,0,1> of a]b is all of a]b, and <f,0,-1> adds a subvalue
     at the end of the field;
   - <0,v,s> builds the element as in an empty field 1 and puts it before
     the array with no mark: <0,3,2> = N of a is ]]\Na.
   NULL when neither applies. */
static const char *special_update(const char *s, const int64_t *index, int count,
                                  const char *replacement)
{
    if (index[0] == 0) {
        int64_t inner[3] = {1, count > 1 ? index[1] : 0, count > 2 ? index[2] : 0};
        int depth = count;
        while (depth > 1 && inner[depth - 1] == 0) --depth;
        for (int i = 1; i < depth; ++i)
            if (inner[i] == 0) inner[i] = 1;
        if (depth > 1 && inner[1] < 0) inner[1] = -1;
        if (depth > 2 && inner[2] < 0) inner[2] = -1;
        return jbc_concat(array_part("", 0, inner, depth, 0, replacement, 0), s);
    }
    if (count == 3 && index[1] == 0 && index[2] != 0 && index[0] != 0) {
        size_t len = jbc_size(s);
        int64_t field[1] = {index[0]};
        const char *text = array_part(s, len, field, 1, 0, NULL, 0);
        int64_t sub[3] = {0, 0, index[2] < 0 ? -1 : index[2]};
        const char *updated = array_part(text, jbc_size(text), sub, 3, 2, replacement, 0);
        return array_part(s, len, field, 1, 0, updated, 0);
    }
    return NULL;
}

const char *jbc_array(const char *s, const char **indices, int count, const char *replacement)
{
    if (replacement) {
        int64_t raw[3];
        for (int i = 0; i < count; ++i) {
            raw[i] = index_value(indices[i]);
            if (raw[i] == INT64_MIN || raw[i] == INT64_MAX) raw[i] = 0;
            if (raw[i] < -1) raw[i] = -1;
        }
        const char *special = raw[0] >= 0 ? special_update(s, raw, count, replacement) : NULL;
        if (special) return special;
    }
    int64_t index[3];
    for (int i = 0; i < count; ++i) {
        int64_t n = index_value(indices[i]);
        /* TAFC appends at any negative position (tests/tafc/negative-array-index.b)
           and reads '' at one, as at -1: X<3, -2> is '' (tests/tafc/
           negative-positions.b). */
        if (n < -1) n = -1;
        if (n == 0) {
            /* TAFC: a leading 0 reads '' and, assigned, prepends the value
               without a delimiter; a later 0 means the whole element
               before it, as X<2,0> is X<2>. Assigned with a position after
               it, the 0 is 1: X<1,0,1> = v is X<1,1,1> = v (TAFC PB201214,
               tests/tafc/zero-positions.b). */
            int later = 0;
            for (int j = i + 1; j < count; ++j) later |= index_value(indices[j]) != 0;
            if (i > 0 && replacement && later) {
                index[i] = 1;
                continue;
            }
            if (i > 0) {
                count = i;
                break;
            }
            if (!replacement) return "";
            return jbc_concat(replacement, s);
        }
        index[i] = n;
    }
    return array_part(s, jbc_size(s), index, count, 0, replacement, 0);
}

const char *jbc_extract(const char *text, const char **indices, int count,
                        const char *file, int line, int column)
{
    (void)file, (void)line, (void)column;
    int depth = 1;
    int64_t index[3];
    for (int i = 0; i < count; ++i) {
        struct decimal number;
        /* Text as a position selects nothing (TAFC PB201214,
           tests/tafc/fuzz-batch-1.b); '' is 0, so EXTRACT(R, 2, '') is
           R<2> (tests/tafc/extract-empty-positions.b). */
        const char *position_text = trim_blanks(indices[i]);
        if (!*position_text) position_text = "0";
        if (!parse_decimal(position_text, &number)) return "";
        position_rounding(indices[i], &number);
        /* A position rounds at the PRECISION, then truncates: under
           PRECISION 0 EXTRACT(R, 1.5) is R<2>, as R<1.5> is
           (tests/tafc/precision-positions.b). Oversized positions select a
           component past the end of the array. */
        int64_t position = whole_number(number);
        /* A 0 after the field selects the element before it, whatever
           follows: EXTRACT(R, 2, 0, 1) is R<2> (TAFC PB201214,
           tests/tafc/zero-positions.b). */
        if (i > 0 && !position) break;
        if (position) depth = i + 1;
        index[i] = position > 0 ? position : 0;
    }
    return array_part(text, jbc_size(text), index, depth, 0, NULL, 0);
}

const char *jbc_read(jbc_variable *slot, const char *name, const char *file, int line, int column)
{
    /* An unassigned read warns, assigns '' and continues, as in TAFC
       PB201214, where ASSIGNED is then 1 (tests/tafc/unassigned-continues.b). */
    if (!slot->value) {
        fprintf(stderr, "%s:%d:%d: warning: unassigned variable '%s' -- NULL USED\n", file,
                line, column, name);
        assign_value(slot, "");
    }
    /* A zero subscript reads as '' and stays unassigned (zero_slot_value). */
    return slot->value;
}

static const char *delete_component(const char *text, const char **indices, int count,
                                    int omit_trailing_zeros, const char *file, int line, int column)
{
    (void)file;
    (void)line;
    (void)column;
    int depth = omit_trailing_zeros ? 1 : count;
    uintmax_t position[3];
    for (int i = 0; i < count; ++i) {
        struct decimal number;
        /* Text that is not a number, such as '', is position 0, which
           deletes nothing, as in TAFC PB201214 (tests/tafc/text-operands.b). */
        if (!parse_decimal(indices[i], &number)) parse_decimal("0", &number);
        /* A position is the number rounded at the PRECISION and truncated:
           under PRECISION 0 DELETE(R, 1.5) is DELETE(R, 2), and '.5' is 0
           (tests/tafc/replace-positions.b). */
        /* Past 64 bits a position is 0, as for REPLACE and INSERT. */
        position_rounding(indices[i], &number);
        int64_t rounded = number.digits > 18 ? 0 : whole_number(number);
        if (!rounded) number.sign = 0;
        /* A 0 after the field deletes the element before it: DELETE(R, 1,
           0, 1) deletes field 1 (TAFC PB201214, tests/tafc/zero-positions.b). */
        if (omit_trailing_zeros && i > 0 && !number.sign) break;
        if (omit_trailing_zeros && number.sign) depth = i + 1;
        /* An oversized position lies beyond the end of any stored array. */
        position[i] = number.sign > 0 ? (number.digits > 18 ? strtoumax(number.whole, NULL, 10)
                                                             : (uintmax_t)rounded) : 0;
    }

    size_t length = jbc_size(text);
    const char *begin = text, *end = text + length;
    for (int i = 0; i < depth; ++i) {
        int mark = 254 - i;
        if (!position[i]) return text;
        for (uintmax_t n = 1; n < position[i]; ++n) {
            const char *next = memchr(begin, mark, (size_t)(end - begin));
            if (!next) return text;
            begin = next + 1;
        }
        const char *next = memchr(begin, mark, (size_t)(end - begin));
        if (next) end = next;
        if (i == depth - 1) {
            /* Remove the following delimiter, or the preceding one at the end. */
            if (next) ++end;
            else if (position[i] > 1) --begin;
        }
    }
    char *out = allocate(length - (size_t)(end - begin));
    size_t prefix = (size_t)(begin - text);
    memcpy(out, text, prefix);
    memcpy(out + prefix, end, (size_t)(text + length - end));
    return finish_bytes(out, length - (size_t)(end - begin));
}

const char *jbc_delete(const char *text, const char **indices, int count,
                       const char *file, int line, int column)
{
    return delete_component(text, indices, count, 1, file, line, column);
}

void jbc_del(jbc_variable *slot, const char **indices, int count, const char *name,
             const char *file, int line, int column)
{
    const char *text = jbc_read(slot, name, file, line, column);
    /* As DELETE: trailing zero positions select the enclosing level, so
       DEL A<2,0,0> deletes field 2 (TAFC PB201214,
       tests/tafc/dynamic-array-edits.b). */
    const char *result = delete_component(text, indices, count, 1, file, line, column);
    /* DEL rewinds REMOVE even when it deletes nothing (TAFC PB201214,
       tests/tafc/zero-positions.b). */
    assign_value(slot, result);
}

static const char *size_value(uintmax_t n)
{
    char *out = allocate(3 * sizeof(n));
    snprintf(out, 3 * sizeof(n) + 1, "%" PRIuMAX, n);
    return out;
}

#ifdef JBC_CALLONEXIT
/* CALLONEXIT as TAFC PB201214 runs it (tests/tafc/callonexit*.b): the
   result is the number of names registered so far, a name registers once,
   and a name that no linked subroutine with one parameter has is counted
   and passed over at the end. The subroutine receives the whole text that
   registered it, its name first. */
struct exit_registration {
    struct exit_registration *next;
    jbc_exit_callback callback;
    size_t name_length;
    char request[];
};

static struct exit_registration *exit_callbacks;
static struct exit_registration **exit_callbacks_tail = &exit_callbacks;
static size_t exit_callback_count;
static int running_exit_callbacks;

const char *jbc_callonexit(const char *request)
{
    const char *mark = strchr(request, 253);
    size_t name_length = mark ? (size_t)(mark - request) : strlen(request);
    if (!name_length) return size_value(exit_callback_count);
    for (struct exit_registration *entry = exit_callbacks; entry; entry = entry->next)
        if (entry->name_length == name_length && !memcmp(entry->request, request, name_length))
            return size_value(exit_callback_count);

    size_t length = strlen(request);
    if (length >= SIZE_MAX - sizeof(struct exit_registration)) fail("out of memory");
    struct exit_registration *entry = malloc(sizeof *entry + length + 1);
    if (!entry) fail("out of memory");
    entry->next = NULL;
    entry->callback = jbc_find_exit_callback(request, name_length);
    entry->name_length = name_length;
    memcpy(entry->request, request, length + 1);
    *exit_callbacks_tail = entry;
    exit_callbacks_tail = &entry->next;
    return size_value(++exit_callback_count);
}

void jbc_run_exit_callbacks(void)
{
    if (running_exit_callbacks) return;
    running_exit_callbacks = 1;
    /* Names registered from here on are counted afresh and not called. */
    struct exit_registration *entry = exit_callbacks;
    exit_callbacks = NULL;
    exit_callbacks_tail = &exit_callbacks;
    exit_callback_count = 0;
    while (entry) {
        struct exit_registration *next = entry->next;
        jbc_exit_callback callback = entry->callback;
        /* The subroutine can retain this value in COMMON or a file. */
        const char *argument = strcpy(allocate(strlen(entry->request)), entry->request);
        free(entry);
        entry = next;
        if (!callback) continue;
        jbc_variable arg = {.value = argument};
        callback(&arg);
    }
}
#endif

#if (defined(JBC_SESSION) && !defined(__wasi__)) || defined(JBC_SEQUENTIAL)
#include <unistd.h>

static const char *working_directory(void)
{
    size_t length = 256;
    for (;;) {
        char *cwd = allocate(length);
        if (getcwd(cwd, length)) return cwd;
        if (errno != ERANGE || length > SIZE_MAX / 2) return NULL;
        length *= 2;
    }
}
#endif

#ifdef JBC_SESSION
#ifndef __wasi__
#include <pwd.h>
#endif

static uintmax_t port_number;
static int invalid_port_number;
static const char *login_override;
static const char *account_override;
static const char *paragraph_sentence;
static char user_root[64];

#ifdef JBC_USERSTATS
static time_t session_started;
static size_t record_open_count, record_read_count, record_write_count;
static size_t record_delete_count, record_clear_count;
static size_t command_count, input_count;
#endif

static const char *session_environment(const char *name)
{
    const char *value = getenv(name);
    return value && *value ? strcpy(allocate(strlen(value)), value) : NULL;
}

static uintmax_t session_process_id(void)
{
#ifdef __wasi__
    return 0;
#else
    return (uintmax_t)getpid();
#endif
}

void jbc_init_session(void)
{
#ifdef JBC_USERSTATS
    session_started = time(NULL);
#endif
    login_override = session_environment("JBCLOGNAME");
    account_override = login_override;
    if (!login_override) login_override = session_environment("JBASICLOGNAME");
    if (!account_override) account_override = session_environment("LOGNAME");
    paragraph_sentence = session_environment("JBCC_PARASENTENCE");

    const char *value = getenv("JBCPORTNO");
    if (!value || !*value) {
        port_number = session_process_id();
        return;
    }
    char *end;
    errno = 0;
    port_number = strtoumax(value, &end, 10);
    invalid_port_number = errno || *end || *value < '0' || *value > '9';
}

const char *jbc_para_sentence(void)
{
    return paragraph_sentence ? paragraph_sentence : jbc_command_line;
}

const char *jbc_port_number(const char *file, int line, int column)
{
    if (invalid_port_number)
        numeric_error(file, line, column, "JBCPORTNO requires a single nonnegative decimal port number");
    return size_value(port_number);
}

const char *jbc_login_name(void)
{
    if (login_override) return login_override;
#ifdef __wasi__
    return "";
#else
    const struct passwd *user = getpwuid(getuid());
    if (!user || !user->pw_name) return "";
    return strcpy(allocate(strlen(user->pw_name)), user->pw_name);
#endif
}

const char *jbc_account_name(void)
{
    return account_override ? account_override : jbc_login_name();
}

const char *jbc_account_path(const char *file, int line, int column)
{
#ifdef __wasi__
    (void)file;
    (void)line;
    (void)column;
    return "/";
#else
    const char *path = working_directory();
    if (!path) numeric_error(file, line, column, "cannot resolve @PATH");
    return path;
#endif
}

/* @UID: the user id of the process; 0 where the host has none. */
const char *jbc_uid(void)
{
#if defined(__wasi__) || defined(_WIN32)
    return "0";
#else
    return size_value((uintmax_t)getuid());
#endif
}

const char *jbc_process_id(void)
{
    return size_value(session_process_id());
}

const char *jbc_terminal_type(void)
{
    const char *type = session_environment("TERM");
    return type ? type : "";
}

const char *jbc_terminal_name(void)
{
#ifdef __wasi__
    return "phantom";
#else
    /* Without a terminal, TAFC PB201214 gives '' (tests/tafc/at-tty.b). A
       unit test gives 'phantom', which T24 tests for a background job, as
       its tests run (TUT.md). */
    const char *terminal = ttyname(STDIN_FILENO);
#ifdef JBC_UTF
    const char *none = "phantom";
#else
    const char *none = "";
#endif
    return terminal ? strcpy(allocate(strlen(terminal)), terminal) : none;
#endif
}

const char *jbc_user_root(void)
{
    return strcpy(allocate(strlen(user_root)), user_root);
}

void jbc_set_user_root(const char *value, const char *file, int line, int column)
{
    size_t length = strlen(value);
    if (length >= sizeof user_root)
        numeric_error(file, line, column, "@USER.ROOT accepts at most 63 bytes");
    memcpy(user_root, value, length + 1);
}

#ifdef JBC_USERSTATS
const char *jbc_userstats(const char *file, int line, int column)
{
    enum { USERSTATS_ATTRIBUTES = 52 };
    jbc_variable attrs[USERSTATS_ATTRIBUTES + 1] = {{0}};
    for (int i = 1; i <= USERSTATS_ATTRIBUTES; ++i) attrs[i].value = "";
    attrs[1].value = jbc_port_number(file, line, column);
    attrs[2].value = "1";
    if (session_started != (time_t)-1)
        attrs[3].value = size_value((uintmax_t)session_started);
    attrs[4].value = jbc_process_id();
    attrs[5].value = jbc_account_name();
    attrs[6].value = jbc_login_name();
    attrs[8].value = jbc_terminal_type();
    attrs[10].value = jbc_terminal_name();
    attrs[18].value = size_value(record_open_count);
    attrs[19].value = size_value(record_read_count);
    attrs[20].value = size_value(record_write_count);
    attrs[21].value = size_value(record_delete_count);
    attrs[22].value = size_value(record_clear_count);
    attrs[23].value = size_value(command_count);
    attrs[24].value = size_value(input_count);
    attrs[28].value = user_root;
    attrs[41].value = jbc_command_line;
    attrs[42].value = size_value((size_t)line);
    attrs[43].value = file;
    const int bounds[] = {USERSTATS_ATTRIBUTES};
    return matbuild(attrs, 1, bounds, NULL, NULL, "\376", "@USERSTATS", 0, file, line, column);
}
#endif
#endif

#ifdef JBC_USERSTATS
static void count_userstat(size_t *counter)
{
    if (*counter < SIZE_MAX) ++*counter;
}
#else
#define count_userstat(counter) ((void)0)
#endif

static size_t last_matrix_load;

const char *jbc_inmat(int rank, const int *bounds)
{
    if (!rank) return size_value(last_matrix_load);
    const size_t width = 3 * sizeof(int) + 1;
    char *out = allocate((size_t)rank * width), *write = out;
    for (int i = 0; i < rank; ++i) {
        if (i) *write++ = (char)253;
        write += snprintf(write, width, "%d", bounds[i]);
    }
    return out;
}


static int last_file_status;
static size_t blocked_record_locks;

struct assigned_key {
    struct assigned_key *next;
    const char *key, *value;
};
static struct assigned_key *assigned_keys;

void jbc_assign_system(const char *value, const char *key, const char *file, int line, int column)
{
    if (!jbc_compare(key, "1036", -1)) {
        if (jbc_compare(value, "0", -1))
            numeric_error(file, line, column, "SYSTEM(1036) can only be reset to zero");
        blocked_record_locks = 0;
        return;
    }
    /* Other keys keep the value, which SYSTEM() then returns, as TAFC
       PB201214 does for SYSTEM(2021); T24 assigns 1039 and 2021. */
    for (struct assigned_key *a = assigned_keys; a; a = a->next)
        if (!jbc_compare(a->key, key, -1)) {
            a->value = value;
            return;
        }
    struct assigned_key *a = malloc(sizeof *a);
    if (!a) fail("out of memory");
    *a = (struct assigned_key){assigned_keys, key, value};
    assigned_keys = a;
    (void)file, (void)line, (void)column;
}

#if defined(JBC_SESSION) && defined(JBC_TERMINAL)
static const char *assigned_system_key(const char *key)
{
    for (struct assigned_key *a = assigned_keys; a; a = a->next)
        if (!jbc_compare(a->key, key, -1)) return a->value;
    return NULL;
}
#endif

/* What a failed sequential or OS statement gives its SETTING variable
   when that is not its status: -1 for the status, -2 to leave it alone. */
static int seq_setting = -1;

int file_result(int status)
{
    last_file_status = status;
    seq_setting = -1;
    return status;
}

#ifdef JBC_SEQUENTIAL
/* A sequential or OS statement that failed as TAFC PB201214 reports it:
   `setting` for the SETTING variable and `system` for STATUS(), which is
   often the system's error number (tests/tafc/sequential-status.b). The
   status picks the arm. */
static int seq_failed(int status, int setting, int system)
{
    last_file_status = system;
    seq_setting = setting;
    return status;
}

/* The status of a statement that leaves STATUS() as it was. */
static int keep_file_status(int status)
{
    seq_setting = -1;
    return status;
}
#endif

/* A read of a missing record takes ELSE with 128 in its SETTING variable,
   and leaves STATUS() 0 (TAFC PB201214, tests/tafc/select-lists.b). */
static int record_missing(void)
{
    last_file_status = 0;
    return 128;
}

/* A file statement given a variable that holds no open file takes ON
   ERROR with 32768 in its SETTING variable and STATUS() -1 (TAFC PB201214,
   tests/tafc/not-a-file.b). */
static int not_a_file(jbc_variable *setting)
{
    if (setting) assign_value(setting, "32768");
    last_file_status = -1;
    return 32768;
}

/* A file statement without ON ERROR failed: NOT_FILE_VAR when the variable
   held no file, or jbcc's report of the failure. */
void jbc_file_failed(const char *variable, const char *message, const char *file, int line,
                     int column)
{
    if (last_file_status == -1)
        tafc_runtime_error("NOT_FILE_VAR", "Variable is not an opened file descriptor", variable,
                           file, line, column);
    if (!strcmp(message, "OSWRITE failed") && last_file_status > 0 && last_file_status < 128) {
        /* TAFC PB201214 reports the system's error number and enters its
           debugger (tests/tafc/os-files.b). */
        const char *source = strrchr(file, '/');
        printf(" ** Error [ WRITE_ERROR ] **\nWRITE operation failed , error number %d  on file\n"
               "Line %5d , Source %s\nPress C to continue\n",
               last_file_status, line, source ? source + 1 : file);
        fflush(stdout);
        fprintf(stderr, "%s:%d:%d: %s\n", file, line, column, message);
        jbc_terminate(99);
    }
    numeric_error(file, line, column, message);
}

/* A read without ON ERROR stops only when the variable held no file. */
void jbc_check_file(const char *variable, const char *message, const char *file, int line,
                    int column)
{
#ifdef JBC_UTF
    /* In a unit test, a read of a file the target never opened (its OPF
       stubbed) takes ELSE, as it did before the statement learned to stop
       (TUT.md). */
    (void)variable, (void)message, (void)file, (void)line, (void)column;
#else
    if (last_file_status == -1) jbc_file_failed(variable, message, file, line, column);
#endif
}

int file_succeeded(int status)
{
    return file_result(status) == 0;
}

static const char *file_status_value(int status)
{
    if (status == -1) return "-1";
    return status == JBC_LOCKED ? "-2" : size_value((size_t)status);
}

const char *jbc_status(void)
{
    return file_status_value(last_file_status);
}

static int last_system_error;

static void tape_no_media(const char *channel, const char *statement,
                          const char *file, int line, int column)
{
    struct decimal n;
    if (!parse_decimal(channel, &n) || n.places || n.sign < 0 || n.digits > 1)
        numeric_error(file, line, column,
                      jbc_concat(statement, " channel must be an integer from 0 to 9"));

    /* The runtime has no attached tape media. */
    last_system_error = 1;
}

int jbc_rewind(const char *channel, const char *file, int line, int column)
{
    tape_no_media(channel, "REWIND", file, line, column);
    return 0;
}

int jbc_readt(jbc_variable *out, const char *channel, const char *file, int line, int column)
{
    tape_no_media(channel, "READT", file, line, column);
    assign_value(out, "");
    return 0;
}

int jbc_writet(const char *record, const char *channel, const char *file, int line, int column)
{
    (void)record;
    tape_no_media(channel, "WRITET", file, line, column);
    return 0;
}

int jbc_weof(const char *channel, const char *file, int line, int column)
{
    tape_no_media(channel, "WEOF", file, line, column);
    return 0;
}

static int last_command_code;

const char *jbc_system_return_code(void)
{
    return size_value(last_command_code);
}

static const char *take_field(const char **field, unsigned char delimiter)
{
    if (!*field) return "";
    const char *start = *field;
    const char *next = delimiter ? strchr(start, delimiter) : NULL;
    size_t bytes = next ? (size_t)(next - start) : strlen(start);
    char *copy = allocate(bytes);
    memcpy(copy, start, bytes);
    copy[bytes] = '\0';
    *field = next ? next + 1 : NULL;
    return copy;
}

void jbc_matparse(jbc_variable *dest, int rank, const int *bounds,
                  const char *start, const char *end, const char *source,
                  const char *delimiter, jbc_variable *setting,
                  const char *file, int line, int column)
{
    size_t total = matrix_elements(rank, bounds);
    size_t first = matrix_position(start, 1, total, "MATPARSE", file, line, column);
    size_t last = matrix_position(end, total, total, "MATPARSE", file, line, column);
    size_t assigned = 0;
    /* A start past the end changes nothing, SETTING included (TAFC
       PB201214, tests/tafc/matbuild-element-zero.b). */
    if (first > last) return;
    /* TAFC PB201214 (tests/tafc/emulation-rules-*.b): one trailing delimiter
       ends the record without an empty field after it, an empty delimiter
       splits the record into bytes, and SETTING is 0 when fields are left
       over. The rest goes into element 0 under prime and is joined to the
       last element under jbase. */
    size_t length = strlen(source);
    if (length && *delimiter && source[length - 1] == *delimiter) {
        char *copy = allocate(length - 1);
        memcpy(copy, source, length - 1);
        copy[length - 1] = '\0';
        source = copy;
    }
    const char *field = length ? source : NULL;
    for (size_t i = first; i <= last; ++i) {
        if (field) ++assigned;
        const char *value;
        if (*delimiter || !field) value = take_field(&field, (unsigned char)*delimiter);
        else {
            char *byte = allocate(1);
            byte[0] = *field;
            byte[1] = '\0';
            value = byte;
            field = field[1] ? field + 1 : NULL;
        }
        assign_value(&dest[matrix_element_offset(i - 1, rank, bounds)], value);
    }
    if (first <= last) {
        /* The unparsed suffix can point inside a temporary collected after this statement. */
        const char *rest = field && *field ? strcpy(allocate(strlen(field)), field) : "";
        if (field && !jbc_emulation_prime) {
            jbc_variable *target = &dest[matrix_element_offset(last - 1, rank, bounds)];
            char mark[2] = {*delimiter ? *delimiter : '\0', '\0'};
            assign_value(target, jbc_concat(jbc_concat(target->value, mark), rest));
            rest = "";
        }
        assign_value(&dest[0], rest);
    }
    if (field) assigned = 0;
    last_matrix_load = assigned;
    if (setting) assign_value(setting, size_value(assigned));
}

const char *jbc_remove(jbc_variable *out, jbc_variable *source, jbc_variable *setting,
                const char *name, const char *file, int line, int column)
{
    const char *text = jbc_read(source, name, file, line, column);
    const char *code = "0", *result = "";
    if (source->remove_offset != SIZE_MAX) {
        const char *start = text + source->remove_offset, *limit = text + jbc_size(text);
        const char *end = start;
        while (end < limit && (unsigned char)*end < 249) ++end;
        size_t length = (size_t)(end - start);
        char *part = allocate(length);
        memcpy(part, start, length);
        finish_bytes(part, length);
        unsigned char mark = end < limit ? (unsigned char)*end : 0;
        source->remove_offset = mark ? (size_t)(end - text) + 1 : SIZE_MAX;
        if (mark) code = size_value(256u - mark);
        if (out) assign_value(out, part);
        result = part;
    } else if (out) {
        /* Past the end, REMOVE gives '' (TAFC, tests/tafc/remove-end.b). */
        assign_value(out, "");
    }
    assign_value(setting, code);
    return result;
}

/* Compare as if the shorter item were padded on the left with spaces. */
static int compare_right(const char *a, const char *b)
{
    size_t na = strlen(a), nb = strlen(b);
    while (na != nb) {
        int cmp;
        if (na > nb) {
            cmp = (unsigned char)*a++ - ' ';
            --na;
        } else {
            cmp = ' ' - (unsigned char)*b++;
            --nb;
        }
        if (cmp) return cmp;
    }
    return strcmp(a, b);
}

const char *jbc_compare_strings(const char *left, const char *right, const char *justification,
                                const char *file, int line, int column)
{
    (void)file, (void)line, (void)column;
    int order;
    if (!strcmp(justification, "L")) order = strcmp(left, right);
    else if (!strcmp(justification, "R")) {
        /* TAFC PB201214 pads the shorter string with bytes below a blank:
           COMPARE('x', ' x', 'R') is -1 (tests/tafc/zero-positions.b). */
        size_t na = strlen(left), nb = strlen(right);
        order = 0;
        for (; !order && na > nb; --na) order = (unsigned char)*left++;
        for (; !order && nb > na; --nb) order = -(int)(unsigned char)*right++;
        if (!order) order = strcmp(left, right);
    }
    else order = strcmp(left, right); /* any other justification is L (TAFC) */
    if (order < 0) return "-1";
    return order > 0 ? "1" : "0";
}

/* TAFC PB201214 matches FIND and FINDSTR against the rest of the array, so
   a target with marks spans elements: FIND starts it at an element and ends
   it at a mark, FINDSTR starts it inside one and counts each start as an
   occurrence, overlapping ones too (tests/tafc/find-t24.b). */
static int64_t find_matches(int substring, const char *element, size_t bytes, const char *needle, size_t length)
{
    if (!substring)
        return strncmp(element, needle, length) == 0 && (element[length] == '\0' || strchr("\376\375\374", element[length]));
    int64_t found = 0;
    for (size_t i = 0; i < bytes; ++i)
        if (strncmp(element + i, needle, length) == 0) ++found;
    return found;
}

int jbc_find(int substring, const char *needle, const char *source, const char *occurrence,
             jbc_variable *field, jbc_variable *value, jbc_variable *subvalue,
             const char *file, int line, int column)
{
    (void)file;
    (void)line;
    (void)column;
    /* TAFC PB201214: FINDSTR finds nothing for an occurrence of '', 0 or
       text that is not a number (tests/tafc/text-operands.b), FIND takes it
       as 1, a fraction truncates, and an empty target is never found
       (tests/tafc/find-t24.b). */
    int64_t remaining = index_value(occurrence);
    if (remaining < 1) {
        if (substring) return 0;
        remaining = 1;
    }
    size_t f = 1, v = 1, s = 1;
    size_t length = strlen(needle);
    if (!length) return 0;
    for (;;) {
        size_t bytes = strcspn(source, "\376\375\374");
        int64_t matched = find_matches(substring, source, bytes, needle, length);
        if (matched >= remaining) {
            assign_value(field, size_value(f));
            if (value) assign_value(value, size_value(v));
            if (subvalue) assign_value(subvalue, size_value(s));
            return 1;
        }
        remaining -= matched;
        switch ((unsigned char)source[bytes]) {
            case 254: ++f; v = 1; s = 1; break;
            case 253: ++v; s = 1; break;
            case 252: ++s; break;
            default: return 0;
        }
        source += bytes + 1;
    }
}

/* LOCATE BY AR/DR. jbase right-justifies every pair. Prime compares two
   numbers numerically, two non-numbers right-justified, and a number with a
   non-number byte by byte, so 100 sorts before B and b2 before b10. */
static int locate_compare_right(const char *item, const char *needle)
{
    if (!jbc_emulation_prime) return compare_right(item, needle);
    struct decimal a, b;
    int item_number = parse_decimal(item, &a), needle_number = parse_decimal(needle, &b);
    if (item_number && needle_number) return compare_decimals(a, b, -1);
    if (!item_number && !needle_number) return compare_right(item, needle);
    return strcmp(item, needle);
}

int jbc_locate(const char *needle, const char *source, int mark, const char *start,
               const char *order, jbc_variable *position, const char *file, int line, int column)
{
    /* TAFC PB201214 reads two characters of the order: A or D, in upper
       case, orders the list, and R or N after it compares right-justified;
       anything else there compares left-justified ('A' and 'AS' are 'AL').
       An order that starts otherwise is no order
       (tests/tafc/locate-order-codes.b). */
    (void)file, (void)line, (void)column;
    if (*order != 'A' && *order != 'D') order = "";
    /* TAFC PB201214 searches from 1 when the start is '', 0 or below
       (tests/tafc/locate-starts.b). */
    /* TAFC PB201214 holds the start in 32 bits: 99999999999 is 1215752191
       (tests/tafc/locate-starts.b). */
    int64_t first = (int32_t)(uint32_t)(uint64_t)index_value(start);
    if (first < 1) first = 1;

    size_t index = 1, length = jbc_size(source);
    int found = 0;
    if (length || !jbc_size(needle)) {
        const char *item = source, *limit = source + length;
        for (;;) {
            const char *next = memchr(item, mark, (size_t)(limit - item));
            size_t bytes = (size_t)((next ? next : limit) - item);
            if (index >= (uint64_t)first) {
                int cmp;
                if (*order && (order[1] == 'N' || order[1] == 'R')) {
                    char *value = allocate(bytes);
                    memcpy(value, item, bytes);
                    finish_bytes(value, bytes);
                    cmp = order[1] == 'N' ? jbc_compare(value, needle, -1)
                                          : locate_compare_right(value, needle);
                } else {
                    size_t width = jbc_size(needle);
                    cmp = memcmp(item, needle, bytes < width ? bytes : width);
                    if (!cmp) cmp = bytes < width ? -1 : bytes > width;
                }
                found = cmp == 0;
                if (found || (*order == 'A' && cmp > 0) || (*order == 'D' && cmp < 0)) break;
            }
            ++index;
            if (!next) break;
            item = next + 1;
        }
    }
    /* A start past the end is the position, as TAFC returns it. */
    if (!found && index < (uint64_t)first) index = (size_t)first;
    assign_value(position, size_value(index));
    return found;
}

/* LOCATE needle IN source<coordinates>, at run time as TAFC decides it
   (TAFC-CROSSCHECK.md section 1). Both emulations drop trailing zero
   coordinates, so <0> is no coordinate and <2,0> is <2>.
   prime: no coordinate searches fields from start; the last coordinate is
   the start at the level below the ones before it: <f> searches fields from
   field f, <f,v> the values of field f from v, <f,v,s> the subvalues of
   value v from s. A separate start applies only without coordinates.
   jbase: every coordinate selects: <f> searches the values of field f,
   <f,v> the subvalues of value v, and a third coordinate is the start. */
int jbc_locate_at(const char *needle, const char *source, const char **coordinates,
                  int count, const char *start, const char *order,
                  jbc_variable *position, const char *file, int line, int column)
{
    while (count > 0 && index_value(coordinates[count - 1]) == 0) --count;
    if (jbc_emulation_prime && count > 0) {
        /* <-1> searches from 1, as TAFC PB201214 does
           (tests/tafc/locate-starts.b). */
        int64_t first = (int32_t)(uint32_t)(uint64_t)index_value(coordinates[count - 1]);
        if (first < 1) first = 1;
        start = size_value((uintmax_t)first);
        --count;
    } else if (count == 3) {
        start = coordinates[2];
        count = 2;
    }
    const char *container = count ? jbc_array(source, coordinates, count, NULL) : source;
    return jbc_locate(needle, container, 254 - count, start, order, position, file, line,
                      column);
}

static int ascii_digit(unsigned char c)
{
    return c >= '0' && c <= '9';
}

static size_t read_decimal_count(const char **cursor, const char *end)
{
    size_t count = 0;
    while (*cursor < end && ascii_digit(**cursor)) {
        unsigned digit = (unsigned)(**cursor - '0');
        ++*cursor;
        count = count > (SIZE_MAX - digit) / 10 ? SIZE_MAX : 10 * count + digit;
    }
    return count;
}

/* Keep a spare leading digit for a carry when rounding, e.g. 9.995 -> 10.00. */
static char *fmt_decimal(struct decimal n, size_t places)
{
    size_t whole = n.digits ? n.digits : 1;
    if (places > SIZE_MAX - 4 || whole > SIZE_MAX - places - 4) fail("FMT result too large");
    char *out = allocate(whole + places + 4);
    char *first = out + 2;
    first[-1] = '0';
    if (n.digits) memcpy(first, n.whole, whole);
    else first[0] = '0';
    char *end = first + whole;
    if (places) {
        *end++ = '.';
        size_t copied = n.places < places ? n.places : places;
        memcpy(end, n.fraction, copied);
        memset(end + copied, '0', places - copied);
        end += places;
    }
    *end = '\0';
    if (n.places > places && n.fraction[places] >= '5') {
        char *digit = end;
        do {
            --digit;
            if (*digit == '.') continue;
            if (*digit != '9') { ++*digit; break; }
            *digit = '0';
        } while (digit >= first);
        if (digit < first) first = digit;
    }
    if (n.sign < 0 && first[strspn(first, "0.")] != '\0') *--first = '-';
    /* The runtime's collector tracks buffers by their starting address. */
    memmove(out, first, (size_t)(end - first) + 1);
    return out;
}

/* A number as FMT reads it, which keeps it as written (TAFC PB201214,
   tests/tafc/fmt-t24-masks.b): leading zeros and a minus sign stay, so
   FMT('0050.5', 'R2') is 0050.50 and FMT('-0.001', 'R2') -0.00; a plus
   sign makes it text; prime skips blanks before it but not after it.
   *text moves past the skipped blanks. */
static int fmt_number(const char **text, struct decimal *n)
{
    const char *t = *text;
    if (jbc_emulation_prime) t += strspn(t, " \t");
    if (*t == '+') return 0;
    n->sign = *t == '-' ? -1 : 1;
    if (*t == '-') ++t;
    n->whole = t;
    n->digits = strspn(t, "0123456789");
    const char *f = t + n->digits;
    if (*f == '.') ++f;
    n->fraction = f;
    n->places = strspn(f, "0123456789");
    if (f[n->places] || (!n->digits && !n->places)) return 0;
    *text = t - (n->sign < 0);
    return 1;
}

/* fmt_decimal for a number fmt_number read: the minus sign stays on zero. */
static const char *fmt_number_text(struct decimal n, size_t places)
{
    int negative = n.sign < 0;
    n.sign = 1;
    char *digits = fmt_decimal(n, places);
    return negative ? jbc_concat("-", digits) : digits;
}

const char *jbc_dround(const char *value, const char *precision,
                       const char *file, int line, int column)
{
    (void)file, (void)line, (void)column;
    struct decimal n;
    /* Text that is not a number, '' among it, comes back as it is (TAFC
       PB201214, tests/tafc/text-operands.b). */
    if (!parse_decimal(value, &n)) {
        /* Only a sign, digits and points that make no number, a lone
           minus among them, are 0: DROUND('1.2.3') and DROUND('.') are 0
           (TAFC PB201214, tests/tafc/dround-arguments.b). */
        const char *rest = value + (*value == '-');
        return *value && !rest[strspn(rest, "0123456789.")] ? "0" : value;
    }
    /* A number written with a plus sign is text to DROUND, so
       DROUND('+3.7', 0) is +3.7 (tests/tafc/int-as-written.b). */
    if (*value == '+') return value;

    /* Four places without an argument, whatever the PRECISION (TAFC
       PB201214, tests/snippets/dround.b). */
    int64_t digits = 4;
    if (precision) {
        /* '' is 0 places and a fraction truncates; text, a negative
           count and one past 99 are the four places of no argument
           (TAFC PB201214, tests/tafc/dround-arguments.b):
           DROUND('3.14159', -1) is 3.1416. */
        struct decimal count;
        digits = index_value(precision);
        if (*precision && !parse_decimal(trim_blanks(precision), &count)) digits = 4;
        if (digits < 0 || digits > 99) digits = 4;
    }
    size_t places = (uintmax_t)digits < n.places ? (size_t)digits : n.places;
    char *out = fmt_decimal(n, places);
    if (places) {
        char *end = out + strlen(out);
        while (end[-1] == '0') --end;
        if (end[-1] == '.') --end;
        *end = '\0';
    }
    return out;
}

/* Address a decimal digit in a common, zero-padded field. */
static int sum_digit(struct decimal n, size_t whole, size_t index)
{
    if (index < whole) {
        size_t pad = whole - n.digits;
        return index < pad ? 0 : n.whole[index - pad] - '0';
    }
    size_t place = index - whole;
    return place < n.places ? n.fraction[place] - '0' : 0;
}

static uintmax_t string_math_places(const char *precision, unsigned default_places,
                                    const char *diagnostic, const char *file, int line, int column)
{
    (void)file, (void)line, (void)column;
    (void)diagnostic;
    if (!precision) return default_places;
    /* A negative or text precision is the default and a fraction
       truncates (TAFC PB201214: SDIV(1, 2, -2) is 0.5). */
    struct decimal requested;
    if (!parse_decimal(precision, &requested)) return default_places;
    int64_t value = index_value(precision);
    return value < 0 ? default_places : (uintmax_t)value;
}

static const char *smul_value(const char *left, const char *right, const char *precision,
                     const char *file, int line, int column)
{
    struct decimal a, b;
    parse_decimal(numeric_operand(left, file, line, column), &a);
    parse_decimal(numeric_operand(right, file, line, column), &b);

    /* TAFC PB201214 truncates to 14 places (tests/tafc/string-math.b). */
    uintmax_t places = string_math_places(precision, 14,
        "SMUL precision requires -1 or a nonnegative integer", file, line, column);
    if (!a.sign || !b.sign) return "0";

    size_t left_width = a.digits + a.places, right_width = b.digits + b.places;
    if (right_width > SIZE_MAX - left_width)
        numeric_error(file, line, column, "SMUL result is too large");
    size_t width = left_width + right_width;
    char *digits = allocate(width);
    memset(digits, '0', width);

    /* Multiply the unscaled digit strings, then restore the decimal point. */
    for (size_t i = left_width; i > 0; --i) {
        int carry = 0;
        int left_digit = sum_digit(a, a.digits, i - 1);
        for (size_t j = right_width; j > 0; --j) {
            size_t position = i + j - 1;
            int digit = digits[position] - '0'
                      + left_digit * sum_digit(b, b.digits, j - 1) + carry;
            digits[position] = (char)('0' + digit % 10);
            carry = digit / 10;
        }
        digits[i - 1] = (char)('0' + carry);
    }

    size_t whole = a.digits + b.digits;
    struct decimal result = {digits, digits + whole, whole, width - whole, a.sign * b.sign};
    while (result.digits && *result.whole == '0') {
        ++result.whole;
        --result.digits;
    }
    if (places < result.places) result.places = (size_t)places;
    while (result.places && result.fraction[result.places - 1] == '0') --result.places;
    if (!result.digits && !result.places) return "0";
    return fmt_decimal(result, result.places);
}

const char *jbc_smul(const char *left, const char *right, const char *precision, const char *file, int line, int column)
{
    return floating(smul_value(left, right, precision, file, line, column));
}

static const char *add_sum_item(const char *total, const char *item, struct decimal b,
                                const char *file, int line, int column)
{
    if (!strchr(total, '.') && !strchr(item, '.'))
        return jbc_arithmetic('+', total, item, file, line, column);

    struct decimal a;
    parse_decimal(total, &a);
    int subtract = a.sign * b.sign < 0;
    int sign = a.sign ? a.sign : b.sign;
    if (subtract) {
        a.sign = b.sign = 1;
        if (compare_decimals(a, b, -1) < 0) {
            struct decimal swap = a;
            a = b;
            b = swap;
            sign = -sign;
        }
    }
    size_t whole = a.digits > b.digits ? a.digits : b.digits;
    size_t scale = a.places > b.places ? a.places : b.places;
    if (scale >= SIZE_MAX - whole) fail("SUM result is too large");
    char *digits = allocate(whole + scale + 1);
    int carry = 0;
    for (size_t i = whole + scale; i > 0; --i) {
        int x = sum_digit(a, whole, i - 1), y = sum_digit(b, whole, i - 1);
        int d = x + (subtract ? -y : y) + carry;
        carry = d < 0 ? -1 : d / 10;
        digits[i] = (char)('0' + d - 10 * carry);
    }
    digits[0] = (char)('0' + carry);
    struct decimal result = {digits, digits + whole + 1, whole + 1, scale, sign};
    while (result.digits && *result.whole == '0') {
        ++result.whole;
        --result.digits;
    }
    limit_places(&result, jbc_precision);
    while (result.places && result.fraction[result.places - 1] == '0') --result.places;
    if (jbc_precision < 0 && result.places > 15) {
        char *rounded = fmt_decimal(result, 15);
        char *end = rounded + strlen(rounded);
        while (end[-1] == '0') --end;
        if (end[-1] == '.') --end;
        *end = '\0';
        return rounded;
    }
    return fmt_decimal(result, result.places);
}

/* Decimal long division works on magnitudes with a common scale. Keep a
   leading zero for the borrow when subtracting a shifted divisor. */
static char *scaled_digits(struct decimal n, size_t scale)
{
    if (scale >= SIZE_MAX - n.digits) fail("decimal operand too large");
    size_t length = 1 + n.digits + scale;
    char *digits = allocate(length);
    digits[0] = '0';
    memcpy(digits + 1, n.whole, n.digits);
    memcpy(digits + 1 + n.digits, n.fraction, n.places);
    memset(digits + 1 + n.digits + n.places, '0', scale - n.places);
    digits[length] = '\0';
    return digits;
}

/* Divide one shifted window in place, with a leading digit for borrows. */
static char decimal_division_digit(char *start, const char *divisor, size_t width)
{
    char digit = '0';
    while (start[-1] != '0' || memcmp(start, divisor, width) >= 0) {
        int borrow = 0;
        for (size_t i = width; i > 0; --i) {
            int d = start[i - 1] - divisor[i - 1] - borrow;
            borrow = d < 0;
            start[i - 1] = (char)('0' + d + 10 * borrow);
        }
        start[-1] -= borrow;
        ++digit;
    }
    return digit;
}

static const char *sdiv_value(const char *left, const char *right, const char *precision,
                     const char *file, int line, int column)
{
    struct decimal a, b;
    /* Text is 0 without a warning (TAFC PB201214, tests/tafc/math-domains.b). */
    if (!parse_decimal(trim_blanks(left), &a)) parse_decimal("0", &a);
    if (!parse_decimal(trim_blanks(right), &b)) parse_decimal("0", &b);
    uintmax_t places = string_math_places(precision, 14,
        "SDIV precision requires -1 or a nonnegative integer", file, line, column);
    if (!b.sign) return "0.0nan"; /* as TAFC PB201214 prints it */
    if (!a.sign) return "0";

    size_t scale = a.places > b.places ? a.places : b.places;
    char *digits = scaled_digits(a, scale);
    const char *divisor = scaled_digits(b, scale);
    divisor += strspn(divisor, "0");
    size_t width = strlen(divisor);
    size_t length = a.digits + scale;
    char *whole = allocate(length);
    memset(whole, '0', length);
    for (size_t end = width; end <= length; ++end) {
        char *start = digits + 1 + (end - width);
        whole[end - 1] = decimal_division_digit(start, divisor, width);
    }

    /* Feed zeros into the remainder to produce digits after the point. */
    char *remainder = allocate(width + 1);
    memset(remainder, '0', width + 1);
    remainder[width + 1] = '\0';
    size_t tail = length < width ? length : width;
    memcpy(remainder + 1 + (width - tail), digits + 1 + (length - tail), tail);

    char *fraction = NULL;
    size_t used = 0, capacity = 0;
    size_t limit = places < SIZE_MAX ? (size_t)places : SIZE_MAX;
    while (used < limit && strspn(remainder + 1, "0") < width) {
        if (used == capacity) {
            size_t increase = capacity ? capacity : 32;
            if (increase > limit - capacity) increase = limit - capacity;
            char *expanded = allocate(capacity + increase);
            if (used) memcpy(expanded, fraction, used);
            fraction = expanded;
            capacity += increase;
        }
        memmove(remainder, remainder + 1, width);
        remainder[width] = '0';
        fraction[used++] = decimal_division_digit(remainder + 1, divisor, width);
    }

    while (length && *whole == '0') { ++whole; --length; }
    while (used && fraction[used - 1] == '0') --used;
    struct decimal result = {whole, fraction, length, used, a.sign * b.sign};
    return fmt_decimal(result, used);
}

const char *jbc_sdiv(const char *left, const char *right, const char *precision, const char *file, int line, int column)
{
    return floating(sdiv_value(left, right, precision, file, line, column));
}

const char *jbc_rnd(const char *value, const char *file, int line, int column)
{
    struct decimal n;
    /* TAFC PB201214 gives 0 for a bound of 0 or '', and takes a negative
       bound by its magnitude (tests/tafc/system-clock-t24.b). */
    if (!*value) return "0";
    /* A fraction truncates (RND(1.5) is 0); text and a bound past 32 bits
       draw from the whole range, as TAFC PB201214's results suggest. */
    uint64_t magnitude = INT32_MAX;
    if (parse_decimal(value, &n)) {
        if (!n.sign && !n.digits) return "0";
        /* parse_decimal strips the sign and leading zeros from the digit span. */
        magnitude = n.digits > 10 ? INT32_MAX : strtoull(n.whole, NULL, 10);
        if (!magnitude) return "0";
        if (magnitude > INT32_MAX) magnitude = INT32_MAX;
    }
    uint32_t bound = (uint32_t)magnitude;
    if (bound == 1) return "0";

    /* Discard the incomplete interval so each remainder is equally likely. */
    uint32_t threshold = (UINT64_C(1) << 32) % bound;
    uint32_t sample;
#ifdef __wasi__
    do {
        if (__wasi_random_get((unsigned char *)&sample, sizeof sample))
            numeric_error(file, line, column, "RND cannot get random bytes");
    } while (sample < threshold);
#else
    FILE *random = fopen("/dev/urandom", "rb");
    if (!random) numeric_error(file, line, column, "RND cannot open /dev/urandom");
    do {
        if (fread(&sample, sizeof sample, 1, random) != 1) {
            fclose(random);
            numeric_error(file, line, column, "RND cannot read /dev/urandom");
        }
    } while (sample < threshold);
    fclose(random);
#endif
    return size_value(sample % bound);
}

static const char *array_arithmetic(char op, int warn_on_zero_divisor, const char *left, const char *right,
                                     int reuse_left, int reuse_right,
                                     const char *file, int line, int column);
int jbc_has_marks(const char *value);
const char *jbc_operator(char op, const char *left, const char *right,
                         const char *file, int line, int column);

const char *jbc_mod(const char *left, const char *right, const char *operand_error,
                    const char *file, int line, int column)
{
    struct decimal a, b;
    /* An empty divisor is 0 (or 0.0nan in TAFC, TAFC-PROBES.md W3); a
       zero one gives the dividend back as it is, an array included:
       MOD('a.b.c', 0) is a.b.c and MOD('-0', 0) is 0
       (tests/tafc/zero-divisors.b). */
    /* An array divided by '' goes element by element (TAFC PB201214,
       tests/tafc/zero-divisors.b). */
    if (!*right && !jbc_has_marks(left)) return "0";
    if (!jbc_has_marks(right) && parse_decimal(right, &b)) {
        limit_places(&b, jbc_precision < 0 ? 4 : jbc_precision);
        if (!b.sign) {
            if (jbc_has_marks(left) || !parse_decimal(left, &a)) return left;
            return a.sign ? left : "0";
        }
    }
    if (jbc_has_marks(left) || jbc_has_marks(right))
        return array_arithmetic('R', 0, left, right, 0, 0, file, line, column);
    /* Prime skips blanks around the dividend: REM(' 12  ', 5) is 2. */
    if (jbc_emulation_prime) left = trim_blanks(left);
    /* Text that is not a number is 0 (TAFC PB201214, tests/tafc/mod-text.b:
       T24 code takes MOD(DATE[1,4], 4) of unset dates). */
    (void)operand_error, (void)file, (void)line, (void)column;
    if (!parse_decimal(left, &a)) parse_decimal(left = "0", &a);
    if (!parse_decimal(right, &b)) parse_decimal(right = "0", &b);
    /* Operands round to the PRECISION first: under PRECISION 0 MOD(7, 2.5)
       is MOD(7, 3) (tests/tafc/precision-integers.b). */
    limit_places(&a, jbc_precision < 0 ? 4 : jbc_precision);
    limit_places(&b, jbc_precision < 0 ? 4 : jbc_precision);
    if (!b.sign) return left;
    if (!a.sign) return "0";

    size_t scale = a.places > b.places ? a.places : b.places;
    char *digits = scaled_digits(a, scale);
    const char *divisor = scaled_digits(b, scale);
    divisor += strspn(divisor, "0");
    size_t width = strlen(divisor);
    size_t length = a.digits + scale;
    for (size_t end = width; end <= length; ++end) {
        char *start = digits + 1 + (end - width);
        decimal_division_digit(start, divisor, width);
    }
    a.whole = digits + 1;
    a.fraction = a.whole + a.digits;
    a.places = scale;
    while (a.digits && *a.whole == '0') { ++a.whole; --a.digits; }
    while (a.places && a.fraction[a.places - 1] == '0') --a.places;
    limit_places(&a, jbc_precision);
    return fmt_decimal(a, a.places);
}

struct sort_element {
    const char *text;
    size_t length;
};

static int compare_sort_elements(const void *left, const void *right)
{
    const struct sort_element *a = left, *b = right;
    size_t common = a->length < b->length ? a->length : b->length;
    int order = memcmp(a->text, b->text, common);
    if (order) return order;
    return (a->length > b->length) - (a->length < b->length);
}

static const char *join_sorted_elements(struct sort_element *elements, size_t count, size_t length)
{
    qsort(elements, count, sizeof *elements, compare_sort_elements);
    char *out = allocate(length), *write = out;
    for (size_t i = 0; i < count; ++i) {
        if (i) *write++ = (char)254;
        memcpy(write, elements[i].text, elements[i].length);
        write += elements[i].length;
    }
    return finish_bytes(out, (size_t)(write - out));
}

/* SORT splits at field, value and subvalue marks; a text mark stays in
   its element (TAFC PB201214, tests/tafc/sort-selecte.b). */
const char *jbc_sort(const char *source)
{
    size_t count = 1, length = jbc_size(source);
    const char *limit = source + length;
    for (const char *p = source; p < limit; ++p)
        if ((unsigned char)*p >= 252 && (unsigned char)*p <= 254) ++count;
    if (count == 1) return source;

    struct sort_element *elements = calloc(count, sizeof *elements);
    if (!elements) fail("out of memory");
    const char *start = source, *end = source;
    for (size_t i = 0; i < count; ++i) {
        while (end < limit && ((unsigned char)*end < 252 || (unsigned char)*end > 254)) ++end;
        elements[i] = (struct sort_element){start, (size_t)(end - start)};
        if (end < limit) start = ++end;
    }
    const char *out = join_sorted_elements(elements, count, (size_t)(end - source));
    free(elements);
    return out;
}

static const char *array_extreme(const char *source, int maximum)
{
    char *item = strcpy(allocate(strlen(source)), source);
    const char *selected = NULL;
    struct decimal best = {0};
    size_t elements = 0;
    for (;;) {
        char *end = item + strcspn(item, "\376\375\374");
        char mark = *end;
        *end = '\0';
        /* A last empty element after a mark is not one: MAXIMUM of -1 and a
           value mark is -1 (TAFC PB201214, tests/tafc/sum-levels.b). */
        if (!mark && !*item && elements) break;
        ++elements;
        const char *value = *item ? item : "0";
        struct decimal n;
        /* Under prime a number with blanks round it counts, and comes back
           as written: MINIMUM(' 12 ') is ' 12 ' (tests/tafc/fuzz-batch-1.b). */
        if (parse_decimal(jbc_emulation_prime ? trim_blanks(value) : value, &n)) {
            int cmp = selected ? compare_decimals(n, best, jbc_precision) : 0;
            if (!selected || (maximum ? cmp > 0 : cmp < 0)) {
                best = n;
                selected = value;
            }
        }
        if (!mark) break;
        item = end + 1;
    }
    /* Text is skipped, and with nothing else the result is '': MINIMUM('x')
       is '' and MAXIMUM('') 0 (TAFC PB201214, tests/tafc/functions-t24.b,
       sum-levels.b). The element comes back as written, whatever the
       PRECISION. */
    if (!selected) return "";
    return strcpy(allocate(strlen(selected)), selected);
}

const char *jbc_maximum(const char *source)
{
    return array_extreme(source, 1);
}

const char *jbc_minimum(const char *source)
{
    return array_extreme(source, 0);
}

static const char *absolute_value(const char *value, const char *error,
                                  const char *file, int line, int column)
{
    struct decimal n;
    if (!parse_decimal(value, &n))
        numeric_error(file, line, column, error);
    limit_places(&n, jbc_precision);
    n.sign = 1;
    return fmt_decimal(n, n.places);
}

/* TAFC PB201214 (tests/tafc/abs-non-numeric.b): ABS('') is 0, and text
   that is not a number comes back unchanged, without a warning. */
/* ABS and ABSS of text that is not a number: 0 when it starts with a byte
   below '0', a blank, sign, point, quote or $ among them, and the text as
   it is otherwise: ABS('$5') is 0, ABS('12abc') 12abc and ABS('_x') _x
   (TAFC PB201214, tests/tafc/abs-text.b). */
static const char *text_absolute(const char *text)
{
    return (unsigned char)*text < '0' ? "0" : text;
}

const char *jbc_abs(const char *value, const char *file, int line, int column)
{
    struct decimal n;
    const char *number = jbc_emulation_prime ? trim_blanks(value) : value;
    if (!*value) return "0";
    /* A dynamic array less than 0, as a comparison reads it, is negated as
       NEG negates it; another comes back as it is: ABS('-1':@FM:'2') is
       1^0 and ABS('1':@FM:'-2') 1^-2 (TAFC PB201214, tests/tafc/abs-text.b). */
    if (jbc_has_marks(value))
        return jbc_compare(value, "0", jbc_precision) < 0 ? jbc_neg(value, file, line, column) : value;
    if (!parse_decimal(number, &n)) return text_absolute(value);
    const char *result = absolute_value(number, "ABS requires a numeric value", file, line, column);
    /* ABS keeps a floating-point number floating (tests/tafc/float-positions.b). */
    return is_floating(value) ? floating(result) : result;
}

static const char *negate_decimal(struct decimal n)
{
    limit_places(&n, jbc_precision);
    n.sign = -n.sign;
    return fmt_decimal(n, n.places);
}

static const char *negative_value(const char *value, const char *name,
                                  const char *file, int line, int column)
{
    struct decimal n;
    if (jbc_emulation_prime) value = trim_blanks(value);
    if (!parse_decimal(value, &n)) {
        fprintf(stderr, "%s:%d:%d: warning: %s: Non-numeric value -- ZERO USED\n",
                file, line, column, name);
        return "0";
    }
    return negate_decimal(n);
}

const char *jbc_neg(const char *value, const char *file, int line, int column)
{
    /* A dynamic array is multiplied by -1, as unary minus does: NEG(5:@FM:7)
       is -5]0 (TAFC PB201214, tests/tafc/fuzz-batch-1.b). */
    if (jbc_has_marks(value)) return jbc_operator('*', value, "-1", file, line, column);
    return negative_value(value, "NEG", file, line, column);
}

const char *jbc_negate(const char *value, const char *file, int line, int column)
{
    struct decimal n;
    /* TAFC PB201214 multiplies a dynamic array by -1: -(5:@VM:6) is -5]0. */
    if (jbc_has_marks(value)) return jbc_operator('*', value, "-1", file, line, column);
    if (strchr(value, '.') && parse_decimal(value, &n) &&
        (jbc_precision >= 0 || n.places <= 15))
        return negate_decimal(n);
    return jbc_arithmetic('-', "0", value, file, line, column);
}

static const char *skip_wrap_spaces(const char *start, const char *end)
{
    while (start < end && *start == ' ') ++start;
    return start;
}

static size_t word_wrap_line(const char *start, const char *end, uintmax_t width,
                             const char **next)
{
    size_t remaining = (size_t)(end - start);
    size_t take = remaining < width ? remaining : (size_t)width;
    if (take < remaining && start[take] != ' ') {
        size_t split = take;
        while (split && start[split - 1] != ' ') --split;
        if (split) take = split;
    }
    *next = skip_wrap_spaces(start + take, end);
    while (take && start[take - 1] == ' ') --take;
    return take;
}

static int ascii_alpha(unsigned char c);

/* The MX mask: each byte as two upper-case hex digits, as in
   FMT('ABCDEF', 'MX') = 414243444546 and FMT(@FM, 'MX') = FE. */
static const char *hex_bytes(const char *text)
{
    static const char digits[] = "0123456789ABCDEF";
    size_t n = jbc_size(text);
    if (n > (SIZE_MAX - 1) / 2) fail("value is too large");
    char *out = allocate(2 * n);
    for (size_t i = 0; i < n; ++i) {
        unsigned char c = (unsigned char)text[i];
        out[2 * i] = digits[c >> 4];
        out[2 * i + 1] = digits[c & 15];
    }
    out[2 * n] = '\0';
    return out;
}

static int byte_class(unsigned char c, char kind);
const char *change_substrings(const char *text, const char *search, const char *replacement,
                                     int64_t limit, int64_t first);

/* MCP{c}: the guide's table says MCP turns every non-printable byte into
   "." (or c), and its note on printing arrays shows field, value and
   subvalue marks as ^, ] and \. Printable is ISPRINT's ASCII 32 to 126. */
static const char *printable_marks(const char *text, char replacement)
{
    size_t n = jbc_size(text);
    char *out = allocate(n);
    for (size_t i = 0; i < n; ++i) {
        unsigned char c = (unsigned char)text[i];
        /* TAFC shows byte 255 as _ (tests/tafc/mcp-bytes.b). */
        out[i] = c == 254 ? '^' : c == 253 ? ']' : c == 252 ? '\\' : c == 255 ? '_'
               : byte_class(c, 'P') ? (char)c : replacement;
    }
    return finish_bytes(out, n);
}

/* MCPN{x}: each byte outside ASCII 32 to 126, marks included, becomes x
   (default ".") and two upper-case hex digits; x itself is not escaped.
   MCNP{x} turns x and one or two hex digits back into the byte. As in TAFC
   PB201214 (tests/tafc/mcpn-mcnp.b). */
static const char *escape_unprintable(const char *text, char escape)
{
    size_t n = jbc_size(text), size = 0;
    for (size_t i = 0; i < n; ++i) size += byte_class((unsigned char)text[i], 'P') ? 1 : 3;
    char *out = allocate(size), *w = out;
    for (size_t i = 0; i < n; ++i) {
        unsigned char c = (unsigned char)text[i];
        if (byte_class(c, 'P')) *w++ = (char)c;
        else w += sprintf(w, "%c%02X", escape, c);
    }
    *w = '\0';
    return out;
}

static int hex_value(char c)
{
    return c >= '0' && c <= '9' ? c - '0' : c >= 'A' && c <= 'F' ? c - 'A' + 10
         : c >= 'a' && c <= 'f' ? c - 'a' + 10 : -1;
}

static const char *unescape_unprintable(const char *text, char escape)
{
    size_t n = jbc_size(text);
    char *out = allocate(n), *w = out;
    for (const char *p = text, *end = text + n; p < end; ++p) {
        int high = *p == escape && p + 1 < end ? hex_value(p[1]) : -1;
        if (high < 0) { *w++ = *p; continue; }
        int low = p + 2 < end ? hex_value(p[2]) : -1;
        int byte = low < 0 ? high : high * 16 + low;
        *w++ = (char)byte;
        p += low < 0 ? 1 : 2;
    }
    return finish_bytes(out, (size_t)(w - out));
}

/* MCA, MCN, MCB and their /-forms keep or remove ASCII letters, digits, or
   both, as ISALPHA and ISDIGIT classify them. */
static const char *keep_class(const char *text, char kind, int remove)
{
    size_t n = jbc_size(text), used = 0;
    char *out = allocate(n);
    for (size_t i = 0; i < n; ++i) {
        unsigned char c = (unsigned char)text[i];
        int in = kind == 'A' ? ascii_alpha(c) : kind == 'N' ? ascii_digit(c)
               : ascii_alpha(c) || ascii_digit(c);
        if (in != remove) out[used++] = (char)c;
    }
    return finish_bytes(out, used);
}

/* MCL, MCU and MCT: lower case, upper case, and each word capitalised with
   the rest of it lower case ("LONG STRING" becomes "Long String"). */
static const char *convert_case(const char *text, char kind)
{
    size_t n = strlen(text);
    char *out = allocate(n);
    int in_word = 0;
    for (size_t i = 0; i < n; ++i) {
        unsigned char c = (unsigned char)text[i];
        int upper = kind == 'U' || (kind == 'T' && !in_word);
        if (upper && c >= 'a' && c <= 'z') c = (unsigned char)(c - 32);
        else if (!upper && c >= 'A' && c <= 'Z') c = (unsigned char)(c + 32);
        /* MCT starts a word after a space only, and capitalises the
           word's first letter wherever it is: a.b.c is A.b.c, world-wide
           World-wide and 3rd 3Rd (TAFC PB201214, tests/tafc/fuzz-batch-1.b,
           conversion-text.b). */
        if (kind != 'T') in_word = ascii_alpha(c);
        else if (c == ' ') in_word = 0;
        else if (ascii_alpha(c)) in_word = 1;
        out[i] = (char)c;
    }
    out[n] = '\0';
    return out;
}

/* The MC conversions of the guide's OCONV table, shared by FMT and OCONV.
   Returns NULL for a mask that is not one of them. */
/* MCXB: each hex digit as four binary digits, a blank between bytes, an
   odd count of digits taking a 0 in front: 414 is 00000100 00010100. A
   byte that is not a hex digit ends the result where it stands, with the
   blank before it kept (TAFC PB201214, RunConv_MCXB in TAFC-DEEP-DIVE.md,
   tests/tafc/conversion-hex-binary.b). TAFC stops on ''; jbcc gives ''. */
static const char *hex_to_binary(const char *text)
{
    size_t n = strlen(text), nibbles = n & 1;
    char *out = allocate((n + 1) * 5), *write = out;
    int ended = 1;
    if (nibbles) {
        memcpy(write, "0000", 4);
        write += 4;
    }
    for (size_t i = 0; i < n; ++i) {
        int value = hex_value(text[i]);
        if (value < 0) {
            ended = 0;
            break;
        }
        for (int bit = 3; bit >= 0; --bit) *write++ = (char)('0' + ((value >> bit) & 1));
        if (++nibbles % 2 == 0) *write++ = ' ';
    }
    if (ended && write > out) --write;
    *write = '\0';
    return out;
}

/* MCBX: binary digits to hex digits, read from the right as TAFC PB201214
   reads them (RunConv_MCBX in TAFC-DEEP-DIVE.md,
   tests/tafc/conversion-hex-binary.b). Eight digits make a byte and take
   one blank before them with them; a blank ends a shorter byte, taking a
   second blank with it, and after a whole byte is a byte 00 of its own; a
   blank before exactly four digits ends the byte too. So 101000001 is
   0141, '1  1' is 0101 and '01000001  01000010' 410042. Any other byte
   drops everything after it: 1x is 01 and 21 ''. */
static const char *binary_to_hex(const char *text)
{
    static const char digits[] = "0123456789ABCDEF";
    size_t n = strlen(text), i = n;
    char *buffer = allocate(2 * n + 2), *end = buffer + 2 * n + 2, *write = end;
    unsigned weight = 1, value = 0;
    while (i > 0) {
        char c = text[--i];
        int blank_before = i > 0 && text[i - 1] == ' ';
        if (c == '0' || c == '1') {
            if (c == '1') value += weight;
            if (weight == 0x80) {
                *--write = digits[value >> 4];
                i -= (size_t)blank_before;
                value = 0;
                weight = 1;
                continue;
            }
            weight <<= 1;
            if (weight != 0x10) continue;
            *--write = digits[value];
            value = 0;
            if (blank_before) {
                --i;
                *--write = '0';
                weight = 1;
            }
        } else if (c == ' ') {
            int low = (weight & 0xf) != 0;
            *--write = digits[low ? value : value >> 4];
            i -= (size_t)blank_before;
            if (low) *--write = '0';
            value = 0;
            weight = 1;
        } else {
            end = write;
            value = 0;
            weight = 1;
        }
    }
    if (weight > 1) {
        *--write = digits[weight > 0x10 ? value >> 4 : value];
        if (weight & 0xe) *--write = '0';
    }
    char *out = allocate((size_t)(end - write));
    memcpy(out, write, (size_t)(end - write));
    out[end - write] = '\0';
    return out;
}

static const char *mc_conversion(const char *text, const char *mask, const char *file,
                                 int line, int column)
{
    if (strncmp(mask, "MC", 2) != 0) return NULL;
    const char *code = mask + 2;
    if (code[0] == 'P' && code[1] == 'N' && (!code[2] || !code[3]))
        return escape_unprintable(text, code[2] ? code[2] : '.');
    if (code[0] == 'N' && code[1] == 'P' && (!code[2] || !code[3]))
        return unescape_unprintable(text, code[2] ? code[2] : '.');
    if (*code == 'P' && (!code[1] || (!code[2] && code[1] != 'N')))
        return printable_marks(text, code[1] ? code[1] : '.');
    if (!strcmp(code, "A") || !strcmp(code, "N") || !strcmp(code, "B")) return keep_class(text, *code, 0);
    if (!strcmp(code, "/A") || !strcmp(code, "/N") || !strcmp(code, "/B")) return keep_class(text, code[1], 1);
    if (!strcmp(code, "L") || !strcmp(code, "U") || !strcmp(code, "T")) return convert_case(text, *code);
    if (!strcmp(code, "XB")) return hex_to_binary(text);
    if (!strcmp(code, "BX")) return binary_to_hex(text);
    if (*code == 'C' && code[1]) {
        /* MCC;s1;s2, with the character after MCC as the separator. */
        char separator[2] = {code[1], '\0'};
        const char *from = code + 2, *middle = strstr(from, separator);
        if (!middle || middle == from) return NULL;
        size_t length = (size_t)(middle - from);
        char *search = allocate(length);
        memcpy(search, from, length);
        search[length] = '\0';
        const char *with = middle + 1;
        if (strchr(with, code[1])) return NULL;
        return change_substrings(text, search, with, -1, 1);
    }
    /* MCDX (or MCD) gives the hexadecimal of a 32-bit integer and MCXD (or
       MCX) the decimal of hexadecimal digits, reading what leads the text
       as C does: '1.5' is 1, -5 is FFFFFFFB, 1G is 1, a number past 32 bits
       is 80000000 and hexadecimal past them -1 (TAFC PB201214,
       tests/tafc/hex-codes.b). TAFC gives garbage for text; jbcc gives 0. */
    if (!strcmp(code, "DX") || !strcmp(code, "D") || !strcmp(code, "XD") || !strcmp(code, "X")) {
        (void)file, (void)line, (void)column;
        char *out = allocate(24);
        if (code[0] == 'X') {
            unsigned long long digits = strtoull(text, NULL, 16);
            snprintf(out, 25, "%d", (int)(int32_t)(uint32_t)digits);
        } else {
            /* Text that is not a number sets STATUS() 1 (TAFC's value
               is then garbage). */
            struct decimal n;
            if (*text && !parse_decimal(trim_blanks(text), &n)) last_file_status = 1;
            double number = strtod(text, NULL);
            int32_t whole = number >= -2147483648.0 && number < 2147483648.0 ? (int32_t)number
                                                                              : INT32_MIN;
            snprintf(out, 25, "%" PRIX32, (uint32_t)whole);
        }
        return out;
    }
    return NULL;
}

static int ascii_alpha(unsigned char c);

struct fmt_piece {
    int slot;     /* a slot of count characters, or the literal fill */
    char fill;
    size_t count;
};

/* An FMT pattern as TAFC PB201214 reads it (tests/tafc/fmt-patterns.b):
   #n, %n and *n are slots of n characters padded with blanks, zeros and
   asterisks, one character with no n; a backslash makes the byte after
   it text; the first parenthesis opens a group and is not text, the one
   that closes the group ends the pattern, and parentheses inside the
   group are text; anything else is text. The caller frees the pieces. */
static size_t fmt_pattern_pieces(const char *q, const char *end, struct fmt_piece **out)
{
    struct fmt_piece *pieces = malloc((size_t)(end - q + 1) * sizeof *pieces);
    if (!pieces) fail("out of memory");
    size_t n = 0, depth = 0;
    while (q < end) {
        char c = *q++;
        struct fmt_piece piece = {0, c, 0};
        if (c == '\\' && q < end) {
            piece.fill = *q++;
        } else if (c == '(') {
            if (!depth++) continue;
        } else if (c == ')') {
            if (depth == 1) break;
            if (depth) --depth;
        } else if (c == '#' || c == '%' || c == '*') {
            piece.slot = 1;
            piece.fill = c == '#' ? ' ' : c == '%' ? '0' : '*';
            piece.count = 1;
            if (q < end && ascii_digit((unsigned char)*q)) {
                piece.count = 0;
                while (q < end && ascii_digit((unsigned char)*q)) {
                    if (piece.count > (SIZE_MAX / 4 - 9) / 10) fail("FMT pattern too large");
                    piece.count = piece.count * 10 + (size_t)(*q++ - '0');
                }
            }
        }
        pieces[n++] = piece;
    }
    *out = pieces;
    return n;
}

/* Fill the slots from length bytes of text: R from its rightmost
   characters and L from its leftmost; slots the value does not reach
   take their own padding, so FMT('abc', 'R#3 %3 *3') is "    000 abc". */
static char *fmt_pattern_fill(char *write, const struct fmt_piece *pieces, size_t n, size_t slots,
                              const char *text, size_t length, char align)
{
    size_t pad = length < slots ? slots - length : 0, taken = 0;
    const char *source = text + (align == 'R' && length > slots ? length - slots : 0);
    for (size_t k = 0; k < n; ++k) {
        if (!pieces[k].slot) { *write++ = pieces[k].fill; continue; }
        for (size_t i = 0; i < pieces[k].count; ++i, ++taken) {
            int blank = align == 'R' ? taken < pad : taken >= slots - pad;
            *write++ = blank ? pieces[k].fill : *source++;
        }
    }
    return write;
}

/* Under T the value is cut into runs of as many characters as the
   pattern has slots, each run fills the pattern from the left, and text
   marks join them: FMT('Hello World', 'T#5') is Hello, " Worl" and
   "d    ". A pattern with no slot and no text leaves the value. */
static const char *fmt_pattern_apply(const char *text, const char *pattern, const char *end, char align)
{
    struct fmt_piece *pieces;
    size_t n = fmt_pattern_pieces(pattern, end, &pieces), slots = 0, literals = 0;
    for (size_t k = 0; k < n; ++k) {
        if (!pieces[k].slot) { ++literals; continue; }
        if (pieces[k].count > SIZE_MAX / 4 - slots) fail("FMT pattern too large");
        slots += pieces[k].count;
    }
    if (!slots && !literals) {
        free(pieces);
        return text;
    }
    size_t length = strlen(text);
    /* TAFC counts the runs by the pattern's whole length, so text in the
       pattern loses the value's end: 'T#3-#2' of Hello World is two runs. */
    size_t runs = align == 'T' && slots && length > slots ? 1 + (length - 1) / (slots + literals) : 1;
    if (runs > (SIZE_MAX / 4) / (slots + literals + 1)) fail("FMT pattern too large");
    char *out = allocate(runs * (slots + literals + 1)), *write = out;
    for (size_t r = 0; r < runs; ++r) {
        size_t used = runs > 1 ? (length < slots ? length : slots) : length;
        if (r) *write++ = (char)251;
        write = fmt_pattern_fill(write, pieces, n, slots, text, used, align == 'T' ? 'L' : align);
        text += used;
        length -= used;
    }
    *write = '\0';
    free(pieces);
    return out;
}

/* FMT pattern masks: L(...) or R(...), or a bare pattern that starts
   with #, %, * or a parenthesis. A precision digit before the pattern, as
   in R2(##.##), first formats a number to that many places (rounding half
   away from zero), so 12.345 becomes 12.35 and fills the slots as 2..35,
   as TAFC PB201214 does (tests/tafc/pattern-mask-decimals.b). R fills the
   slots from the value's rightmost characters and L from its leftmost, as
   in the guide's FMT(1234567890, 'R((###) ###-###)') = (234) 567-890 and
   its UNIQUEKEY example; T before a pattern cuts the value into runs.
   Returns NULL when the mask is not a pattern. */
static const char *pattern_format(const char *text, const char *mask)
{
    char align = 'L';
    const char *p = mask;
    if (*p == 'L' || *p == 'R' || (*p == 'T' && p[1] && strchr("#%*(", p[1]))) {
        align = *p++;
        if (ascii_digit((unsigned char)*p) && p[1] == '(') {
            size_t places = (size_t)(*p++ - '0');
            struct decimal check;
            struct exact n;
            /* R makes '' a 0 here too: FMT('', 'R2(#3-#2)') is " 0.-00". */
            if (align == 'R' && !text[strspn(text, " ")]) text = "0";
            if (parse_decimal(text, &check) && exact_parse(text, places, &n)) {
                const char *digits = fixed_digits(n, places, 0);
                text = n.negative ? jbc_concat("-", digits) : digits;
            }
        }
    }
    const char *end = p + strlen(p);
    if (*p == '#' || *p == '%' || *p == '*') {
        /* Without parentheses, as TAFC PB201214 takes 'R###/###'
           (tests/tafc/fmt-masks.b); 'R#10' is a fill and a width. */
        const char *after = p + 1 + strspn(p + 1, "0123456789");
        if (!*after && p > mask && align != 'T') return NULL;
    } else if (*p != '(' && (*p != '\\' || p == mask)) {
        return NULL;
    }
    return fmt_pattern_apply(text, p, end, align);
}

/* A width before the justification ('6R0,', "2'0'R", '30L') wraps a value
   longer than the width into width-sized blocks separated by text marks.
   L cuts the blocks from the left and pads the last one; R cuts them from
   the right and pads the first, as TAFC PB201214 does
   (tests/tafc/fmt-t24-masks.b). */
static const char *wrap_blocks(const char *text, size_t width, char align, char fill)
{
    size_t length = strlen(text);
    size_t blocks = length ? 1 + (length - 1) / width : 1;
    size_t first = align == 'R' ? length - (blocks - 1) * width : width;
    char *out = allocate(blocks * width + (blocks - 1)), *write = out;
    for (size_t i = 0; i < blocks; ++i) {
        size_t remaining = strlen(text);
        size_t used = i == 0 && first < remaining ? first : remaining < width ? remaining : width;
        memset(write, fill, width);
        memcpy(write + (align == 'R' ? width - used : 0), text, used);
        write += width;
        text += used;
        if (i + 1 < blocks) *write++ = (char)251;
    }
    *write = '\0';
    return out;
}

/* Numeric FMT masks with the parts the guide's table lists after the
   justification and precision: a scaling digit m, Z, the thousands
   separator ",", a credit indicator (C, D, E, M or N), "$", "&x" and a
   fill (#n spaces, %n zeros, *n asterisks). The guide's examples:
   FMT(123456.78, 'R2,$#15') = "    $123,456.78" and
   FMT(-123456.78, 'R2,C&*$#15') = "  $123,456.78CR". "&x" makes x the
   fill character, whatever the #, % or * fill says, and x itself is not
   shown: TAFC PB201214 gives "**$123,456.78CR" for that example and
   "$$$$$123,456.78" for 'R2,&$#15' (tests/tafc/fmt-fill-character.b).
   Returns NULL for masks the plain FMT code handles. */
static const char *numeric_format(const char *text, const char *mask)
{
    const char *p = mask;
    /* A leading width, as in T24's '16R2,', pads as '#16' does
       (TAFC PB201214, tests/tafc/fmt-masks.b). */
    size_t width = 0, leading = 0;
    while (ascii_digit((unsigned char)*p)) {
        if (leading > (SIZE_MAX - 9) / 10) return NULL;
        leading = leading * 10 + (size_t)(*p++ - '0');
    }
    size_t leading_digits = (size_t)(p - mask);
    /* A fill character between the width and the justification, as in
       '12*R2$,' (tests/tafc/fmt-rare-elements.b). */
    char leading_fill = 0;
    if (leading && (*p == '\'' || *p == '"') && p[1] && p[2] == *p) {
        leading_fill = p[1];
        p += 3;
    } else if (leading && *p && !ascii_alpha((unsigned char)*p) && (p[1] == 'L' || p[1] == 'R')) {
        leading_fill = *p++;
    }
    if (*p != 'L' && *p != 'R') return NULL;
    char align = *p++;
    int precision = -1, scale = -1, zero = 0, thousands = 0, dollar = 0, franc = 0, extended = 0, cut = 0;
    char credit = 0, fill = leading_fill ? leading_fill : ' ', ampersand_fill = 0;
    if (ascii_digit((unsigned char)*p)) precision = *p++ - '0';
    if (precision >= 0 && ascii_digit((unsigned char)*p)) { scale = *p++ - '0'; extended = 1; }
    /* The options, in any order, as FormatString::CompileFormat reads them
       in TAFC PB201214 (TAFC-DEEP-DIVE.md, tests/tafc/fmt-options.b): T
       cuts the decimals where the others round, so FMT(1234.567, 'R2T') is
       1234.56; Z, T, C, D and E may be lower case, N and M not; the last
       of C, D, E, M and N wins; the decimals may follow any option, as in
       '25R,2' and 'R$2'. T alone does not make the value a number. */
    for (; *p && !strchr("#%*", *p); ++p) {
        if (*p == 'T' || *p == 't') {
            cut = 1;
            continue;
        }
        if (ascii_digit((unsigned char)*p) && precision < 0 && extended) {
            precision = *p - '0';
            if (ascii_digit((unsigned char)p[1])) scale = *++p - '0';
        }
        else if (*p == 'Z' || *p == 'z') zero = 1;
        else if (*p == ',') thousands = 1;
        else if (*p == '$') dollar = 1;
        else if (*p == 'F') franc = 1; /* a second $: 'R2F$' gives $$1234.57 */
        else if (strchr("BCDEMN", *p)) credit = *p;
        else if (strchr("cde", *p)) credit = (char)(*p - 'a' + 'A');
        else if (*p == '&' && p[1]) ampersand_fill = *++p;
        else return NULL;
        extended = 1;
    }
    if (*p) {
        fill = *p == '%' ? '0' : *p == '*' ? '*' : ' ';
        ++p;
        if (!ascii_digit((unsigned char)*p) || leading_fill) return NULL;
        while (ascii_digit((unsigned char)*p)) {
            if (width > (SIZE_MAX - 9) / 10) fail("FMT width too large");
            width = width * 10 + (size_t)(*p++ - '0');
        }
        if (*p || !width) return NULL;
    }
    if (leading) {
        if (width) return NULL;
        width = leading;
    }
    if (ampersand_fill) fill = ampersand_fill;
    if (!extended && !cut) return NULL;
    if (cut && precision >= 0) extended = 1;
    struct decimal n;
    /* Blanks alone are as '', and commas in a number are dropped:
       FMT(' ', 'R2') is 0.00, FMT('1,234', 'R2') 1234.00 (TAFC PB201214,
       tests/tafc/conversion-text.b). */
    int empty = !text[strspn(text, " ")];
    if (empty && align == 'L' && leading_digits != 1) {
        /* '' stays '' under L with no width and is the fill in a width,
           but in a leading width of one digit it is 0, as under R:
           FMT('', '12L2,') is 12 blanks, FMT('', 'L2,#8') 8 blanks and
           FMT('', '6L2,') "0.00  " (tests/tafc/fmt-rare-elements.b). */
        char *blank = allocate(width);
        memset(blank, fill, width);
        blank[width] = '\0';
        return blank;
    }
    const char *original = text;
    text = empty ? "0" : lone_number(without_commas(text));
    /* Z gives '' for zero and drops leading zeros; otherwise the number
       stays as written. */
    int number_read = extended && fmt_number(&text, &n);
    if (!number_read) text = original;
    while (zero && number_read && n.digits && *n.whole == '0') {
        ++n.whole;
        --n.digits;
    }
    if (!number_read) {
        /* Text that is not a number is only justified in the width. */
        size_t length = strlen(text);
        if (leading) return wrap_blocks(text, width, align, fill);
        if (length == width || !width) return text;
        if (length > width) {
            /* A #, % or * width cuts text as it cuts a number:
               FMT('Hello World', 'L2,#8') is "Hello Wo". */
            char *kept = allocate(width);
            memcpy(kept, align == 'R' ? text + (length - width) : text, width);
            kept[width] = '\0';
            return kept;
        }
        char *out = allocate(width);
        memset(out, fill, width);
        memcpy(out + (align == 'R' ? width - length : 0), text, length);
        out[width] = '\0';
        return out;
    }
    if (scale >= 0) {
        /* Descale: the scaling digit m moves the decimal point m less the
           PRECISION places to the left, so to the right when m is the
           smaller: under PRECISION 4 FMT(123456, 'R22') is 12345600.00 and
           FMT(123456, 'R26') 1234.56 (TAFC PB201214,
           tests/tafc/snippet-sweep-functions.b). */
        size_t digits = n.digits + n.places;
        long shift = (long)scale - (jbc_precision < 0 ? 4 : jbc_precision);
        long point = (long)n.digits - shift;
        size_t pad = point < 0 ? (size_t)-point : 0;
        size_t tail = point > (long)digits ? (size_t)point - digits : 0;
        size_t total = pad + digits + tail, whole = (size_t)(point < 0 ? 0 : point);
        char *shifted = allocate(total + 3), *w = shifted;
        if (n.sign < 0) *w++ = '-';
        for (size_t i = 0; i < total; ++i) {
            if (i == whole) { if (!whole) *w++ = '0'; *w++ = '.'; }
            size_t k = i - pad;
            *w++ = i < pad || k >= digits ? '0' : k < n.digits ? n.whole[k] : n.fraction[k - n.digits];
        }
        *w = '\0';
        text = shifted;
        fmt_number(&text, &n);
        while (zero && n.digits && *n.whole == '0') {
            ++n.whole;
            --n.digits;
        }
    }
    int negative = n.sign < 0;
    n.sign = 1;
    if (cut && precision >= 0 && n.places > (size_t)precision) n.places = (size_t)precision;
    const char *number = fmt_decimal(n, precision < 0 ? 0 : (size_t)precision);
    if (precision < 0 && n.places) number = fmt_decimal(n, n.places);
    int is_zero = number[strspn(number, "0.")] == '\0';
    /* Z leaves nothing of a zero, no $ and no sign code either. */
    if (zero && is_zero) { negative = 0; number = ""; dollar = 0; franc = 0; credit = 'N'; }
    /* Group the whole digits in threes. */
    size_t len = strlen(number), whole = strcspn(number, ".");
    size_t commas = thousands && whole > 3 ? (whole - 1) / 3 : 0;
    char *body = allocate(len + commas + 1), *b = body;
    for (size_t i = 0; i < len; ++i) {
        if (i && i < whole && commas && (whole - i) % 3 == 0) *b++ = ',';
        *b++ = number[i];
    }
    *b = '\0';
    const char *before = negative && !credit ? "-" : "";
    const char *after = "";
    switch (credit) {
    case 'C': after = negative ? "CR" : "  "; break;
    case 'D': after = negative ? "  " : "DB"; break;
    case 'B': after = negative ? "DB" : "  "; break;
    case 'M': after = negative ? "-" : " "; break;
    case 'E': before = negative ? "<" : " "; after = negative ? ">" : " "; break;
    default: break; /* N: no minus sign at all */
    }
    /* $ comes before the minus sign and before E's bracket: $-7.00, $<7.00>. */
    size_t used = strlen(before) + (dollar ? 1 : 0) + (franc ? 1 : 0) + strlen(body) + strlen(after);
    char *joined = allocate(used);
    sprintf(joined, "%s%s%s%s%s", dollar ? "$" : "", franc ? "$" : "", before, body, after);
    if (leading && used > width) return wrap_blocks(joined, width, align, fill);
    /* A #, % or * width keeps the end of a longer result under R and its
       start under L: FMT('0001234', 'R2,$#12') is 0,001,234.00. */
    if (width && used > width) {
        char *cut = allocate(width);
        memcpy(cut, align == 'R' ? joined + (used - width) : joined, width);
        cut[width] = '\0';
        return cut;
    }
    size_t total = used > width ? used : width;
    char *out = allocate(total), *o = out;
    size_t padding = total - used;
    if (align == 'R') { memset(o, fill, padding); o += padding; }
    o += sprintf(o, "%s", joined);
    if (align == 'L') { memset(o, fill, padding); o += padding; }
    *o = '\0';
    return out;
}

/* G{n}cx: x groups delimited by c after skipping n, as in the guide's
   OCONV('LONG STRING TO BE SPLIT', 'G1 3') = STRING TO BE. nothing is set
   when the text ends before the first group wanted, which OCONV and ICONV
   report as STATUS() 1; an empty group with a delimiter after it is not
   that (TAFC PB201214, tests/tafc/conversion-tests-input.b). */
static const char *group_extract(const char *text, const char *mask, int *nothing)
{
    *nothing = 0;
    const char *p = mask + 1;
    size_t skip = 0, take = 0;
    while (ascii_digit((unsigned char)*p)) skip = skip * 10 + (size_t)(*p++ - '0');
    char delimiter = *p;
    if (!delimiter || ascii_digit((unsigned char)delimiter)) return NULL;
    ++p;
    if (!ascii_digit((unsigned char)*p)) return NULL;
    while (ascii_digit((unsigned char)*p)) take = take * 10 + (size_t)(*p++ - '0');
    if (*p || !take) return NULL;
    const char *start = text;
    for (size_t i = 0; i < skip; ++i) {
        start = strchr(start, delimiter);
        if (!start) {
            *nothing = 1;
            return "";
        }
        ++start;
    }
    *nothing = !*start;
    const char *end = start;
    for (size_t i = 0; i < take; ++i) {
        const char *next = strchr(end, delimiter);
        if (!next) { end += strlen(end); break; }
        end = i + 1 < take ? next + 1 : next;
    }
    size_t length = (size_t)(end - start);
    char *out = allocate(length);
    memcpy(out, start, length);
    out[length] = '\0';
    return out;
}

/* A mask of two digits n and m, as T24's '30' and '29': a number with a
   point is rounded to n places; a whole number first has its digits
   shifted by the precision less m, as text, so that leading zeros stay:
   at the default precision of 4, FMT(5, '30') is 50000.000, FMT('007',
   '22') 00700.00 and FMT(1234567890123, '29') 12345678.90
   (TAFC PB201214, tests/tafc/fmt-t24-masks.b). */
static const char *fmt_two_digits(const char *text, struct decimal n, int places, int scale)
{
    if (strchr(text, '.')) return fmt_number_text(n, (size_t)places);
    const char *digits = text + (*text == '-' || *text == '+');
    int negative = *text == '-';
    int shift = (jbc_precision < 0 ? 4 : jbc_precision) - scale;
    size_t length = strlen(digits);
    size_t right = shift < 0 ? (size_t)-shift : 0;
    size_t left = shift > 0 ? (size_t)shift : 0;
    /* whole holds the digits before the point, fraction those after it. */
    size_t whole_length = length > right ? length - right + left : 1;
    char *whole = allocate(whole_length + 1);
    char *fraction = allocate(right + (size_t)places + 1);
    if (length > right) {
        memcpy(whole, digits, length - right);
        memset(whole + length - right, '0', left);
        memcpy(fraction, digits + length - right, right);
    } else {
        whole[0] = '0';
        memset(fraction, '0', right - length);
        memcpy(fraction + right - length, digits, length);
    }
    whole[whole_length] = '\0';
    size_t fraction_length = right;
    if (fraction_length < (size_t)places) memset(fraction + fraction_length, '0', (size_t)places - fraction_length);
    int carry = fraction_length > (size_t)places && fraction[places] >= '5';
    for (size_t i = (size_t)places; carry && i-- > 0;) {
        if (fraction[i] == '9') fraction[i] = '0';
        else { ++fraction[i]; carry = 0; }
    }
    for (size_t i = whole_length; carry && i-- > 0;) {
        if (whole[i] == '9') whole[i] = '0';
        else { ++whole[i]; carry = 0; }
    }
    fraction[places] = '\0';
    char *out = allocate(whole_length + (size_t)places + 3);
    sprintf(out, "%s%s%s%s%s", negative ? "-" : "", carry ? "1" : "", whole, places ? "." : "", fraction);
    return out;
}

const char *jbc_oconv(const char *value, const char *mask, const char *file, int line, int column);

static const char *fmt_mask(const char *text, const char *mask, const char *file, int line, int column);

/* FMT sets STATUS() 0 for a mask that starts as a format does, with a
   width, L, R, T or a pattern, and for an MD, MR or ML code; for any other
   mask it sets 1 and then converts as OCONV does, which leaves the 1 for
   the codes that leave STATUS() alone: after FMT(X, 'MCU') it is 1 (TAFC
   PB201214, tests/tafc/fmt-status.b). */
const char *jbc_fmt(const char *text, const char *mask, const char *file, int line, int column)
{
    struct md_mask md;
    int format = ascii_digit((unsigned char)*mask) || (*mask && strchr("LRTlrt#%*(", *mask));
    last_file_status = format || (*mask && md_parse(mask, &md)) ? 0 : 1;
    return fmt_mask(text, mask, file, line, column);
}

static int fmt_justification(char c)
{
    return c && strchr("LRTUQlrtuq", c) != NULL;
}

/* The end of the options at p, which FormatString::CompileFormat reads in
   any order: the decimals and the scaling once, as one or two digits, and
   the letters and signs. */
static const char *fmt_options_end(const char *p)
{
    int digits = 0;
    for (;; ++p) {
        if (ascii_digit((unsigned char)*p)) {
            if (digits++) break;
            if (ascii_digit((unsigned char)p[1])) ++p;
        } else if (*p == '&' && p[1]) {
            ++p;
        } else if (!*p || !strchr(",$FZzTtNMDdCcBEe", *p)) {
            break;
        }
    }
    return p;
}

/* Rewrite the options at p to w: f and the pound sign, as byte 163 or
   as its two UTF-8 bytes, are F, a second $ (tests/tafc/fmt-pound.b); <
   is E; b is B; P and p change nothing and go. Returns the end of what
   was read. */
static const char *fmt_canonical_options(const char *p, char **w)
{
    for (; *p; ++p) {
        if ((unsigned char)*p == 0xC2 && (unsigned char)p[1] == 0xA3) ++p;
        if (*p == 'f' || (unsigned char)*p == 0xA3) *(*w)++ = 'F';
        else if (*p == '<') *(*w)++ = 'E';
        else if (*p == 'b') *(*w)++ = 'B';
        else if (*p == 'P' || *p == 'p') continue;
        else if (*p == '&' && p[1]) { *(*w)++ = *p++; *(*w)++ = *p; }
        else if (ascii_digit((unsigned char)*p) || strchr(",$FZzTtNMDdCcBEe", *p)) *(*w)++ = *p;
        else break;
    }
    return p;
}

/* The spellings FormatString::CompileFormat reads in TAFC PB201214 that
   mean what another one does, rewritten to that one
   (TAFC-DEEP-DIVE.md, section 3; tests/tafc/fmt-rare-elements.b): the
   justification in lower case; Q and QR, which are R, and QL, which is L,
   after a width; and the options fmt_canonical_options names. U stays:
   fmt_mask pads for it. The mask itself comes back when nothing changes. */
static const char *fmt_canonical(const char *mask)
{
    const char *p = mask + strspn(mask, "0123456789");
    size_t digits = (size_t)(p - mask);
    if ((*p == '\'' || *p == '"') && p[1] && p[2] == *p) p += 3;
    else if (digits && *p && !ascii_alpha((unsigned char)*p) && !ascii_digit((unsigned char)*p)
             && fmt_justification(p[1]))
        ++p;
    if (!fmt_justification(*p) || (!digits && strchr("UQuq", *p))) return mask;
    char *out = allocate(strlen(mask) + 1), *w = out;
    memcpy(w, mask, (size_t)(p - mask));
    w += p - mask;
    char align = (char)(*p >= 'a' ? *p - 'a' + 'A' : *p);
    ++p;
    if (align == 'Q') {
        align = *p == 'L' ? 'L' : 'R';
        if (*p == 'L' || *p == 'R') ++p;
    }
    *w++ = align;
    p = fmt_canonical_options(p, &w);
    strcpy(w, p);
    return strcmp(out, mask) ? out : mask;
}

static const char *fmt_blanks(size_t width, char fill)
{
    if (width == SIZE_MAX) fail("FMT width too large");
    char *out = allocate(width);
    memset(out, fill, width);
    out[width] = '\0';
    return out;
}

static const char *fmt_mask(const char *text, const char *mask, const char *file, int line, int column)
{
    /* An empty mask returns the value unchanged (TAFC PB201214). */
    if (!*mask) return text;
    /* U alone is no format: the value comes back, with STATUS() 1. */
    if (!strcmp(mask, "U") || !strcmp(mask, "u")) return text;
    size_t width_digits = strspn(mask, "0123456789");
    int blank_value = !text[strspn(text, " ")];
    if (width_digits) {
        const char *u = mask + width_digits, *q = mask;
        size_t width = read_decimal_count(&q, u);
        char fill = ' ';
        if ((*u == '\'' || *u == '"') && u[1] && u[2] == *u) { fill = u[1]; u += 3; }
        else if (*u && fmt_justification(u[1]) && !ascii_alpha((unsigned char)*u)) fill = *u++;
        /* Under Q a blank value is blank in a width of two digits and 0
           in any other: FMT('', '10Q') is 10 blanks, FMT('', '4Q') "   0". */
        if ((*u == 'Q' || *u == 'q') && blank_value) {
            if (width_digits == 2) return fmt_blanks(width, fill);
            text = "0";
        }
        if (*u == 'U' || *u == 'u') {
            /* U justifies to the left and neither cuts nor wraps:
               FMT('Hello World', '10U') is the text. A blank value with
               decimals is 0 but in a width of two digits, as under L. */
            char *options = allocate(strlen(u) + 1), *w = options;
            *w++ = 'L';
            const char *rest = fmt_canonical_options(u + 1, &w);
            int decimals = 0;
            for (const char *d = options + 1; d < w; ++d) decimals |= ascii_digit((unsigned char)*d);
            strcpy(w, rest);
            if (blank_value && decimals && width_digits != 2) text = "0";
            const char *inner = fmt_mask(text, options, file, line, column);
            size_t length = strlen(inner);
            if (length >= width) return inner;
            char *out = (char *)fmt_blanks(width, fill);
            memcpy(out, inner, length);
            return out;
        }
    }
    const char *canonical = fmt_canonical(mask);
    int justified = canonical != mask || fmt_justification(mask[width_digits])
                    || (mask[width_digits] && fmt_justification(mask[width_digits + 1]));
    mask = canonical;
    if (width_digits && width_digits <= 2 && mask[width_digits] && !justified) {
        /* Digits and options with no justification, as '10D' and '2,':
           the digits format the number as they do alone and the options
           then mark it; text stays as it is. */
        char *options = allocate(strlen(mask) + 1), *w = options;
        *w++ = 'R';
        const char *rest = fmt_canonical_options(mask + width_digits, &w);
        *w = '\0';
        int letters = 1;
        for (const char *d = mask + width_digits; *d; ++d) letters &= !ascii_digit((unsigned char)*d);
        if (!*rest && letters) {
            char *digits = allocate(width_digits);
            memcpy(digits, mask, width_digits);
            digits[width_digits] = '\0';
            if (blank_value && width_digits == 2) return "";
            const char *number = fmt_mask(text, digits, file, line, column);
            struct decimal n;
            if (!*number || !parse_decimal(number, &n) || !options[1]) return number;
            const char *marked = numeric_format(number, options);
            return marked ? marked : number;
        }
    }
    struct md_mask md;
    if (md_parse(mask, &md)) return md_output(text, &md);
    const char *converted = mc_conversion(text, mask, file, line, column);
    if (converted) return converted;
    if (strcmp(mask, "MX") == 0) return hex_bytes(text);
    if ((converted = pattern_format(text, mask))) return converted;
    if ((converted = numeric_format(text, mask))) return converted;
    int nothing;
    if (*mask == 'G' && (converted = group_extract(text, mask, &nothing))) return converted;
    /* The guide's FMT table: D and M masks are dates and times, as OCONV
       formats them, as in FMT(16376, 'D4/') = 10/31/2012. */
    if (*mask == 'D' || strncmp(mask, "MT", 2) == 0) return jbc_oconv(text, mask, file, line, column);
    const char *p = mask;
    /* A mask of one digit rounds to that many decimals, '' as 0
       (TAFC PB201214, tests/tafc/fmt-masks.b). */
    if (ascii_digit((unsigned char)*mask) && !mask[1]) {
        struct decimal n;
        /* Blanks alone are 0 too, and commas in a number are dropped:
           FMT(' ', '8') is 0.00000000 (tests/tafc/conversion-input.b). */
        const char *number = text[strspn(text, " ")] ? lone_number(without_commas(text)) : "0";
        if (!fmt_number(&number, &n)) return text;
        return fmt_number_text(n, (size_t)(*mask - '0'));
    }
    int wrap = ascii_digit(*p);
    char fill = ' ';
    size_t width = 0;
    if (wrap) {
        width = read_decimal_count(&p, mask + strlen(mask));
        if ((*p == '\'' || *p == '"') && p[1] && p[2] == *p) {
            fill = p[1];
            p += 3;
        } else if (*p && !ascii_alpha((unsigned char)*p) && !ascii_digit((unsigned char)*p)
                   && (p[1] == 'L' || p[1] == 'R' || p[1] == 'T')) {
            /* A fill character before the justification: '40=L', '18.L'. */
            fill = *p++;
        }
    }
    /* T alone leaves the value, as L and R alone do (tests/tafc/fmt-status.b). */
    if (!strcmp(mask, "T")) return text;
    if (*p != 'L' && *p != 'R' && !(wrap && *p == 'T')) goto unsupported;
    char align = *p++;
    int precision = -1;
    if (ascii_digit(*p)) precision = *p++ - '0';
    if (!wrap && (*p == '%' || *p == '#' || *p == '*')) {
        fill = *p == '%' ? '0' : (*p == '#' ? ' ' : '*');
        ++p;
        if (!ascii_digit(*p)) goto unsupported;
        width = read_decimal_count(&p, mask + strlen(mask));
        /* A width of 0, as T24's 'L%' : decimals with none, leaves the
           value as it is (TAFC PB201214, tests/tafc/fmt-masks.b). */
        if (!width && !*p) return text;
        if (!width) goto unsupported;
    }
    /* A width of 0 leaves the value: FMT('abc', '0R') is abc
       (tests/tafc/fuzz-batch-1.b). */
    if (wrap && !width && !*p) return text;
    if (*p || (wrap && !width)) goto unsupported;
    if (width == SIZE_MAX) numeric_error(file, line, column, "FMT width too large");
    struct decimal n;
    /* '' is 0 to a precision and blank in a width: FMT('', 'R6') is
       0.000000 and FMT('', '30L') 30 spaces (tests/tafc/fmt-t24-masks.b). */
    if (precision >= 0) {
        /* Blanks alone are as '', and commas in a number are dropped:
           FMT(' ', 'R2') is 0.00, FMT('', 'L2') '' and FMT('1,234', 'L2')
           1234.00 (TAFC PB201214, tests/tafc/conversion-text.b).
           A blank value is 0 under R; under L and T it is '' with no
           width, the fill in a width and 0 in a leading width of one
           digit: FMT('', '12T2') is 12 blanks, FMT('', 'L2%5') 00000 and
           FMT('', '4L2') 0.00 (tests/tafc/fmt-rare-elements.b). */
        int stays = blank_value && align != 'R' && width_digits != 1;
        if (stays && !width) return "";
        if (blank_value) text = stays ? "" : "0";
        const char *number = stays ? "" : lone_number(without_commas(text));
        if (*number && fmt_number(&number, &n)) text = fmt_number_text(n, (size_t)precision);
    }
    if (!width) return text;
    size_t length = strlen(text);
    const char *end = text + length;
    size_t blocks = wrap && length ? 1 + (length - 1) / width : 1;
    if (align == 'T') {
        /* T pads with blanks whatever the fill: FMT(' aa bbbb ', "5'.'T")
           is aa   ]bbbb  (TAFC PB201214, tests/snippets/fmt-text.b). */
        fill = ' ';
        text = skip_wrap_spaces(text, end);
        blocks = 1;
        for (const char *start = text; start < end;) {
            word_wrap_line(start, end, width, &start);
            if (start < end) ++blocks;
        }
    }
    if (width > (SIZE_MAX - (blocks - 1)) / blocks)
        numeric_error(file, line, column, "FMT result too large");
    if (wrap && align != 'T') return wrap_blocks(text, width, align, fill);
    char *out = allocate(blocks * width + (blocks - 1));
    char *write = out;
    if (!wrap && length > width && align == 'R') text += length - width;
    for (size_t i = 0; i < blocks; ++i) {
        size_t remaining = (size_t)(end - text);
        size_t used = remaining < width ? remaining : width;
        const char *next = text + used;
        if (align == 'T') used = word_wrap_line(text, end, width, &next);
        memset(write, fill, width);
        memcpy(write + (align == 'R' ? width - used : 0), text, used);
        write += width;
        text = next;
        if (i + 1 < blocks) *write++ = (char)251;
    }
    *write = '\0';
    return out;

unsupported:
    {
        /* A pattern after options, or after a width or digits: the value
           is formatted by what stands before the pattern, the pattern
           takes that, and a width then justifies the result:
           FMT(1234567, 'R2,#3-#4') is ",56-7.00", FMT(1234567, '10R#5')
           "     34567" and FMT('abc', '10**R') "abR"
           (tests/tafc/fmt-patterns.b). */
        const char *q = mask + width_digits, *just;
        if ((*q == '\'' || *q == '"') && q[1] && q[2] == *q && (q[3] == 'L' || q[3] == 'R')) q += 3;
        else if (width_digits && *q && !ascii_alpha((unsigned char)*q) && (q[1] == 'L' || q[1] == 'R')) ++q;
        just = q;
        char side = 'L';
        if (*q == 'L' || *q == 'R' || (*q == 'T' && !width_digits)) {
            side = *q++;
            q = fmt_options_end(q);
        }
        if (*q && strchr("#%*(\\", *q) && (q > just || width_digits)) {
            const char *from = q > just ? just : mask;
            size_t head = (size_t)(q - from);
            char *before = allocate(head);
            memcpy(before, from, head);
            before[head] = '\0';
            /* T with options before a pattern formats as L does. */
            if (side == 'T') before[0] = 'L';
            const char *value = q == just && blank_value ? "" : text;
            if (head > 1 || q == just) value = fmt_mask(value, before, file, line, column);
            value = fmt_pattern_apply(value, q, q + strlen(q), side);
            if (q == just || !width_digits) return value;
            size_t outer_length = (size_t)(just - mask);
            char *outer = allocate(outer_length + 1);
            memcpy(outer, mask, outer_length);
            outer[outer_length] = side;
            outer[outer_length + 1] = '\0';
            return fmt_mask(value, outer, file, line, column);
        }
        /* Text after the options is the result: 'R1,5' gives 5 and
           'R2$,ab' ab. */
        if (just == mask && q > mask && *q) return q;
    }
    /* TAFC PB201214 formats with a mask that starts with no FMT code, such
       as '|', '@ID' or INTEREST from T24's X 'text' typos, as ''
       (tests/tafc/fmt-masks.b). */
    if (!ascii_digit((unsigned char)*mask) && *mask != '\'' && *mask != '"' && *mask != '('
        && (!ascii_alpha((unsigned char)*mask) || !strchr("LRTDMG", *mask)))
        return "";
    /* More T24 typos (tests/tafc/fmt-typos.b): a mask of digits leaves
       text and '' as they are, and two digits round a number to the first
       one's places ('24' gives 1.50), and L, R or T before text that is no FMT
       code gives that text: 'LIMIT' is IMIT, 'RT.SC.DOC.STATUS'
       .SC.DOC.STATUS. */
    if (!mask[strspn(mask, "0123456789")]) {
        struct decimal n;
        if (strlen(mask) == 2) {
            const char *number = text;
            if (!*text || !fmt_number(&number, &n)) return text;
            return fmt_two_digits(number, n, mask[0] - '0', mask[1] - '0');
        }
        if (!*text || !parse_decimal(text, &n)) return text;
        /* Longer masks scale the number: FMT(7, '100200') is 70000.0. */
    }
    const char *rest = mask + strspn(mask, "LRT");
    if (rest > mask && (ascii_alpha((unsigned char)*rest) || *rest == '.')) return rest;
    /* Other masks TAFC PB201214 does not stop on (tests/tafc/fmt-odd-masks.b):
       a fill with no count is one column ('R%' gives the last digit, 'R2,%'
       the last of 42.00), a width of 0 leaves the text, and characters it
       cannot read are printed in place of the result ('R2Q' gives Q,
       "3'xx'R" gives 'xx'R). */
    size_t prefix = strspn(mask, "LRT");
    prefix += strspn(mask + prefix, "0123456789,");
    if (mask[prefix] && strchr("%#*", mask[prefix]) && !mask[prefix + 1])
        return fmt_mask(text, jbc_concat(mask, "1"), file, line, column);
    if (!mask[strspn(mask, "0")] || (mask[0] == '0' && !mask[1 + strspn(mask + 1, "0")]))
        return text;
    if (mask[strspn(mask, "0")] == 'T' && strspn(mask, "0") && !mask[strspn(mask, "0") + 1])
        return text;
    return mask + prefix;
}

static int ascii_alpha(unsigned char c)
{
    return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
}

const char *jbc_alpha(const char *text)
{
    if (!*text) return "0";
    for (; *text; ++text)
        if (!ascii_alpha((unsigned char)*text)) return "0";
    return "1";
}

const char *jbc_isdigit(const char *text)
{
    if (!*text) return "0";
    for (; *text; ++text)
        if (!ascii_digit((unsigned char)*text)) return "0";
    return "1";
}

const char *jbc_isalnum(const char *text)
{
    if (!*text) return "0";
    for (; *text; ++text)
        if (!ascii_alpha((unsigned char)*text) && !ascii_digit((unsigned char)*text)) return "0";
    return "1";
}

static int ascii_space(unsigned char c)
{
    return c == ' ' || (c >= '\t' && c <= '\r');
}

const char *jbc_isupper(const char *text)
{
    if (!*text) return "0";
    for (; *text; ++text)
        if (*text < 'A' || *text > 'Z') return "0";
    return "1";
}

const char *jbc_islower(const char *text)
{
    if (!*text) return "0";
    for (; *text; ++text)
        if (*text < 'a' || *text > 'z') return "0";
    return "1";
}

const char *jbc_isspace(const char *text)
{
    if (!*text) return "0";
    for (; *text; ++text)
        if (!ascii_space((unsigned char)*text)) return "0";
    return "1";
}

/* Extended patterns are prime's: codes A, N and X in either case, n-mX
   ranges and "..." for any run of bytes. jbase MATCHES has the codes A, N,
   C and X in upper case only. MATCHFIELD uses extended patterns in both
   emulations, as TAFC PB201214 does. */
static int pattern_extended = 1;

static char pattern_code(char c)
{
    if (pattern_extended) {
        char upper = (char)(c >= 'a' && c <= 'z' ? c - 'a' + 'A' : c);
        return upper && strchr("ANX", upper) ? upper : 0;
    }
    return c && strchr("ANCX", c) ? c : 0;
}

static int pattern_ellipsis(const char *p, const char *end)
{
    return pattern_extended && end - p >= 3 && memcmp(p, "...", 3) == 0;
}

static int pattern_byte(unsigned char c, char kind)
{
    switch (kind) {
    case 'A': return ascii_alpha(c);
    case 'N': return ascii_digit(c);
    case 'C': return ascii_alpha(c) || ascii_digit(c);
    default:  return 1; /* X */
    }
}

struct match_span {
    size_t start, length;
};

/* reachable[i] means the preceding pattern matched exactly the first i bytes.
   Keep one row per pattern component so adjacent variable counts can share
   a run of input bytes without recursive backtracking. */
static int match_alternative(const char *text, size_t n, const char *p, const char *end,
                             char *reachable, char *next, size_t field,
                             struct match_span *spans, struct match_span *result)
{
    size_t component = 0;
    struct match_span *next_spans = spans ? spans + n + 1 : NULL;
    memset(reachable, 0, n + 1);
    reachable[0] = 1;
    while (p < end) {
        const char *literal = p;
        size_t literal_length = 0;
        size_t low = 0, high = 0;
        char kind = 0;
        if (pattern_ellipsis(p, end)) {
            p += 3;
            kind = 'X';
            high = SIZE_MAX;
        } else if (*p == '\'' || *p == '"') {
            char quote = *p++;
            literal = p;
            const char *close = memchr(p, quote, (size_t)(end - p));
            if (!close) return 0;
            p = close + 1;
            literal_length = (size_t)(close - literal);
        } else if (ascii_digit(*p)) {
            low = read_decimal_count(&p, end);
            high = low ? low : SIZE_MAX;
            /* n-mX ranges are prime pattern syntax; jbase reads them as
               text, so "2-4N" does not match "2022". */
            if (pattern_extended && end - p >= 2 && *p == '-' && ascii_digit(p[1])) {
                const char *after = p + 1;
                size_t upper = read_decimal_count(&after, end);
                if (after < end && pattern_code(*after)) {
                    p = after;
                    high = upper;
                }
            }
            if (p < end && pattern_code(*p)) kind = pattern_code(*p++);
            else literal_length = (size_t)(p - literal);
        } else {
            do { ++p; } while (p < end && !ascii_digit(*p) && *p != '\'' && *p != '"' &&
                               !pattern_ellipsis(p, end));
            literal_length = (size_t)(p - literal);
        }

        ++component;
        if (!kind && literal_length > n) return 0;
        size_t run = 0, start = 0;
        int have_start = 0;
        for (size_t i = 0; i <= n; ++i) {
            if (kind) {
                if (i && pattern_byte((unsigned char)text[i - 1], kind)) ++run;
                else { run = 0; have_start = 0; }
                if (run >= low && reachable[i - low]) {
                    start = i - low;
                    have_start = 1;
                }
                next[i] = have_start && i - start <= high;
            } else {
                start = i >= literal_length ? i - literal_length : 0;
                next[i] = i >= literal_length && reachable[start] &&
                          memcmp(text + start, literal, literal_length) == 0;
            }
            if (field && component >= field && next[i]) {
                next_spans[i] = component == field ? (struct match_span){start, i - start} : spans[start];
            }
        }
        struct match_span *previous_spans = spans;
        spans = next_spans;
        next_spans = previous_spans;
        char *swap = reachable;
        reachable = next;
        next = swap;
    }
    if (reachable[n] && field && field <= component) *result = spans[n];
    return reachable[n];
}

static const char *match_pattern(const char *text, const char *pattern, size_t field)
{
    pattern_extended = jbc_emulation_prime || field;
    size_t n = strlen(text);
    char *rows = calloc(n + 1, 2);
    struct match_span *spans = field ? calloc(n + 1, 2 * sizeof *spans) : NULL;
    if (!rows || (field && !spans)) fail("out of memory");
    struct match_span result = {0, 0};
    int matched;
    do {
        const char *mark = strchr(pattern, 253);
        const char *end = mark ? mark : pattern + strlen(pattern);
        matched = match_alternative(text, n, pattern, end, rows, rows + n + 1, field, spans, &result);
        if (!mark) break;
        pattern = mark + 1;
    } while (!matched);
    free(rows);
    free(spans);
    if (!field) return matched ? "1" : "0";
    if (!result.length) return "";
    char *value = allocate(result.length);
    memcpy(value, text + result.start, result.length);
    value[result.length] = '\0';
    return value;
}

const char *jbc_matches(const char *text, const char *pattern)
{
    return match_pattern(text, pattern, 0);
}

const char *jbc_matchfield(const char *text, const char *pattern, const char *field,
                           const char *file, int line, int column)
{
    (void)file, (void)line, (void)column;
    struct decimal index;
    /* A fraction truncates and text is 0 (TAFC PB201214). */
    if (!parse_decimal(field, &index) || index_value(field) <= 0
        || !*text || !*pattern)
        return "";
    errno = 0;
    uintmax_t position = strtoumax(field, NULL, 10);
    if (errno || position > SIZE_MAX) return "";
    return match_pattern(text, pattern, (size_t)position);
}

static int leap_year(int year)
{
    return year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
}

/* Zero-based Gregorian ordinal of the jBC epoch, 1967-12-31. */
enum { JBC_DATE_EPOCH = 718430 };

static const struct tm *read_local_clock(void)
{
    time_t now = time(NULL);
    return now == (time_t)-1 ? NULL : localtime(&now);
}

static const struct tm *local_clock(const char *file, int line, int column, const char *error)
{
    const struct tm *today = read_local_clock();
    if (!today) numeric_error(file, line, column, error);
    return today;
}

static const char *time_from_clock(const struct tm *now)
{
    return size_value(now->tm_hour * 3600 + now->tm_min * 60 + now->tm_sec);
}

/* UTF.setTime fixes what TIME() returns (seconds past midnight), else ''. */
static char jbc_fixed_time[12];

const char *jbc_time(const char *file, int line, int column)
{
    if (jbc_fixed_time[0]) return jbc_fixed_time;
    return time_from_clock(local_clock(file, line, column, "TIME cannot read local time"));
}

#ifdef JBC_TIMESTAMP
const char *jbc_timestamp(const char *file, int line, int column)
{
    struct timespec now;
    if (clock_gettime(CLOCK_REALTIME, &now) != 0)
        numeric_error(file, line, column, "TIMESTAMP cannot read the UTC clock");
    intmax_t seconds = now.tv_sec;
    long fraction = now.tv_nsec;
    int negative = seconds < 0;
    if (negative && fraction) {
        /* POSIX normalizes the fractional part to a positive value. */
        ++seconds;
        fraction = 1000000000L - fraction;
    }
    uintmax_t magnitude = seconds < 0 ? (uintmax_t)(-(seconds + 1)) + 1 : (uintmax_t)seconds;
    char text[sizeof(intmax_t) * CHAR_BIT + 12];
    snprintf(text, sizeof text, "%s%" PRIuMAX ".%09ld", negative ? "-" : "", magnitude, fraction);
    struct decimal value;
    if (!parse_decimal(text, &value))
        numeric_error(file, line, column, "invalid UTC clock value");
    limit_places(&value, jbc_precision < 0 ? 4 : jbc_precision);
    return fmt_decimal(value, value.places);
}
#endif

#ifdef JBC_TIMESTAMP
/* MAKETIMESTAMP, LOCALDATE, LOCALTIME and TIMEDIFF work in whole
   milliseconds of UTC time since 1970-01-01, internal date 732. */
enum { UNIX_EPOCH_ORDINAL = JBC_DATE_EPOCH + 732, UNIX_EPOCH_DATE = 732 };

static int64_t floor_div(int64_t a, int64_t b)
{
    int64_t q = a / b;
    return (a % b && (a < 0) != (b < 0)) ? q - 1 : q;
}

static int64_t milliseconds(const char *text, const char *what, const char *file, int line, int column)
{
    struct decimal n;
    if (!parse_decimal(text, &n)) numeric_error(file, line, column, what);
    if (n.digits > 15) numeric_error(file, line, column, "time value out of range");
    int64_t value = 0;
    for (size_t i = 0; i < n.digits; ++i) value = value * 10 + (n.whole[i] - '0');
    value *= 1000;
    for (size_t i = 0, place = 100; i < n.places && place; ++i, place /= 10)
        value += (int64_t)(n.fraction[i] - '0') * (int64_t)place;
    return n.sign < 0 ? -value : value;
}

static const char *milliseconds_value(int64_t ms)
{
    int64_t whole = ms / 1000, part = ms % 1000;
    if (part < 0) part = -part;
    char *out = allocate(32);
    int n = snprintf(out, 32, "%s%" PRId64, ms < 0 && whole == 0 ? "-" : "", whole);
    if (part) {
        n += snprintf(out + n, (size_t)(32 - n), ".%03d", (int)part);
        while (out[n - 1] == '0') out[--n] = '\0';
    }
    return out;
}

struct zone_scope {
    int active;
    char *saved;
};

/* An empty zone is the process's own; another name is set as TZ for the
   conversion. WASI has no zone database, so its clock is UTC. */
static void enter_zone(const char *zone, struct zone_scope *scope, const char *file, int line, int column)
{
    scope->active = 0;
    scope->saved = NULL;
    if (!*zone) return;
#ifdef __wasi__
    if (strcmp(zone, "UTC") && strcmp(zone, "GMT"))
        numeric_error(file, line, column, "named time zones require a zone database");
#else
    const char *old = getenv("TZ");
    if (old) {
        scope->saved = malloc(strlen(old) + 1);
        if (!scope->saved) fail("out of memory");
        strcpy(scope->saved, old);
    }
    if (setenv("TZ", zone, 1) != 0) numeric_error(file, line, column, "cannot set the time zone");
    scope->active = 1;
    tzset();
#endif
}

static void leave_zone(struct zone_scope *scope)
{
#ifndef __wasi__
    if (!scope->active) return;
    if (scope->saved) setenv("TZ", scope->saved, 1);
    else unsetenv("TZ");
    free(scope->saved);
    tzset();
#else
    (void)scope;
#endif
}

/* Seconds that the current zone adds to UTC second t. */
static int64_t zone_offset(int64_t t, const char *file, int line, int column)
{
    time_t stamp = (time_t)t;
    struct tm local;
    if ((int64_t)stamp != t || !localtime_r(&stamp, &local))
        numeric_error(file, line, column, "time value out of range");
    int64_t years = local.tm_year + 1900 - 1;
    int64_t days = years * 365 + years / 4 - years / 100 + years / 400 + local.tm_yday - UNIX_EPOCH_ORDINAL;
    return days * 86400 + local.tm_hour * 3600 + local.tm_min * 60 + local.tm_sec - t;
}

const char *jbc_maketimestamp(const char *date, const char *time, const char *zone,
                              const char *file, int line, int column)
{
    /* The date and the time are cut to whole numbers: MAKETIMESTAMP(732,
       1.9, 'UTC') is 1 and MAKETIMESTAMP(732.9, 10, 'UTC') 10 (TAFC
       PB201214, tests/tafc/snippet-sweep-functions.b). */
    int64_t day = milliseconds(date, "MAKETIMESTAMP requires a numeric internal date", file, line, column) / 1000;
    int64_t clock = milliseconds(time, "MAKETIMESTAMP requires a numeric internal time", file, line, column) / 1000;
    int64_t seconds = (day - UNIX_EPOCH_DATE) * 86400 + clock;
    struct zone_scope scope;
    enter_zone(zone, &scope, file, line, column);
    /* Find the UTC second whose local reading is this one; the second pass
       settles a guess that crossed a daylight saving change. */
    int64_t utc = seconds - zone_offset(seconds, file, line, column);
    utc = seconds - zone_offset(utc, file, line, column);
    leave_zone(&scope);
    char *out = allocate(24);
    snprintf(out, 24, "%" PRId64, utc);
    return out;
}

static int64_t local_seconds(const char *stamp, const char *zone, const char *what,
                             const char *file, int line, int column)
{
    /* A fraction of a second is dropped: LOCALTIME(1.9, 'UTC') is 1. */
    int64_t seconds = milliseconds(stamp, what, file, line, column) / 1000;
    struct zone_scope scope;
    enter_zone(zone, &scope, file, line, column);
    int64_t local = seconds + zone_offset(seconds, file, line, column);
    leave_zone(&scope);
    return local;
}

const char *jbc_localdate(const char *stamp, const char *zone, const char *file, int line, int column)
{
    /* An empty timestamp is 0: LOCALDATE('', zone) is 732 in TAFC PB201214
       (tests/tafc/text-operands.b). */
    if (!*stamp) stamp = "0";
    int64_t local = local_seconds(stamp, zone, "LOCALDATE requires a numeric timestamp", file, line, column);
    /* Before 1970 TAFC PB201214 divides towards zero, so the last day of
       1969 is 732 too and its seconds are negative: LOCALDATE(-1, 'UTC')
       is 732 and LOCALTIME(-1, 'UTC') -1
       (tests/tafc/snippet-sweep-functions.b). */
    char *out = allocate(24);
    snprintf(out, 24, "%" PRId64, local / 86400 + UNIX_EPOCH_DATE);
    return out;
}

const char *jbc_localtime(const char *stamp, const char *zone, const char *file, int line, int column)
{
    if (!*stamp) stamp = "0"; /* as LOCALDATE */
    int64_t local = local_seconds(stamp, zone, "LOCALTIME requires a numeric timestamp", file, line, column);
    char *out = allocate(24);
    snprintf(out, 24, "%" PRId64, local % 86400);
    return out;
}

/* Days from 1970-01-01 to a proleptic Gregorian date, and back. */
static int64_t timediff_days(int64_t year, int month, int day)
{
    year -= month <= 2;
    int64_t era = (year >= 0 ? year : year - 399) / 400;
    int64_t yoe = year - era * 400;
    int64_t doy = (153 * (month + (month > 2 ? -3 : 9)) + 2) / 5 + day - 1;
    return era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468;
}

static void timediff_civil(int64_t days, int64_t *year, int *month, int *day)
{
    days += 719468;
    int64_t era = (days >= 0 ? days : days - 146096) / 146097;
    int64_t doe = days - era * 146097;
    int64_t yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    int64_t doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    int64_t mp = (5 * doy + 2) / 153;
    *day = (int)(doy - (153 * mp + 2) / 5 + 1);
    *month = (int)(mp < 10 ? mp + 3 : mp - 9);
    *year = yoe + era * 400 + (*month <= 2);
}

/* The UTC instant `months` calendar months after `start`, keeping its time
   of day and clamping the day to the end of the month: 31 January plus one
   month is the last day of February. */
static int64_t add_calendar_months(int64_t start, int64_t months)
{
    int64_t day_ms = 86400000, days = start / day_ms - (start % day_ms < 0);
    int64_t time = start - days * day_ms, year;
    int month, day;
    timediff_civil(days, &year, &month, &day);
    int64_t index = year * 12 + (month - 1) + months;
    year = index / 12 - (index % 12 < 0);
    month = (int)(index - year * 12) + 1;
    int64_t next = month == 12 ? timediff_days(year + 1, 1, 1) : timediff_days(year, month + 1, 1);
    int last = (int)(next - timediff_days(year, month, 1));
    return timediff_days(year, month, day < last ? day : last) * day_ms + time;
}

/* TIMEDIFF(first, second, mask) is second - first, as TAFC PB201214
   computes it; every field carries that sign. Masks 2 to 7 count calendar
   months or years forward from the earlier timestamp (UTC), clamping to the
   end of a shorter month, and split the rest into weeks, days, hours,
   minutes, seconds and milliseconds (tests/tafc/timediff.b). */
const char *jbc_timediff(const char *first, const char *second, const char *mask,
                         const char *file, int line, int column)
{
    int64_t a = milliseconds(first, "TIMEDIFF requires numeric timestamps", file, line, column);
    int64_t b = milliseconds(second, "TIMEDIFF requires numeric timestamps", file, line, column);
    int64_t m = milliseconds(*mask ? mask : "0", "TIMEDIFF requires a mask from 0 to 7", file, line, column);
    if (m % 1000 || m < 0 || m > 7000) numeric_error(file, line, column, "TIMEDIFF requires a mask from 0 to 7");
    int code = (int)(m / 1000);
    int64_t sign = b < a ? -1 : 1, low = b < a ? b : a, high = b < a ? a : b;
    int64_t fields[8], *f = fields;
    int years = code >= 4, months = code == 2 || code == 3 || code >= 6;
    int weeks = code == 1 || code == 3 || code == 5 || code == 7;
    if (years || months) {
        /* Count from the first timestamp towards the second, forwards or
           backwards: TAFC gives -1^-30 for one order of 2020-01-31 and
           2021-03-01 and 1^29 for the other. */
        int64_t from_days = a / 86400000 - (a % 86400000 < 0);
        int64_t to_days = b / 86400000 - (b % 86400000 < 0), fy, ty;
        int fm, fd, tm, td;
        timediff_civil(from_days, &fy, &fm, &fd);
        timediff_civil(to_days, &ty, &tm, &td);
        int64_t count = months ? (ty - fy) * 12 + (tm - fm) : ty - fy;
        count *= sign;
        int64_t step = months ? 1 : 12;
        for (; count > 0; --count) {
            int64_t moved = add_calendar_months(a, sign * count * step);
            if (sign > 0 ? moved <= b : moved >= b) break;
        }
        if (count < 0) count = 0;
        int64_t total = count * step, moved = add_calendar_months(a, sign * total);
        low = sign > 0 ? moved : b;
        high = sign > 0 ? b : moved;
        if (years) *f++ = total / 12;
        if (months) *f++ = years ? total % 12 : total;
    }
    int64_t rest = high - low, days = rest / 86400000;
    if (weeks) { *f++ = days / 7; days %= 7; }
    *f++ = days;
    *f++ = rest / 3600000 % 24;
    *f++ = rest / 60000 % 60;
    *f++ = rest / 1000 % 60;
    *f++ = rest % 1000;
    char *out = allocate(8 * 22);
    size_t n = 0;
    for (int64_t *p = fields; p < f; ++p)
        n += (size_t)snprintf(out + n, 8 * 22 - n, "%s%" PRId64, p == fields ? "" : "\376", *p * sign);
    return out;
}
#endif

/* @TIMEZONE: jBASE reads the zone from its environment. jbcc uses
   JBASE_TIMEZONE, then TZ, else an empty string (provisional). */
const char *jbc_timezone(void)
{
    const char *zone = getenv("JBASE_TIMEZONE");
    if (!zone || !*zone) zone = getenv("TZ");
    return zone ? zone : "";
}

const char *jbc_uniquekey(const char *file, int line, int column)
{
    unsigned char bytes[16];
#ifdef __wasi__
    if (__wasi_random_get(bytes, sizeof bytes))
        numeric_error(file, line, column, "UNIQUEKEY cannot get random bytes");
#else
    FILE *random = fopen("/dev/urandom", "rb");
    if (!random) numeric_error(file, line, column, "UNIQUEKEY cannot open /dev/urandom");
    size_t count = fread(bytes, 1, sizeof bytes, random);
    fclose(random);
    if (count != sizeof bytes)
        numeric_error(file, line, column, "UNIQUEKEY cannot read /dev/urandom");
#endif

    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    static const char hex[] = "0123456789abcdef";
    char *value = allocate(37);
    char *out = value;
    for (size_t i = 0; i < sizeof bytes; ++i) {
        if (i == 4 || i == 6 || i == 8 || i == 10) *out++ = '-';
        *out++ = hex[bytes[i] >> 4];
        *out++ = hex[bytes[i] & 0x0f];
    }
    *out = '\0';
    return value;
}

static int month_length(int year, int month)
{
    static const int lengths[] = {31,28,31,30,31,30,31,31,30,31,30,31};
    return lengths[month - 1] + (month == 2 && leap_year(year));
}

static const char *internal_date(int year, int day_of_year)
{
    int years = year - 1;
    int days = years * 365 + years / 4 - years / 100 + years / 400
             + day_of_year - 1 - JBC_DATE_EPOCH;
    char *out = allocate(11);
    snprintf(out, 12, "%d", days);
    return out;
}

static const char *date_from_clock(const struct tm *today, const char *file, int line, int column)
{
    if (!today) numeric_error(file, line, column, "DATE cannot read local date");
    if (today->tm_year < 1 - 1900 || today->tm_year > 9999 - 1900)
        numeric_error(file, line, column, "DATE outside years 1 through 9999");
    return internal_date(today->tm_year + 1900, today->tm_yday + 1);
}

/* UTF.setDate fixes what DATE() returns (an internal date), else ''. */
static char jbc_fixed_date[12];

const char *jbc_date(const char *file, int line, int column)
{
    if (jbc_fixed_date[0]) return jbc_fixed_date;
    return date_from_clock(read_local_clock(), file, line, column);
}

static struct tm startup_clock;
static int have_startup_clock;

void jbc_init_startup_clock(void)
{
    const struct tm *snapshot = read_local_clock();
    if (snapshot) {
        startup_clock = *snapshot;
        have_startup_clock = 1;
    }
}

const char *jbc_startup_date(const char *file, int line, int column)
{
    return date_from_clock(have_startup_clock ? &startup_clock : NULL, file, line, column);
}

const char *jbc_startup_time(const char *file, int line, int column)
{
    if (!have_startup_clock) numeric_error(file, line, column, "@TIME cannot read startup clock");
    return time_from_clock(&startup_clock);
}

/* @DAY, @MONTH and @YEAR: the day of the month, the month and the
   two-digit year of @DATE (TAFC PB201214 prints 27, 11 and 26 on
   27 November 2026). */
const char *jbc_startup_date_part(char part, const char *file, int line, int column)
{
    if (!have_startup_clock) numeric_error(file, line, column, "@DATE cannot read startup clock");
    int value = part == 'D' ? startup_clock.tm_mday : part == 'M' ? startup_clock.tm_mon + 1
              : (startup_clock.tm_year + 1900) % 100;
    char *out = allocate(3);
    snprintf(out, 4, part == 'Y' ? "%02d" : "%d", value);
    return out;
}

enum input_conversion { ICONV_UNSUPPORTED, ICONV_DATE, ICONV_DATE_EUROPEAN, ICONV_TIME };

/* D masks for ICONV: D, an optional year width, an optional separator and
   an optional E for day before month, as in D4/E; DG reads YYYYMMDD too. */
static enum input_conversion input_mask(const char *mask)
{
    if (!strncmp(mask, "MT", 2)) return ICONV_TIME;
    if (*mask++ != 'D') return ICONV_UNSUPPORTED;
    if (!strcmp(mask, "G")) return ICONV_DATE;
    if (ascii_digit((unsigned char)*mask)) ++mask;
    if (*mask && *mask != 'E' && !ascii_digit((unsigned char)*mask) && !ascii_alpha((unsigned char)*mask))
        ++mask;
    /* TAFC PB201214 reads any code that starts with D as a date and
       ignores options it does not know (tests/tafc/conversion-chains.b). */
    return *mask == 'E' && (!mask[1] || (unsigned char)mask[1] == 253) ? ICONV_DATE_EUROPEAN
                                                                     : ICONV_DATE;
}

static int month_of_name(const char *word, size_t length)
{
    static const char *const names[] = {"JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE",
        "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"};
    if (length < 3) return 0;
    for (int m = 0; m < 12; ++m) {
        size_t full = strlen(names[m]);
        if (length > full) continue;
        size_t i = 0;
        while (i < length && (word[i] & ~0x20) == names[m][i]) ++i;
        if (i == length) return m + 1;
    }
    return 0;
}

/* ICONV date as TAFC PB201214 reads it (tests/tafc/iconv-dates.b):
   YYYYMMDD; a day, a month name or abbreviation and a year in either order,
   as in 31 JAN 2020, JAN 31 2020 or 31JAN20; or numbers split by any other
   characters, month first (day first with an E mask), the year defaulting
   to the current one. A day up to 31 past the end of its month rolls
   forward and sets STATUS 3; anything else that is not a date gives '' and
   STATUS 1. Two-digit years from 30 are 19xx and
   below 30 are 20xx (provisional). */
static const char *input_date(const char *value, int european, int *status)
{
    long numbers[3];
    size_t widths[3], count = 0;
    int month = 0;
    const char *p = value;
    while (*p) {
        if (ascii_digit((unsigned char)*p)) {
            size_t width = strspn(p, "0123456789");
            if (count == 3 || width > 8) goto invalid;
            numbers[count] = 0;
            for (size_t i = 0; i < width; ++i) numbers[count] = numbers[count] * 10 + (p[i] - '0');
            widths[count++] = width;
            p += width;
        } else if (ascii_alpha((unsigned char)*p)) {
            size_t width = 0;
            while (ascii_alpha((unsigned char)p[width])) ++width;
            if (month || !(month = month_of_name(p, width))) goto invalid;
            p += width;
        } else {
            /* Any other character separates (TAFC PB201214: 12:30 is 30
               December, tests/tafc/t24-codes.b). */
            ++p;
        }
    }
    long year, day;
    int year_width = 4;
    if (!month && count == 1 && widths[0] == 8) {
        year = numbers[0] / 10000;
        month = (int)(numbers[0] / 100 % 100);
        day = numbers[0] % 100;
    } else if (!month && count == 1 && widths[0] == 6) {
        /* YYMMDD whatever the E: 311211 is 11 DEC 1931 (TAFC PB201214,
           tests/tafc/oconv-iconv-dates-t24.b). */
        year = numbers[0] / 10000;
        month = (int)(numbers[0] / 100 % 100);
        day = numbers[0] % 100;
        year_width = 2;
    } else if (!month && count == 1 && (widths[0] == 7 || widths[0] == 5)) {
        /* YYYYDDD or YYDDD, a year and a day of that year: 2012123 is
           2 May 2012 and 12345 10 December 2012. Day 000 is the day before
           the year and a day past its end is no date (TAFC PB201214,
           tests/tafc/iconv-year-day.b). */
        year = numbers[0] / 1000;
        long day_of_year = numbers[0] % 1000;
        if (widths[0] == 5) year += year < 30 ? 2000 : 1900;
        if (year < 1 || day_of_year > 365 + leap_year((int)year)) goto invalid;
        *status = 0;
        return internal_date((int)year, (int)day_of_year);
    } else if (!month && count == 1 && widths[0] == 3
               && ascii_digit((unsigned char)value[strlen(value) - 1])) {
        /* Three digits alone are a day of this year, 000 the day before
           it: 100 is 10 April (TAFC PB201214, tests/tafc/conversion-input.b). */
        time_t now = time(NULL);
        const struct tm *today = now == (time_t)-1 ? NULL : localtime(&now);
        if (!today) goto invalid;
        year = today->tm_year + 1900;
        if (numbers[0] > 365 + leap_year((int)year)) goto invalid;
        *status = 0;
        return internal_date((int)year, (int)numbers[0]);
    } else if (!month && count == 1 && widths[0] <= 2 && numbers[0] >= 1 && numbers[0] <= 12
               && ascii_digit((unsigned char)value[strlen(value) - 1])) {
        /* A month alone is its first day this year: 5 and -5 are 1 May
           (TAFC PB201214, tests/tafc/t24-codes.b). */
        month = (int)numbers[0];
        day = 1;
        year = -1;
    } else if (month && (count == 1 || count == 2)) {
        day = numbers[0];
        year = count == 2 ? numbers[1] : -1;
        if (count == 2) year_width = (int)widths[1];
    } else if (!month && (count == 2 || count == 3)) {
        long first = numbers[0], second = numbers[1];
        month = (int)(european ? second : first);
        day = european ? first : second;
        year = count == 3 ? numbers[2] : -1;
        if (count == 3) year_width = (int)widths[2];
    } else {
        goto invalid;
    }
    /* A year of one digit is no date: 1/2/3 gives '' (TAFC PB201214,
       tests/tafc/conversion-input.b). */
    if (year >= 0 && year_width == 1) goto invalid;
    if (year < 0) {
        time_t now = time(NULL);
        const struct tm *today = now == (time_t)-1 ? NULL : localtime(&now);
        if (!today) goto invalid;
        year = today->tm_year + 1900;
    } else if (year_width <= 2) {
        year += year < 30 ? 2000 : 1900;
    }
    /* A day past 31 is no date (12.34 gives ''); a day past the end of a
       shorter month rolls forward. */
    if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) goto invalid;
    *status = day > month_length((int)year, month) ? 3 : 0;
    int day_of_year = (int)day;
    for (int m = 1; m < month; ++m) day_of_year += month_length((int)year, m);
    return internal_date((int)year, day_of_year);

invalid:
    *status = 1;
    return "";
}

/* ICONV time as TAFC PB201214 reads it, for any MT code
   (tests/tafc/md-mt-codes-t24.b, tests/tafc/mt-input.b): up to three groups
   of digits separated by any character that is not a digit or a letter;
   what follows is ignored (12:3X is 12:03). One group followed by a
   separator is the hour (5 PM is 17:00); one group alone is read from the
   right as MM, HMM or HMMSS (12 is 720 and 5PM 12:05). Then AM, after
   blanks unless there were seconds, makes hour 12 into 0, and PM adds 12 to any other hour
   (13:00PM is 25:00); lower case does nothing. Nothing is range checked.
   A value that does not start with a digit is invalid, with STATUS 1; a
   valid one leaves STATUS as it was. */
/* ICONV MT reads up to three groups of digits (TAFC PB201214,
   tests/tafc/conversion-text.b). Any byte but a digit, A or P separates
   groups, a letter too, and two in a row leave an empty group: 1E3 is
   1:03, 12abc 12:00 and 1::2 1:00:02. A or P ends the time as AM or PM,
   so 1:30P is 13:30. A blank after the third group ends the value:
   12:34:56 AM is 45296, 12:00:00AM is 0. */
static const char *input_time(const char *value, int *status)
{
    const char *p = value;
    unsigned long groups[3] = {0, 0, 0};
    size_t count = 0, lone = 0;
    int separated = 0;
    if (!ascii_digit((unsigned char)*p)) goto invalid;
    while (*p && *p != 'A' && *p != 'P') {
        if (ascii_digit((unsigned char)*p)) {
            size_t width = strspn(p, "0123456789");
            if (width > 9) goto invalid;
            unsigned long group = 0;
            for (size_t i = 0; i < width; ++i) group = group * 10 + (unsigned long)(p[i] - '0');
            groups[count] = group;
            if (!separated) lone = width;
            p += width;
            continue;
        }
        separated = 1;
        ++p;
        if (++count == 3) {
            p = ""; /* the value ends here, AM or PM after it ignored */
            break;
        }
    }
    unsigned long hour, minute, second;
    if (!separated) {
        /* One group alone: MM, HMM or HMMSS from the right; a longer one
           is HHMMSS from its first six digits (TAFC PB201214: 20260102 is
           20:26:01, tests/tafc/t24-codes.b). */
        unsigned long n = groups[0];
        for (; lone > 6; --lone) n /= 10;
        hour = lone <= 2 ? 0 : lone <= 4 ? n / 100 : n / 10000;
        minute = lone <= 2 ? n : lone <= 4 ? n % 100 : n / 100 % 100;
        second = lone <= 4 ? 0 : n % 100;
    } else {
        hour = groups[0];
        minute = groups[1];
        second = groups[2];
    }
    if (*p == 'A' && hour == 12) hour = 0;
    else if (*p == 'P' && hour != 12) hour += 12;
    return size_value((size_t)(hour * 3600 + minute * 60 + second));

invalid:
    *status = 1;
    return "";
}

/* ICONV MX as TAFC PB201214 does it (tests/tafc/conversion-hex-input.b):
   each pair of bytes makes one byte, an odd last one is dropped, and
   nothing is checked. A digit is its value and a to f are 10 to 15; any
   other byte counts as its code less 55, which is right for A to F and
   makes G 16, so ICONV('1G', 'MX') is CHAR(32). */
static int loose_hex(unsigned char c)
{
    return ascii_digit(c) ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c - 55;
}

static const char *input_hex(const char *value)
{
    size_t n = strlen(value) / 2;
    char *out = allocate(n);
    for (size_t i = 0; i < n; ++i)
        out[i] = (char)(unsigned char)(loose_hex((unsigned char)value[2 * i]) * 16
                                       + loose_hex((unsigned char)value[2 * i + 1]));
    return finish_bytes(out, n);
}

/* MX and MX0C are one code (tests/tafc/conversion-hex-input.b). */
static int hex_code(const char *mask)
{
    return !strcmp(mask, "MX") || !strcmp(mask, "MX0C");
}

static const char *convert_input(const char *value, enum input_conversion conversion,
                                 const char *mask, int *status)
{
    (void)mask;
    *status = 0;
    if (conversion == ICONV_TIME) return input_time(value, status);
    return input_date(value, conversion == ICONV_DATE_EUROPEAN, status);
}

static const char *length_test(const char *value, const char *mask, const char *file, int line,
                               int column);
static const char *range_test(const char *value, const char *mask, const char *file, int line,
                              int column);

/* ICONV sets STATUS(): 0 when the conversion succeeds, 1 when the value or
   the mask is not valid (the result is then ''), 3 when a date or time
   rolled over. An unknown mask warns, as TAFC prints "Unknown conversion
   code.", and execution continues. */
static const char *iconv_code(const char *value, const char *mask, const char *file, int line,
                              int column)
{
    /* An empty mask returns the value unchanged (TAFC PB201214). */
    if (!*mask) return value;
    /* MC codes convert as in OCONV and leave STATUS() alone (TAFC), but
       ICONV turns the hexadecimal codes round: ICONV('12', 'MCX') is C
       (tests/tafc/hex-codes.b). */
    static const char *const reversed[][2] = {
        {"MCD", "MCX"}, {"MCX", "MCD"}, {"MCDX", "MCXD"}, {"MCXD", "MCDX"},
    };
    for (size_t i = 0; i < sizeof reversed / sizeof *reversed; ++i)
        if (!strcmp(mask, reversed[i][0])) {
            mask = reversed[i][1];
            break;
        }
    const char *converted = mc_conversion(value, mask, file, line, column);
    if (converted) return converted;
    struct md_mask md;
    if (md_parse(mask, &md)) {
        int status;
        const char *result = md_input(value, &md, &status);
        last_file_status = status;
        return result;
    }
    /* MX leaves STATUS() alone, as OCONV MX does. */
    if (hex_code(mask)) return input_hex(value);
    /* G, L and R do in ICONV what they do in OCONV (TAFC PB201214,
       tests/tafc/conversion-tests-input.b). */
    int nothing;
    if (*mask == 'G' && (converted = group_extract(value, mask, &nothing))) {
        if (nothing) last_file_status = 1;
        return converted;
    }
    if (*mask == 'L') return length_test(value, mask, file, line, column);
    if (*mask == 'R') return range_test(value, mask, file, line, column);
    enum input_conversion conversion = input_mask(mask);
    if (conversion == ICONV_UNSUPPORTED) {
        fprintf(stderr, "%s:%d:%d: warning: unsupported ICONV mask '%s' -- Unknown conversion code.\n",
                file, line, column, mask);
        last_file_status = 1;
        return "";
    }
    int status;
    const char *result = convert_input(value, conversion, mask, &status);
    /* A time that converts cleanly leaves STATUS() as it was (TAFC). */
    if (status || conversion != ICONV_TIME) last_file_status = status;
    return result;
}

/* A date code with no part letter (D, D4, D/, but not DD or DM) takes the
   value mark after it and the rest of the mask as its own options, as in
   TAFC PB201214: ICONV(X, 'D':@VM:'D4') is ICONV(X, 'D'). */
static int whole_date_code(const char *code)
{
    return *code == 'D' && !(code[1] && strchr("DMJQWYG", code[1]));
}

/* Codes separated by value marks apply in turn, left to right, as in TAFC
   PB201214 (tests/tafc/conversion-chains.b): OCONV(X, 'MCU':@VM:'MCT')
   is OCONV(OCONV(X, 'MCU'), 'MCT'). */
static const char *convert_chain(const char *value, const char *mask,
                                 const char *(*code)(const char *, const char *, const char *,
                                                     int, int),
                                 const char *file, int line, int column)
{
    if (!strchr(mask, 253)) return code(value, mask, file, line, column);
    const char *codes = mask;
    while (codes) {
        if (whole_date_code(codes)) return code(value, codes, file, line, column);
        value = code(value, take_field(&codes, 253), file, line, column);
    }
    return value;
}

const char *jbc_iconv(const char *value, const char *mask, const char *file, int line, int column)
{
    return convert_chain(value, mask, iconv_code, file, line, column);
}

static const char *const month_names[] = {"JANUARY", "FEBRUARY", "MARCH", "APRIL",
    "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"};

const char *jbc_timedate(const char *file, int line, int column)
{
    const struct tm *now = local_clock(file, line, column, "TIMEDATE cannot read local time");
    if (now->tm_year < 1 - 1900 || now->tm_year > 9999 - 1900)
        numeric_error(file, line, column, "TIMEDATE outside years 1 through 9999");
    /* Room for any int in each field: GCC 15 rejects a buffer that only the
       ranges of a valid struct tm make large enough (-Wformat-truncation). */
    char text[80];
    snprintf(text, sizeof text, "%02d:%02d:%02d %02d %.3s %04d", now->tm_hour, now->tm_min,
             now->tm_sec, now->tm_mday, month_names[now->tm_mon], now->tm_year + 1900);
    return copy_text(text, 20);
}

struct output_conversion {
    char part, separator;
    int width, european, name, seconds, twelve;
};

static int output_mask(const char *mask, struct output_conversion *conversion)
{
    *conversion = (struct output_conversion){.width = 4};
    if (strncmp(mask, "MT", 2) == 0) {
        const char *suffix = mask + 2;
        conversion->part = 'T';
        /* MTH: a 12-hour clock with AM or PM, 12:00AM for 0 (TAFC). */
        conversion->twelve = *suffix == 'H';
        if (conversion->twelve) ++suffix;
        conversion->seconds = *suffix == 'S';
        if (conversion->seconds) ++suffix;
        /* A separator after the code does not change the output: MT. and
           MT/ write 12:34 as MT does (TAFC PB201214,
           tests/tafc/md-mt-codes-t24.b). */
        return !*suffix || (!suffix[1] && !ascii_digit((unsigned char)*suffix)
                            && !ascii_alpha((unsigned char)*suffix));
    }

    if (*mask != 'D') return 0;
    /* DG writes YYYYMMDD, which T24 R19 slices as [1,4], [5,2] and [7,2]. */
    if (!strcmp(mask, "DG")) {
        conversion->part = 'G';
        return 1;
    }
    const char *p = mask + 1;
    if (*p && strchr("DMJQWY", *p)) conversion->part = *p++;
    /* A width above 4 shows four digits, as TAFC prints OCONV(0, 'D5/'). */
    if ((!conversion->part || conversion->part == 'Y') && *p >= '0' && *p <= '9') {
        conversion->width = *p++ - '0';
        if (conversion->width > 4) conversion->width = 4;
    }
    if ((conversion->part == 'M' || conversion->part == 'W') && *p == 'A') {
        conversion->name = 1;
        ++p;
    }
    if (!conversion->part && *p && !ascii_digit((unsigned char)*p) && !ascii_alpha((unsigned char)*p)
        && (unsigned char)*p != 253 && (*p != ' ' || p[1])) {
        /* Any separator, as D#17 writes 12#31#1967 and D2 E 31 12 67; TAFC
           PB201214 ignores what follows the separator and an E
           (tests/tafc/oconv-iconv-dates-t24.b, tests/tafc/t24-codes.b). */
        conversion->separator = *p++;
        if (*p == 'E') conversion->european = 1;
        return 1;
    } else if (!conversion->part && (unsigned char)*p == 253 && !p[1]) {
        /* D followed by a value mark and nothing else: the mark is the
           separator, as TAFC writes OCONV(0, 'D':@VM:'') as 12]31]1967. */
        conversion->separator = *p;
        return 1;
    }
    /* DE with no separator is D, whatever follows the E: D2E- writes
       31 DEC 67 (tests/tafc/t24-codes.b). */
    if (!conversion->part && *p == 'E') return 1;
    return !*p;
}

static const char *convert_output(const char *value, const struct output_conversion *conversion,
                                  const char **error)
{
    static const char *const weekdays[] = {"MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY",
        "FRIDAY", "SATURDAY", "SUNDAY"};

    struct decimal n;
    /* As in TAFC PB201214 (tests/tafc/iconv-dates.b): hours go past 23
       (99999 is 27:46:39), nonnumeric text is 00:00:00 with STATUS 1, a
       fraction is dropped and a negative count gives its magnitude
       (-1 is 00:00:01). */
    /* Blanks alone, or a value that starts with byte 0, are 0, where '' is
       '': OCONV(' ', 'MTH') is 12:00AM and OCONV(' ', 'DW') 7 (TAFC
       PB201214, tests/tafc/conversion-text.b). */
    int something = jbc_size(value) > 0;
    if (conversion->part == 'T') {
        long seconds = 0;
        const char *written = value;
        if (jbc_emulation_prime) value = trim_blanks(value); /* ' 12 ' is 12 */
        if (something && !*value) value = "0";
        /* A floating-point count rounds: OCONV(3 / 2, 'MTS') is 00:00:02
           (tests/tafc/conversion-input.b). */
        int parsed = parse_decimal(value, &n);
        if (parsed) position_rounding(written, &n);
        if (parsed && n.sign >= 0 && n.digits <= 9)
            for (size_t i = 0; i < n.digits; ++i) seconds = seconds * 10 + (n.whole[i] - '0');
        else if (parsed)
            for (size_t i = 0; i < n.digits && n.digits <= 9; ++i) seconds = seconds * 10 + (n.whole[i] - '0');
        else {
            /* '' gives '' and text 00:00:00, both with STATUS() 1; text
               that starts with digits is that many seconds: 12abc is
               00:00:12 (TAFC PB201214, tests/tafc/conversion-input.b). */
            size_t read = 0;
            for (; *value && read < 9 && ascii_digit((unsigned char)written[read]); ++read)
                seconds = seconds * 10 + (written[read] - '0');
            /* STATUS() is 1 only when no digit was read, and not for a
               lone sign or point (tests/tafc/conversion-time-status.b). */
            const char *unsigned_text = value + (*value == '+' || *value == '-');
            if (!read && (!*value || (*unsigned_text && strcmp(unsigned_text, "."))))
                last_file_status = 1;
            if (!*value) return "";
        }
        long hours = seconds / 3600;
        const char *suffix = "";
        if (conversion->twelve) {
            /* Past a day the hours go on: 90000 is 13:00PM. */
            suffix = hours < 12 ? "AM" : "PM";
            hours = hours > 12 ? hours - 12 : hours ? hours : 12;
        }
        char *out = allocate(28);
        if (conversion->seconds)
            snprintf(out, 29, "%02ld:%02ld:%02ld%s", hours, seconds / 60 % 60, seconds % 60, suffix);
        else
            snprintf(out, 29, "%02ld:%02ld%s", hours, seconds / 60 % 60, suffix);
        return out;
    }

    /* A date that is not a number comes back as it is, with STATUS 1, and
       a fractional day count is truncated toward zero, as in TAFC. Prime
       skips blanks around it: ' 15706 ' is a date. */
    const char *written = value;
    if (jbc_emulation_prime) value = trim_blanks(value);
    if (something && !*value) value = "0";
    /* A lone point or sign is day 0 (tests/tafc/conversion-input.b). */
    if (!strcmp(value, ".") || !strcmp(value, "-") || !strcmp(value, "-.") || !strcmp(value, "+"))
        value = "0";
    if (!parse_decimal(value, &n)) {
        last_file_status = 1;
        /* DWA gives such text in upper case: OCONV('x', 'DWA') is X. */
        return conversion->part == 'W' && conversion->name ? convert_case(written, 'U') : written;
    }
    /* A floating-point day count rounds: OCONV(3 / 2, 'D') is 02 JAN 1968,
       where text truncates (tests/tafc/conversion-input.b). */
    position_rounding(written, &n);
    char whole[32];
    /* Past 64 bits the value comes back as it is with STATUS() 1, as TAFC
       PB201214 gives it for D4; other codes give garbage there. */
    if (n.digits > 18) {
        last_file_status = 1;
        return written;
    }
    snprintf(whole, sizeof whole, "%s%.*s", n.sign < 0 ? "-" : "", (int)n.digits, n.whole);
    if (!n.digits) strcpy(whole, "0");
    errno = 0;
    intmax_t days = strtoimax(whole, NULL, 10);
    if (errno || days > INT64_MAX || days < INT64_MIN) {
        *error = "integer operand out of range";
        return NULL;
    }
    /* Past 9999, TAFC PB201214 writes the year's last four digits:
       OCONV(20091224, 'D-') is 11-25-6975, of year 56975, as T24 converts
       YYYYMMDD dates by mistake (tests/tafc/text-operands.b). */
    if (days < INT_MIN / 2 || days > INT_MAX / 2) {
        *error = "OCONV date out of range";
        return NULL;
    }
    char part = conversion->part, separator = conversion->separator;
    int width = conversion->width, european = conversion->european, name = conversion->name;
    /* The proleptic Gregorian calendar, before year 1 too, in 400-year
       cycles counted down for a negative day. */
    int ordinal = (int)days + JBC_DATE_EPOCH;
    int cycles = ordinal / 146097 - (ordinal % 146097 < 0);
    int weekday = (ordinal % 7 + 7) % 7;
    int year = 1 + 400 * cycles;
    int remaining = ordinal - cycles * 146097;
    while (remaining >= 365 + leap_year(year)) {
        remaining -= 365 + leap_year(year);
        ++year;
    }
    int day_of_year = remaining + 1;
    int month = 0;
    for (; month < 11; ++month) {
        int length = month_length(year, month + 1);
        if (remaining < length) break;
        remaining -= length;
    }
    int day = remaining + 1;
    switch (part) {
        case 'D': return size_value(day);
        case 'M': return name ? month_names[month] : size_value(month + 1);
        case 'J':
            /* Before year 1, TAFC PB201214 counts the days before the month
               as in the year before Christ: 30 DEC of 1 BC, a leap year, is
               day 364 (tests/tafc/dates-before-year-1.b). */
            if (year <= 0 && leap_year(year) != leap_year(1 - year))
                day_of_year += month < 2 ? 0 : leap_year(1 - year) - leap_year(year);
            return size_value(day_of_year);
        case 'Q': return size_value(month / 3 + 1);
        /* DWA of a day before 1968 is SUNDAY in TAFC PB201214, where DW is
           right (tests/tafc/dates-before-year-1.b). */
        case 'W': return name ? weekdays[days < 0 ? 6 : weekday] : size_value(weekday + 1);
    }
    /* Before year 1, TAFC PB201214 writes the year before Christ in five
       digits, where four digits are read: OCONV(-1000000, 'D4') is
       02 FEB 00771, 'D2' 02 FEB 771, 'D4/' 02/02/0077 and 'DG' -0771020
       (tests/tafc/dates-before-year-1.b). */
    int before_christ = year <= 0;
    /* The buffers below have room for any int in each field, as GCC 15
       asks (-Wformat-truncation); the results keep their 16 bytes. */
    char text[64];
    if (part == 'G') {
        if (before_christ)
            snprintf(text, sizeof text, "-%04d%02d%02d", 1 - year, month + 1, day);
        else
            snprintf(text, sizeof text, "%04d%02d%02d", year % 10000, month + 1, day);
        return copy_text(text, 8);
    }
    char full_year[16];
    if (before_christ) snprintf(full_year, sizeof full_year, "%05d", (1 - year) % 100000);
    else snprintf(full_year, sizeof full_year, "%04d", year % 10000);
    const char *suffix = width ? full_year + 4 - width : "";
    if (part == 'Y') snprintf(text, sizeof text, "%.*s", width, suffix);
    else if (separator)
        snprintf(text, sizeof text, "%02d%c%02d%s%.*s", european ? day : month + 1, separator,
                 european ? month + 1 : day, width ? (char[]){separator, 0} : "", width, suffix);
    else
        snprintf(text, sizeof text, "%02d %.3s%s%s", day, month_names[month], width ? " " : "", suffix);
    return copy_text(text, 16);
}

/* OCONV L codes as TAFC PB201214 applies them (tests/tafc/
   conversion-tests.b): L followed by no digit gives the length; Ln gives
   the value when it has at most n bytes, else ''; Ln,m gives it when it has
   n to m bytes, else '' with STATUS() 1. */
static const char *length_test(const char *value, const char *mask, const char *file, int line,
                               int column)
{
    const char *p = mask + 1;
    size_t length = strlen(value);
    if (!ascii_digit((unsigned char)*p)) return size_value(length);
    uintmax_t low = 0, high;
    while (ascii_digit((unsigned char)*p)) low = low * 10 + (uintmax_t)(*p++ - '0');
    if (*p != ',') return length <= low ? value : "";
    ++p;
    if (!ascii_digit((unsigned char)*p)) {
        fprintf(stderr, "%s:%d:%d: warning: OCONV mask '%s' -- Missing Parameter 2.\n",
                file, line, column, mask);
        last_file_status = 1;
        return "";
    }
    high = 0;
    while (ascii_digit((unsigned char)*p)) high = high * 10 + (uintmax_t)(*p++ - '0');
    if (length >= low && length <= high) return value;
    last_file_status = 1;
    return "";
}

/* OCONV R codes are range tests in TAFC PB201214, not FMT masks:
   Rn,m{;n,m}... with integer bounds gives a number inside any range and
   otherwise '' with STATUS() 1. Any other R mask prints "Error in Range
   Test." and gives ''. */
static const char *range_test(const char *value, const char *mask, const char *file, int line,
                              int column)
{
    struct decimal n;
    /* The value's integer part, truncated toward zero, is tested, a lone
       point being 0: OCONV('10.5', 'R1,10') is 10.5 and OCONV('.5',
       'R1,10') '' (TAFC PB201214, tests/tafc/range-fractions.b). */
    const char *number = lone_number(value);
    int numeric = *number && parse_decimal(number, &n), inside = 0;
    const char *whole = "0";
    if (numeric && n.digits) {
        char *digits = allocate(n.digits + 1);
        snprintf(digits, n.digits + 2, "%s%.*s", n.sign < 0 ? "-" : "", (int)n.digits, n.whole);
        whole = digits;
    }
    const char *p = mask + 1;
    for (;;) {
        char *end;
        long long low, high;
        if (!(ascii_digit((unsigned char)*p) || (*p == '-' && ascii_digit((unsigned char)p[1]))))
            goto invalid;
        low = strtoll(p, &end, 10);
        if (*end != ',') goto invalid;
        p = end + 1;
        if (!(ascii_digit((unsigned char)*p) || (*p == '-' && ascii_digit((unsigned char)p[1]))))
            goto invalid;
        high = strtoll(p, &end, 10);
        if (low > high) goto invalid;
        if (numeric) {
            char bound[24];
            snprintf(bound, sizeof bound, "%lld", low);
            int above = jbc_compare(whole, bound, -1) >= 0;
            snprintf(bound, sizeof bound, "%lld", high);
            if (above && jbc_compare(whole, bound, -1) <= 0) inside = 1;
        }
        p = end;
        if (!*p) break;
        if (*p++ != ';') goto invalid;
    }
    if (inside) return value;
    last_file_status = 1;
    return "";

invalid:
    fprintf(stderr, "%s:%d:%d: warning: OCONV mask '%s' -- Error in Range Test.\n",
            file, line, column, mask);
    last_file_status = 1;
    return "";
}

static int date_input_code(const char *mask)
{
    if (*mask++ != 'D') return 0;
    if (ascii_digit((unsigned char)*mask)) ++mask;
    if (*mask && !ascii_digit((unsigned char)*mask) && !ascii_alpha((unsigned char)*mask)
        && (unsigned char)*mask != 253)
        ++mask;
    return *mask == 'I';
}

static const char *oconv_code(const char *value, const char *mask, const char *file, int line,
                              int column)
{
    /* An empty mask returns the value unchanged (TAFC PB201214). */
    if (!*mask) return value;
    struct md_mask md;
    if (md_parse(mask, &md)) {
        last_file_status = 0;
        return md_output(value, &md);
    }
    /* A D code with an I after its year width and separator converts as
       ICONV with D does, whatever follows the I: OCONV('1/2/68', 'DI') is
       2 (TAFC PB201214, tests/tafc/conversion-date-input-code.b). */
    if (date_input_code(mask)) return iconv_code(value, "D", file, line, column);
    const char *converted = mc_conversion(value, mask, file, line, column);
    if (converted) return converted;
    if (hex_code(mask)) return hex_bytes(value);
    /* A G code sets STATUS() 1 when the text ends before its first group,
       and otherwise leaves it alone (tests/tafc/conversion-tests-input.b). */
    int nothing;
    if (*mask == 'G' && (converted = group_extract(value, mask, &nothing))) {
        if (nothing) last_file_status = 1;
        return converted;
    }
    if (*mask == 'L') return length_test(value, mask, file, line, column);
    if (*mask == 'R') return range_test(value, mask, file, line, column);
    struct output_conversion conversion;
    /* A mask that starts with a digit is an FMT mask, as in OCONV(X, '6R');
       it sets STATUS() 0. */
    if (!output_mask(mask, &conversion) && ascii_digit((unsigned char)*mask)) {
        last_file_status = 0;
        return jbc_fmt(value, mask, file, line, column);
    }
    if (*mask == 'D' && !output_mask(mask, &conversion)) {
        /* A D code with options TAFC cannot read gives the value back,
           with STATUS() 1 for text, as in OCONV(X, 'DUMMY'). */
        struct decimal n;
        if (!*value || !parse_decimal(value, &n)) last_file_status = 1;
        return value;
    }
    if (!output_mask(mask, &conversion)) {
        /* TAFC prints "Unknown conversion code.", returns '' and sets
           STATUS 1; execution continues. */
        fprintf(stderr, "%s:%d:%d: warning: unsupported OCONV mask '%s' -- Unknown conversion code.\n",
                file, line, column, mask);
        last_file_status = 1;
        return "";
    }
    const char *error = NULL;
    const char *result = convert_output(value, &conversion, &error);
    if (!result) numeric_error(file, line, column, error);
    return result;
}

const char *jbc_oconv(const char *value, const char *mask, const char *file, int line, int column)
{
    return convert_chain(value, mask, oconv_code, file, line, column);
}

/* Bytes from p before end that are (inside) or are not in set; byte 0 is
   never in it. */
static size_t span_bytes(const char *p, const char *end, const char *set, int inside)
{
    size_t n = 0;
    while (p + n < end && (p[n] && strchr(set, p[n])) == inside) ++n;
    return n;
}

static char *trim_element(char *out, const char *text, const char *end, const char *set,
                          char mode)
{
    char *write = out;
    while (text < end) {
        size_t run = span_bytes(text, end, set, 1);
        if (!run) {
            run = span_bytes(text, end, set, 0);
            memmove(write, text, run);
            write += run;
        } else {
            int leading = write == out && strchr("LBFRD", mode);
            int trailing = text + run == end && strchr("TBERD", mode);
            if (!leading && !trailing && mode != 'A') {
                size_t keep = (mode == 'R' || mode == 'D') ? 1 : run;
                memmove(write, text, keep);
                write += keep;
            }
        }
        text += run;
    }
    return write;
}

const char *jbc_trim(const char *text, const char *character, const char *mode,
                     const char *file, int line, int column)
{
    (void)file, (void)line, (void)column;
    /* Another mode leaves the text as it is (TAFC PB201214). */
    if (!*mode || mode[1] || !strchr("LTBARFED", *mode)) return text;
    /* TAFC PB201214 trims the first character of a longer string:
       TRIM(X, '}}', 'T') trims '}' (tests/tafc/trim-string.b). */
    char first[2] = {*character ? *character : ' ', 0};
    const char *set = first;
    /* F, E and D trim white space; under prime TAFC PB201214 takes that to
       be the blank alone, as TRIMFS and TRIMBS do (tests/tafc/literals-and-trim.b). */
    if (strchr("FED", *mode)) set = jbc_emulation_prime ? " " : " \t";

    size_t length = jbc_size(text);
    char *out = allocate(length);
    return finish_bytes(out, (size_t)(trim_element(out, text, text + length, set, *mode) - out));
}

const char *jbc_trim_array(const char *source, char mode)
{
    char *out = strcpy(allocate(strlen(source)), source);
    const char *set = mode == 'R' || jbc_emulation_prime ? " " : " \t";
    char *write = out, *item = out;
    for (;;) {
        char *end = item + strcspn(item, "\376\375\374");
        char mark = *end;
        *end = '\0';
        write = trim_element(write, item, item + strlen(item), set, mode);
        *write++ = mark;
        if (!mark) return out;
        item = end + 1;
    }
}

/* IBM CP037 and ISO-8859-1 share a reversible one-byte mapping.
   https://www.unicode.org/Public/MAPPINGS/VENDORS/MICSFT/EBCDIC/CP037.TXT */
static const unsigned char cp037_to_latin1[256] = {
    0x00, 0x01, 0x02, 0x03, 0x9c, 0x09, 0x86, 0x7f, 0x97, 0x8d, 0x8e, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
    0x10, 0x11, 0x12, 0x13, 0x9d, 0x85, 0x08, 0x87, 0x18, 0x19, 0x92, 0x8f, 0x1c, 0x1d, 0x1e, 0x1f,
    0x80, 0x81, 0x82, 0x83, 0x84, 0x0a, 0x17, 0x1b, 0x88, 0x89, 0x8a, 0x8b, 0x8c, 0x05, 0x06, 0x07,
    0x90, 0x91, 0x16, 0x93, 0x94, 0x95, 0x96, 0x04, 0x98, 0x99, 0x9a, 0x9b, 0x14, 0x15, 0x9e, 0x1a,
    0x20, 0xa0, 0xe2, 0xe4, 0xe0, 0xe1, 0xe3, 0xe5, 0xe7, 0xf1, 0xa2, 0x2e, 0x3c, 0x28, 0x2b, 0x7c,
    0x26, 0xe9, 0xea, 0xeb, 0xe8, 0xed, 0xee, 0xef, 0xec, 0xdf, 0x21, 0x24, 0x2a, 0x29, 0x3b, 0xac,
    0x2d, 0x2f, 0xc2, 0xc4, 0xc0, 0xc1, 0xc3, 0xc5, 0xc7, 0xd1, 0xa6, 0x2c, 0x25, 0x5f, 0x3e, 0x3f,
    0xf8, 0xc9, 0xca, 0xcb, 0xc8, 0xcd, 0xce, 0xcf, 0xcc, 0x60, 0x3a, 0x23, 0x40, 0x27, 0x3d, 0x22,
    0xd8, 0x61, 0x62, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0xab, 0xbb, 0xf0, 0xfd, 0xfe, 0xb1,
    0xb0, 0x6a, 0x6b, 0x6c, 0x6d, 0x6e, 0x6f, 0x70, 0x71, 0x72, 0xaa, 0xba, 0xe6, 0xb8, 0xc6, 0xa4,
    0xb5, 0x7e, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0xa1, 0xbf, 0xd0, 0xdd, 0xde, 0xae,
    0x5e, 0xa3, 0xa5, 0xb7, 0xa9, 0xa7, 0xb6, 0xbc, 0xbd, 0xbe, 0x5b, 0x5d, 0xaf, 0xa8, 0xb4, 0xd7,
    0x7b, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0xad, 0xf4, 0xf6, 0xf2, 0xf3, 0xf5,
    0x7d, 0x4a, 0x4b, 0x4c, 0x4d, 0x4e, 0x4f, 0x50, 0x51, 0x52, 0xb9, 0xfb, 0xfc, 0xf9, 0xfa, 0xff,
    0x5c, 0xf7, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0xb2, 0xd4, 0xd6, 0xd2, 0xd3, 0xd5,
    0x30, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0xb3, 0xdb, 0xdc, 0xd9, 0xda, 0x9f,
};

static const unsigned char latin1_to_cp037[256] = {
    0x00, 0x01, 0x02, 0x03, 0x37, 0x2d, 0x2e, 0x2f, 0x16, 0x05, 0x25, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
    0x10, 0x11, 0x12, 0x13, 0x3c, 0x3d, 0x32, 0x26, 0x18, 0x19, 0x3f, 0x27, 0x1c, 0x1d, 0x1e, 0x1f,
    0x40, 0x5a, 0x7f, 0x7b, 0x5b, 0x6c, 0x50, 0x7d, 0x4d, 0x5d, 0x5c, 0x4e, 0x6b, 0x60, 0x4b, 0x61,
    0xf0, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0x7a, 0x5e, 0x4c, 0x7e, 0x6e, 0x6f,
    0x7c, 0xc1, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xd1, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6,
    0xd7, 0xd8, 0xd9, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xba, 0xe0, 0xbb, 0xb0, 0x6d,
    0x79, 0x81, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x91, 0x92, 0x93, 0x94, 0x95, 0x96,
    0x97, 0x98, 0x99, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xc0, 0x4f, 0xd0, 0xa1, 0x07,
    0x20, 0x21, 0x22, 0x23, 0x24, 0x15, 0x06, 0x17, 0x28, 0x29, 0x2a, 0x2b, 0x2c, 0x09, 0x0a, 0x1b,
    0x30, 0x31, 0x1a, 0x33, 0x34, 0x35, 0x36, 0x08, 0x38, 0x39, 0x3a, 0x3b, 0x04, 0x14, 0x3e, 0xff,
    0x41, 0xaa, 0x4a, 0xb1, 0x9f, 0xb2, 0x6a, 0xb5, 0xbd, 0xb4, 0x9a, 0x8a, 0x5f, 0xca, 0xaf, 0xbc,
    0x90, 0x8f, 0xea, 0xfa, 0xbe, 0xa0, 0xb6, 0xb3, 0x9d, 0xda, 0x9b, 0x8b, 0xb7, 0xb8, 0xb9, 0xab,
    0x64, 0x65, 0x62, 0x66, 0x63, 0x67, 0x9e, 0x68, 0x74, 0x71, 0x72, 0x73, 0x78, 0x75, 0x76, 0x77,
    0xac, 0x69, 0xed, 0xee, 0xeb, 0xef, 0xec, 0xbf, 0x80, 0xfd, 0xfe, 0xfb, 0xfc, 0xad, 0xae, 0x59,
    0x44, 0x45, 0x42, 0x46, 0x43, 0x47, 0x9c, 0x48, 0x54, 0x51, 0x52, 0x53, 0x58, 0x55, 0x56, 0x57,
    0x8c, 0x49, 0xcd, 0xce, 0xcb, 0xcf, 0xcc, 0xe1, 0x70, 0xdd, 0xde, 0xdb, 0xdc, 0x8d, 0x8e, 0xdf,
};

static const char *translate_bytes(const char *value, const unsigned char table[256])
{
    size_t length = strlen(value);
    char *out = allocate(length);
    for (size_t i = 0; i < length; ++i)
        ((unsigned char *)out)[i] = table[(unsigned char)value[i]];
    out[length] = '\0';
    return out;
}

const char *jbc_ascii(const char *value)
{
    return translate_bytes(value, cp037_to_latin1);
}

const char *jbc_ebcdic(const char *value)
{
    return translate_bytes(value, latin1_to_cp037);
}

const char *jbc_utf8(const char *value)
{
    const unsigned char *bytes = (const unsigned char *)value;
    size_t length = strlen(value), extra = 0;
    for (size_t i = 0; i < length; ++i)
        if (bytes[i] >= 0x80) ++extra;
    if (extra > SIZE_MAX - length) fail("UTF8 result is too large");
    char *out = allocate(length + extra);
    unsigned char *write = (unsigned char *)out;
    for (size_t i = 0; i < length; ++i) {
        unsigned char c = bytes[i];
        if (c < 0x80) {
            *write++ = c;
        } else {
            *write++ = 0xc0 | (c >> 6);
            *write++ = 0x80 | (c & 0x3f);
        }
    }
    *write = 0;
    return out;
}

const char *jbc_latin1(const char *value, const char *file, int line, int column)
{
    char *out = allocate(strlen(value));
    unsigned char *write = (unsigned char *)out;
    const unsigned char *read = (const unsigned char *)value;
    while (*read) {
        if (*read < 0x80) {
            *write++ = *read++;
        } else if ((*read == 0xc2 || *read == 0xc3) && read[1] >= 0x80 && read[1] <= 0xbf) {
            *write++ = (unsigned char)(((*read & 0x03) << 6) | (read[1] & 0x3f));
            read += 2;
        } else {
            numeric_error(file, line, column, "LATIN1 requires UTF-8 representable in ISO-8859-1");
        }
    }
    *write = 0;
    return out;
}

const char *jbc_convert(const char *text, const char *from, const char *to)
{
    size_t from_length = jbc_size(from), to_length = jbc_size(to), length = jbc_size(text);
    if (!from_length || !length) return text;
    /* Each byte maps to a byte, or to -1 when it is removed. */
    int map[256];
    for (int i = 0; i < 256; ++i) map[i] = i;
    /* Install earlier entries last, so the first occurrence wins, but an
       occurrence past the end of the replacements removes the byte
       whatever comes before it: CONVERT('aba', 'xy', 'abc') is yc (TAFC
       PB201214, tests/tafc/convert-repeats.b). */
    for (size_t i = from_length; i > 0; --i) {
        size_t pos = i - 1;
        map[(unsigned char)from[pos]] = pos < to_length ? (unsigned char)to[pos] : -1;
    }
    for (size_t pos = to_length; pos < from_length; ++pos) map[(unsigned char)from[pos]] = -1;
    char *out = allocate(length);
    char *write = out;
    for (size_t i = 0; i < length; ++i) {
        int mapped = map[(unsigned char)text[i]];
        if (mapped >= 0) *write++ = (char)mapped;
    }
    return finish_bytes(out, (size_t)(write - out));
}

static const char *enclose(const char *text, char quote)
{
    size_t length = jbc_size(text);
    if (length > SIZE_MAX - 2) fail("quoted value is too large");
    char *out = allocate(length + 2);
    out[0] = quote;
    memcpy(out + 1, text, length);
    out[length + 1] = quote;
    return finish_bytes(out, length + 2);
}

const char *jbc_quote(const char *text)
{
    return enclose(text, '"');
}

const char *jbc_squote(const char *text)
{
    return enclose(text, '\'');
}

static const char *shift_bytes(const char *text, int first, int last, int step)
{
    size_t length = jbc_size(text);
    char *out = allocate(length);
    for (size_t i = 0; i < length; ++i) {
        unsigned char byte = (unsigned char)text[i];
        out[i] = (byte >= first && byte <= last) ? (char)(byte + step) : text[i];
    }
    return finish_bytes(out, length);
}

const char *jbc_upcase(const char *text)
{
    return shift_bytes(text, 'a', 'z', 'A' - 'a');
}

const char *jbc_downcase(const char *text)
{
    return shift_bytes(text, 'A', 'Z', 'a' - 'A');
}

const char *jbc_raise(const char *text)
{
    return shift_bytes(text, 248, 254, 1);
}

const char *jbc_lower(const char *text)
{
    return shift_bytes(text, 249, 255, -1);
}

const char *jbc_len(const char *s)
{
    return size_value(jbc_size(s));
}

const char *jbc_checksum(const char *text, const char *file, int line, int column)
{
    const unsigned char *byte = (const unsigned char *)text;
    const unsigned char *end = byte + jbc_size(text);
    uintmax_t sum = 0;
    for (uintmax_t position = 1; byte < end; ++position, ++byte) {
        if (*byte && position > (UINTMAX_MAX - sum) / *byte)
            numeric_error(file, line, column, "CHECKSUM result out of range");
        sum += position * *byte;
    }
    return size_value(sum);
}

/* FOLD folds the whole text as one line, a field mark being an ordinary
   byte, as TAFC PB201214 does (tests/tafc/fold-lines.b). What is left is
   the last line as it is, blanks included, when it fits; otherwise the
   line breaks at the last blank past its first byte within the width,
   without the blanks before it, or is cut at the width. Blanks after a
   break are skipped, and an empty rest is still a line:
   FOLD('abc  ', 3) is abc]'' and FOLD(5:@FM:7, 1) is 5, a mark and 7. */
const char *jbc_fold(const char *text, const char *size, const char *file, int line, int column)
{
    struct decimal n;
    /* A width below 1, text or a fraction folds as TAFC PB201214 does:
       truncated, and at least 1 (FOLD('text', -1) is t, e, x, t). */
    size = trim_blanks(size); /* FOLD(1.5, ' 12 ') folds at 12 */
    int64_t requested = parse_decimal(size, &n) ? index_value(size) : 0;
    uintmax_t width = requested > 0 ? (uintmax_t)requested : 1;
    size_t length = jbc_size(text);
    if (!length) return "";
    /* Each line takes at least one byte and adds at most one mark. */
    if (length > SIZE_MAX / 2) numeric_error(file, line, column, "FOLD result too large");
    char *out = allocate(2 * length), *write = out;
    const char *start = text, *end = text + length;
    for (;;) {
        size_t remaining = (size_t)(end - start);
        if (remaining <= width) {
            memcpy(write, start, remaining);
            write += remaining;
            break;
        }
        size_t take = (size_t)width, split = take;
        while (split > 1 && start[split - 1] != ' ') --split;
        if (split > 1) {
            take = split - 1;
            while (take > 1 && start[take - 1] == ' ') --take;
        }
        memcpy(write, start, take);
        write += take;
        *write++ = (char)254;
        start = skip_wrap_spaces(start + take, end);
    }
    return finish_bytes(out, (size_t)(write - out));
}

const char *jbc_not(const char *s)
{
    return jbc_truth(s) ? "0" : "1";
}

/* The first m-byte needle in the n bytes at hay, or NULL; either may hold
   byte 0. An empty needle matches at once. */
static const char *find_bytes(const char *hay, size_t n, const char *needle, size_t m)
{
    if (!m) return hay;
    if (m > n) return NULL;
    const char *last = hay + (n - m);
    for (const char *p = hay; p <= last; ++p) {
        p = memchr(p, needle[0], (size_t)(last - p) + 1);
        if (!p) return NULL;
        if (!memcmp(p, needle, m)) return p;
    }
    return NULL;
}

/* Matches of the needle, one after another or overlapping; an empty needle
   counts the bytes. */
static size_t count_bytes(const char *hay, size_t n, const char *needle, size_t m,
                          int overlapping)
{
    if (!m) return n;
    size_t count = 0;
    const char *end = hay + n;
    for (const char *p = hay; (p = find_bytes(p, (size_t)(end - p), needle, m)) != NULL;) {
        ++count;
        p += overlapping ? 1 : m;
    }
    return count;
}

static size_t occurrences(const char *s, const char *separator)
{
    return count_bytes(s, jbc_size(s), separator, jbc_size(separator), 0);
}

const char *change_substrings(const char *text, const char *search, const char *replacement,
                                     int64_t limit, int64_t first)
{
    size_t width = jbc_size(search), length = jbc_size(text);
    if (!width) return text;
    const char *end = text + length;
    const char *match = find_bytes(text, length, search, width);
    for (int64_t i = 1; match && i < first; ++i)
        match = find_bytes(match + width, (size_t)(end - match - width), search, width);
    if (!match) return text;

    size_t count = 1 + count_bytes(match + width, (size_t)(end - match - width), search, width, 0);
    if (limit > 0 && (uint64_t)limit < count) count = (size_t)limit;
    size_t bytes = jbc_size(replacement);
    size_t kept = length - count * width;
    if (bytes > (SIZE_MAX - kept) / count) fail("CHANGE result is too large");
    char *out = allocate(kept + count * bytes);
    char *write = out;
    for (;;) {
        size_t prefix = (size_t)(match - text);
        memcpy(write, text, prefix);
        write += prefix;
        memcpy(write, replacement, bytes);
        write += bytes;
        text = match + width;
        if (!--count) break;
        match = find_bytes(text, (size_t)(end - text), search, width);
    }
    memcpy(write, text, (size_t)(end - text));
    write += end - text;
    return finish_bytes(out, (size_t)(write - out));
}

const char *jbc_change(const char *text, const char *search, const char *replacement,
                       const char *limit, const char *first,
                       const char *message, const char *file, int line, int column)
{
    (void)file, (void)line, (void)column;
    struct decimal n;
    /* An empty occurrence count changes them all, as CHANGE(X, 'a', 'b', '')
       does in TAFC PB201214 (tests/tafc/text-operands.b). */
    (void)message;
    /* Text as the count changes them all and as the start begins at 1, and
       a fraction truncates (TAFC PB201214, tests/tafc/math-domains.b). */
    if (!*limit || !parse_decimal(limit, &n)) limit = "-1";
    if (!*first || !parse_decimal(first, &n)) first = "1";
    int64_t count = index_value(limit);
    int64_t start = index_value(first);
    /* An empty search string changes nothing (TAFC, tests/tafc/search-edges.b). */
    if (!jbc_size(search)) return text;
    return change_substrings(text, search, replacement, count, start);
}

/* COUNT, COUNTS and DCOUNT: TAFC PB201214 counts nonoverlapping matches
   under prime and overlapping ones under jbase (tests/tafc/
   emulation-rules-*.b). */
static size_t count_matches(const char *s, const char *needle)
{
    return count_bytes(s, jbc_size(s), needle, jbc_size(needle), !jbc_emulation_prime);
}

const char *jbc_count(const char *s, const char *separator)
{
    return size_value(count_matches(s, separator));
}

const char *jbc_dcount(const char *s, const char *separator)
{
    if (!jbc_size(s)) return "0";
    /* An empty delimiter counts one more than the length, as TAFC PB201214
       does (tests/tafc/search-counts-t24.b). */
    if (!jbc_size(separator)) return size_value(jbc_size(s) + 1);
    return size_value(1 + count_matches(s, separator));
}

/* A FIELD position or count below 1 means 1 (TAFC, tests/tafc/field-edges.b);
   a fraction truncates and text that is not a number is 0, so 1
   (tests/tafc/field-positions.b). */
static int64_t field_index(const char *s, const char *file, int line, int column)
{
    (void)file, (void)line, (void)column;
    int64_t value = index_value(s);
    return value < 1 ? 1 : value;
}

/* Each selected range fits inside its input, including separators between
   selected fields. A missing occurrence has no start pointer. */
static const char *field_range(const char *s, const char *limit, const char *separator,
                               size_t width, int64_t first, int64_t count, size_t *bytes)
{
    while (first > 1) {
        const char *next = width ? find_bytes(s, (size_t)(limit - s), separator, width) : NULL;
        if (!next) {
            *bytes = 0;
            return NULL;
        }
        s = next + width;
        --first;
    }
    const char *end = s;
    while (width && count--) {
        const char *next = find_bytes(end, (size_t)(limit - end), separator, width);
        if (!next) break;
        end = next;
        if (!count) {
            *bytes = (size_t)(end - s);
            return s;
        }
        end += width;
    }
    *bytes = (size_t)(limit - s);
    return s;
}

static size_t field_before, field_after;

const char *jbc_col1(void)
{
    return size_value(field_before);
}

const char *jbc_col2(void)
{
    return size_value(field_after);
}

/* GROUPSTORE value IN target USING start, replace, delimiter: with replace
   0, value goes in before group start; otherwise it replaces group start.
   Missing groups are added empty, and a start below 1 means 1. The guide's
   example and TAFC PB201214 (tests/tafc/groupstore.b) agree. */
const char *jbc_groupstore(const char *target, const char *value, const char *start,
                           const char *replace, const char *delimiter,
                           const char *file, int line, int column)
{
    int64_t first = field_index(start, file, line, column);
    struct decimal n;
    int replacing = parse_decimal(replace, &n) && n.sign != 0;
    size_t width = strlen(delimiter);
    if (!width) return replacing ? value : jbc_concat(value, target);
    /* Find the start of group first, padding with delimiters if needed. */
    const char *p = target;
    int64_t group = 1;
    while (group < first) {
        const char *next = strstr(p, delimiter);
        if (!next) break;
        p = next + width;
        ++group;
    }
    const char *prefix_end = p, *suffix = p;
    size_t padding = (size_t)(first - group);
    if (padding) {
        prefix_end = target + strlen(target);
        suffix = prefix_end;
    } else if (replacing) {
        const char *next = strstr(p, delimiter);
        suffix = next ? next : p + strlen(p);
    }
    size_t prefix = (size_t)(prefix_end - target), added = strlen(value), rest = strlen(suffix);
    size_t size = prefix + padding * width + added + (replacing || padding ? 0 : width) + rest;
    char *out = allocate(size), *w = out;
    memcpy(w, target, prefix);
    w += prefix;
    for (size_t i = 0; i < padding; ++i) { memcpy(w, delimiter, width); w += width; }
    memcpy(w, value, added);
    w += added;
    if (!replacing && !padding) { memcpy(w, delimiter, width); w += width; }
    memcpy(w, suffix, rest);
    w[rest] = '\0';
    return out;
}

const char *jbc_field(const char *s, const char *separator, const char *start,
                      const char *count, const char *file, int line, int column)
{
    int64_t first = field_index(start, file, line, column);
    int64_t length = field_index(count, file, line, column);
    size_t bytes, size = jbc_size(s), width = jbc_size(separator);
    /* TAFC PB201214 takes only the first byte of a longer delimiter when it
       returns more than one field: FIELD('a::b::c', '::', 2, 2) is :b
       (tests/tafc/field-columns.b). */
#ifndef JBC_UTF
    if (length > 1 && width > 1) width = 1;
#endif
    const char *selected = field_range(s, s + size, separator, width, first, length, &bytes);
    /* COL1() is the offset of the field and COL2() one past its end; with an
       empty delimiter the field is the whole string (0 and its length + 1). */
    field_before = selected && width ? (size_t)(selected - s) : 0;
    field_after = selected ? field_before + bytes + 1 : 0;
    if (!bytes) return "";
    if (selected == s && bytes == size) return s;
    char *field = allocate(bytes);
    memcpy(field, selected, bytes);
    return finish_bytes(field, bytes);
}

const char *jbc_field_replace(const char *s, const char *separator, const char *start,
                              const char *count, const char *file, int line, int column,
                              const char *replacement, int append)
{
    int64_t first = field_index(start, file, line, column);
    int64_t length = field_index(count, file, line, column);
    /* TAFC PB201214 assigns with the first byte of the delimiter only, and
       when the field is past the end or is an empty last field it writes a
       delimiter after the value: '' with ['*', 3, 1] = 'v' is **v*
       (tests/tafc/zero-positions.b). */
#ifdef JBC_UTF
    /* Unit test builds follow TAFJ, for which R19's tests were written: the
       whole delimiter, and no delimiter after the value. */
    size_t width = jbc_size(separator), size = jbc_size(s), take;
#else
    size_t width = jbc_size(separator) ? 1 : 0, size = jbc_size(s), take;
#endif
    const char *selected = field_range(s, s + size, separator, width, first, length, &take);
    size_t prefix = selected ? (size_t)(selected - s) : size;
    size_t padding = 0;
#ifdef JBC_UTF
    int closing = 0;
#else
    int closing = width && (!selected || (prefix + take == size
                                          && (!take || s[size - 1] == *separator)));
#endif
    if (!selected) {
        if (!width)
            numeric_error(file, line, column, "cannot extend fields with an empty delimiter");
#ifdef JBC_UTF
        uintmax_t missing = (uintmax_t)(first - 1) - occurrences(s, separator);
#else
        uintmax_t missing = (uintmax_t)(first - 1) - occurrences(s, (const char[]){*separator, '\0'});
#endif
        if (missing > (uintmax_t)PTRDIFF_MAX / 2 / width)
            numeric_error(file, line, column, "field replacement is too large");
        padding = (size_t)missing * width;
    }
    if (append) {
        prefix += take;
        take = 0;
    }
    size_t kept = size - take, added = jbc_size(replacement);
    if (padding > SIZE_MAX - kept - 1 || added > SIZE_MAX - kept - padding - 1)
        numeric_error(file, line, column, "field replacement is too large");
    size_t total = kept + padding + added + (size_t)closing;
    char *out = allocate(total);
    memcpy(out, s, prefix);
    for (size_t offset = 0; offset < padding; offset += width)
        memcpy(out + prefix + offset, separator, width);
    memcpy(out + prefix + padding, replacement, added);
    memcpy(out + prefix + padding + added, s + prefix + take, size - prefix - take);
    if (closing) out[total - 1] = *separator;
    return finish_bytes(out, total);
}

const char *jbc_reuse_scalar(const char *value, const char *message, const char *file, int line, int column)
{
    (void)message, (void)file, (void)line, (void)column;
    return value;
}

/* A REUSE side that runs out of siblings repeats its last element, and an
   empty element of it takes the last nonempty one, at every level (TAFC
   PB201214: ADDS(REUSE(5:@VM:''), 1:@VM:1:@VM:1) is 6]6]6, and
   ADDS(REUSE(1:@VM:2), 3) is 4]2; tests/tafc/multivalue-functions.b). */
struct array_cursor {
    const char *item, *end, *next, *last;
    size_t length, last_length;
    unsigned mark;
    int present;
    int reuse;
};

static int array_mark(char c)
{
    unsigned char byte = (unsigned char)c;
    return byte >= 252 && byte <= 254;
}

static void read_array_item(struct array_cursor *cursor, const char *item)
{
    size_t length = 0;
    while (item + length < cursor->end && !array_mark(item[length])) ++length;
    cursor->mark = item + length < cursor->end ? (unsigned char)item[length] : 256;
    cursor->next = item + length + 1;
    if (cursor->reuse && !length && cursor->last) {
        cursor->item = cursor->last;
        cursor->length = cursor->last_length;
        return;
    }
    cursor->item = item;
    cursor->length = length;
    if (length) {
        cursor->last = item;
        cursor->last_length = length;
    }
}

static struct array_cursor array_cursor(const char *text, int reuse, int present)
{
    struct array_cursor cursor = {0};
    cursor.present = present;
    cursor.reuse = reuse;
    cursor.end = text + jbc_size(text);
    read_array_item(&cursor, text);
    return cursor;
}

/* The higher-level mark waits while the other side visits its siblings;
   a REUSE side keeps its element meanwhile. */
static void advance_array_item(struct array_cursor *cursor, unsigned mark)
{
    if (cursor->mark == mark) {
        cursor->present = 1;
        read_array_item(cursor, cursor->next);
    } else if (!cursor->reuse) {
        cursor->present = 0;
    }
}

/* Run once to size the result, then again to fill it. A side that reaches
   a higher-level mark waits while the other emits its remaining siblings. */
static size_t join_array_elements(const char *left, const char *separator, const char *right,
                              int reuse_left, int reuse_right, char *out)
{
    size_t used = 0, width = jbc_size(separator);
    struct array_cursor lhs = array_cursor(left, reuse_left, jbc_size(left) != 0);
    struct array_cursor rhs = array_cursor(right, reuse_right, jbc_size(right) != 0);
    for (;;) {
        size_t a = lhs.present ? lhs.length : 0;
        size_t b = rhs.present ? rhs.length : 0;
        /* SPLICE joins every pair, empty elements too, as TAFC PB201214
           does (tests/tafc/literals-and-trim.b); CATS has no separator.
           Unit test builds follow TAFJ, which leaves out a pair whose
           elements are both empty. */
#ifdef JBC_UTF
        if (!width || a || b)
#endif
        {
            if (a > SIZE_MAX - used || width > SIZE_MAX - used - a ||
                b > SIZE_MAX - used - a - width) fail("array concatenation result too large");
            if (out) {
                memcpy(out + used, lhs.item, a);
                memcpy(out + used + a, separator, width);
                memcpy(out + used + a + width, rhs.item, b);
            }
            used += a + width + b;
        }
        unsigned mark = lhs.mark < rhs.mark ? lhs.mark : rhs.mark;
        if (mark == 256) return used;
        if (used == SIZE_MAX) fail("array concatenation result too large");
        if (out) out[used] = (char)mark;
        ++used;
        advance_array_item(&lhs, mark);
        advance_array_item(&rhs, mark);
    }
}

static const char *join_arrays(const char *left, const char *separator, const char *right,
                       int reuse_left, int reuse_right)
{
    size_t length = join_array_elements(left, separator, right, reuse_left, reuse_right, NULL);
    char *out = allocate(length);
    join_array_elements(left, separator, right, reuse_left, reuse_right, out);
    return finish_bytes(out, length);
}

const char *jbc_splice(const char *left, const char *separator, const char *right,
                       int reuse_left, int reuse_right)
{
#ifdef JBC_UTF
    if (!jbc_size(separator) || (!jbc_size(left) && !jbc_size(right))) return "";
#endif
    return join_arrays(left, separator, right, reuse_left, reuse_right);
}

const char *jbc_cats(const char *left, const char *right, int reuse_left, int reuse_right)
{
    if (!jbc_size(left)) return right;
    if (!jbc_size(right)) return left;
    return join_arrays(left, "", right, reuse_left, reuse_right);
}

/* Supply NUL-terminated scalar views at the original array's byte offsets. */
static char *split_array_items(const char *array, size_t *marks)
{
    size_t length = jbc_size(array);
    char *copy = malloc(length + 1);
    if (!copy) fail("out of memory");
    memcpy(copy, array, length);
    copy[length] = '\0';
    for (size_t i = 0; i < length; ++i) {
        if (!array_mark(copy[i])) continue;
        copy[i] = '\0';
        if (marks) ++*marks;
    }
    return copy;
}

static int holds_nul(const char *value)
{
    size_t i;
    return nul_find(value, &i);
}

/* The end, in the split copy, of the element that starts at item. */
static const char *item_end(const char *source, const char *items, const char *item)
{
    if (!holds_nul(source)) return item + strlen(item);
    size_t length = jbc_size(source), i = (size_t)(item - items);
    while (i < length && !array_mark(source[i])) ++i;
    return items + i;
}

static const char *item_value(const char *source, const char *item, const char *end);

/* The cursor's element of source as a value, using the split copy items
   unless the array holds byte 0. */
static const char *cursor_value(const struct array_cursor *cursor, const char *source,
                                const char *items)
{
    const char *item = items + (cursor->item - source);
    return item_value(source, item, item + cursor->length);
}

/* The element from item to end as a value: the split copy itself, or a
   sized copy when the array holds byte 0. */
static const char *item_value(const char *source, const char *item, const char *end)
{
    if (!holds_nul(source)) return item;
    char *out = allocate((size_t)(end - item));
    memcpy(out, item, (size_t)(end - item));
    return finish_bytes(out, (size_t)(end - item));
}

const char *jbc_nums(const char *source)
{
    size_t marks = 0;
    char *items = split_array_items(source, &marks);
    if (marks > (SIZE_MAX - 1) / 2) fail("NUMS result too large");
    char *out = allocate(2 * marks + 1), *write = out;
    for (const char *item = items;;) {
        const char *end = item + strlen(item);
        char mark = source[end - items];
        *write++ = *jbc_num(item);
        *write++ = mark;
        if (!mark) break;
        item = end + 1;
    }
    free(items);
    return out;
}

/* Apply a scalar function to each element, keeping the original marks. */
static const char *map_elements(const char *source, const char *(*each)(const char *))
{
    char *items = split_array_items(source, NULL);
    const char *out = "";
    for (const char *item = items;;) {
        const char *end = item_end(source, items, item);
        char mark[2] = {source[end - items], '\0'};
        out = jbc_concat(out, jbc_concat(each(item_value(source, item, end)), mark));
        if (!*mark) break;
        item = end + 1;
    }
    free(items);
    return out;
}

const char *jbc_nots(const char *source)
{
    return map_elements(source, jbc_not);
}

const char *jbc_lens(const char *source)
{
    return map_elements(source, jbc_len);
}

const char *jbc_counts(const char *source, const char *needle)
{
    size_t length = jbc_size(source), marks = 0;
    char *items = split_array_items(source, &marks);
    /* A count fits within each nonempty item. Empty items grow by one byte. */
    if (marks >= SIZE_MAX - length) fail("COUNTS result too large");
    size_t capacity = length + marks + 1;
    char *out = allocate(capacity), *write = out;
    for (const char *item = items;;) {
        const char *end = item_end(source, items, item);
        char mark = source[end - items];
        size_t available = capacity - (size_t)(write - out) + 1;
        /* An empty last element gives '', not 0 (TAFC PB201214,
           tests/tafc/literals-and-trim.b). */
        if (mark || end != item)
            write += snprintf(write, available, "%zu",
                              count_matches(item_value(source, item, end), needle));
        *write++ = mark;
        if (!mark) break;
        item = end + 1;
    }
    free(items);
    return out;
}

/* ICONVS and OCONVS apply the whole chain of codes to each element, as
   TAFC PB201214 does (tests/tafc/conversion-chains.b), and keep every
   element: one that does not convert becomes what ICONV or OCONV gives it.
   Each element sets STATUS() as ICONV or OCONV would, so the last one
   decides what is left. */
static const char *convert_array(const char *source, const char *mask, int input,
                                 const char *file, int line, int column)
{
    char *items = split_array_items(source, NULL);
    const size_t limit = SIZE_MAX - sizeof(struct jbc_buffer) - 1;
    size_t capacity = jbc_size(source), used = 0;
    char *out = allocate(capacity);
    for (const char *item = items;;) {
        const char *end = item_end(source, items, item);
        const char *value = convert_chain(item_value(source, item, end), mask,
                                          input ? iconv_code : oconv_code, file, line, column);
        char mark = source[end - items];
        size_t bytes = jbc_size(value), separator = mark != '\0';
        if (bytes > limit - used || separator > limit - used - bytes)
            numeric_error(file, line, column, input ? "ICONVS result too large"
                                                    : "OCONVS result too large");
        size_t required = used + bytes + separator;
        if (required > capacity) {
            capacity = required <= limit / 2 ? 2 * required : required;
            char *larger = allocate(capacity);
            memcpy(larger, out, used);
            out = larger;
        }
        memcpy(out + used, value, bytes);
        used += bytes;
        out[used++] = mark;
        if (!mark) break;
        item = end + 1;
    }
    free(items);
    return finish_bytes(out, used - 1);
}

const char *jbc_iconvs(const char *source, const char *mask, const char *file, int line, int column)
{
    /* An empty mask returns the value, as ICONV does (TAFC PB201214,
       tests/tafc/fuzz-batch-1.b). */
    if (!*mask) return source;
    return convert_array(source, mask, 1, file, line, column);
}

const char *jbc_oconvs(const char *source, const char *mask, const char *file, int line, int column)
{
    if (!*mask) return source;
    return convert_array(source, mask, 0, file, line, column);
}

const char *jbc_fmts(const char *source, const char *mask, const char *file, int line, int column)
{
    if (!*source) return jbc_fmt(source, mask, file, line, column);
    char *items = split_array_items(source, NULL);
    const size_t limit = SIZE_MAX - sizeof(struct jbc_buffer) - 1;
    size_t capacity = jbc_size(source), used = 0;
    char *out = allocate(capacity);
    for (const char *item = items;;) {
        const char *end = item_end(source, items, item);
        char mark = source[end - items];
        const char *formatted = jbc_fmt(item_value(source, item, end), mask, file, line, column);
        size_t bytes = jbc_size(formatted), separator = mark != '\0';
        if (bytes > limit - used || separator > limit - used - bytes)
            numeric_error(file, line, column, "FMTS result too large");
        size_t required = used + bytes + separator;
        if (required > capacity) {
            capacity = required <= limit / 2 ? 2 * required : required;
            char *larger = allocate(capacity);
            memcpy(larger, out, used);
            out = larger;
        }
        memcpy(out + used, formatted, bytes);
        used += bytes;
        out[used++] = mark;
        if (!mark) break;
        item = end + 1;
    }
    free(items);
    return finish_bytes(out, used - 1);
}

static const char *prime_element(const char *item, const char *file, int line, int column)
{
    struct decimal n;
    const char *value = trim_blanks(item);
    if (!*value) return "0";
    (void)file, (void)line, (void)column;
    /* TAFC PB201214 takes text as 0 without a warning here
       (tests/tafc/multivalue-functions.b). */
    return parse_decimal(value, &n) ? value : "0";
}

static const char *array_arithmetic(char op, int warn_on_zero_divisor, const char *left, const char *right,
                                     int reuse_left, int reuse_right,
                                     const char *file, int line, int column)
{
    /* The + - * / operators and MOD take elements as ADDS does under prime,
       under both emulations; op is then upper case: P S M D R. */
    int operator = op >= 'A' && op <= 'Z';
    if (operator) op = op == 'P' ? '+' : op == 'S' ? '-' : op == 'M' ? '*' : op == 'D' ? '/' : '%';
    struct array_cursor lhs = array_cursor(left, reuse_left, 1);
    struct array_cursor rhs = array_cursor(right, reuse_right, 1);
    char *left_items = split_array_items(left, NULL);
    char *right_items = split_array_items(right, NULL);
    const size_t limit = SIZE_MAX - sizeof(struct jbc_buffer) - 1;
    size_t capacity = strlen(left), right_length = strlen(right), used = 0;
    if (capacity < right_length) capacity = right_length;
    char *out = allocate(capacity);
    for (;;) {
        const char *a = left_items + (lhs.item - left);
        const char *b = right_items + (rhs.item - right);
        const char *item = "";
        if (operator || jbc_emulation_prime) {
            /* Prime: a missing or empty element is 0, and a nonnumeric one
               warns and is 0 (TAFC PB201214, tests/snippets/adds.b). */
            const char *x = prime_element(lhs.present ? a : "", file, line, column);
            const char *y = prime_element(rhs.present ? b : "", file, line, column);
            /* A zero divisor gives 0 without a warning. */
            struct decimal divisor;
            if (op == '%') item = jbc_mod(x, y, NULL, file, line, column);
            else item = op == '/' && parse_decimal(y, &divisor) && !divisor.sign
                       ? "0" : arithmetic(op, x, y, 0, file, line, column);
        } else if (op == '-') {
            const char *minuend = lhs.present && *a ? a : "0";
            const char *subtrahend = rhs.present && *b ? b : "0";
            item = jbc_arithmetic('-', minuend, subtrahend, file, line, column);
        } else if (!lhs.present || !rhs.present) {
            item = "0";
            if (op == '+') item = lhs.present ? a : b;
            else if (op == '/' && lhs.present) item = a;
        } else if (*a && *b) {
            item = arithmetic(op, a, b, warn_on_zero_divisor, file, line, column);
        }

        size_t bytes = strlen(item);
        unsigned mark = lhs.mark < rhs.mark ? lhs.mark : rhs.mark;
        size_t separator = mark != 256;
        if (bytes > limit - used || separator > limit - used - bytes)
            numeric_error(file, line, column, "array arithmetic result too large");
        size_t required = used + bytes + separator;
        if (required > capacity) {
            capacity = required <= limit / 2 ? 2 * required : required;
            char *larger = allocate(capacity);
            memcpy(larger, out, used);
            out = larger;
        }
        memcpy(out + used, item, bytes);
        used += bytes;
        if (mark == 256) break;
        out[used++] = (char)mark;
        advance_array_item(&lhs, mark);
        advance_array_item(&rhs, mark);
    }
    out[used] = '\0';
    free(left_items);
    free(right_items);
    return out;
}

const char *jbc_adds(const char *left, const char *right, int reuse_left, int reuse_right,
                     const char *file, int line, int column)
{
    return array_arithmetic('+', 0, left, right, reuse_left, reuse_right, file, line, column);
}

const char *jbc_subs(const char *left, const char *right, int reuse_left, int reuse_right,
                     const char *file, int line, int column)
{
    return array_arithmetic('-', 0, left, right, reuse_left, reuse_right, file, line, column);
}

const char *jbc_muls(const char *left, const char *right, int reuse_left, int reuse_right,
                     const char *file, int line, int column)
{
    return array_arithmetic('*', 0, left, right, reuse_left, reuse_right, file, line, column);
}

const char *jbc_divs(const char *left, const char *right, int reuse_left, int reuse_right,
                     const char *file, int line, int column)
{
    return array_arithmetic('/', 1, left, right, reuse_left, reuse_right, file, line, column);
}

const char *jbc_divide_reuse(const char *left, const char *right, int reuse_left, int reuse_right,
                             const char *file, int line, int column)
{
    return array_arithmetic('/', 0, left, right, reuse_left, reuse_right, file, line, column);
}

/* An arithmetic operator with REUSE on either side (TAFC PB201214,
   tests/tafc/array-operators.b). */
const char *jbc_reuse_operator(char op, const char *left, const char *right, int reuse_left,
                               int reuse_right, const char *file, int line, int column)
{
    char mode = op == '+' ? 'P' : op == '-' ? 'S' : op == '*' ? 'M' : 'D';
    return array_arithmetic(mode, 0, left, right, reuse_left, reuse_right, file, line, column);
}

int jbc_has_marks(const char *value)
{
    for (const unsigned char *p = (const unsigned char *)value; *p; ++p)
        if (*p >= 252 && *p <= 254) return 1;
    return 0;
}

/* TAFC PB201214 applies + - * / to a dynamic array element by element, a
   missing, empty or text element being 0 and a zero divisor giving 0:
   (1:@VM:2) + 10 is 11]2 (tests/tafc/array-operators.b). */
const char *jbc_operator(char op, const char *left, const char *right,
                         const char *file, int line, int column)
{
    if (jbc_has_marks(left) || jbc_has_marks(right))
        return jbc_reuse_operator(op, left, right, 0, 0, file, line, column);
    const char *result = arithmetic(op, left, right, 0, file, line, column);
    /* Division gives a floating-point number, and so does arithmetic on one
       (tests/tafc/float-positions.b). */
    if (op == '/' || is_floating(left) || is_floating(right)) return floating(result);
    return result;
}

static const char *array_sign(const char *source, int absolute, const char *file, int line, int column)
{
    if (!*source) return "0";
    size_t marks = 0, length = strlen(source);
    char *items = split_array_items(source, &marks);
    /* A decimal can gain a minus sign and a leading zero. */
    const size_t limit = SIZE_MAX - sizeof(struct jbc_buffer) - 1;
    if (length > limit || marks + 1 > (limit - length) / 2)
        numeric_error(file, line, column, absolute ? "ABSS result too large" : "NEGS result too large");
    char *out = allocate(length + 2 * (marks + 1)), *write = out;
    for (const char *item = items;;) {
        const char *value = "";
        if (!*item) value = "0"; /* TAFC PB201214 under both emulations */
        else if (*item && absolute) {
            /* A text element as ABS takes it (TAFC PB201214). */
            struct decimal n;
            const char *number = jbc_emulation_prime ? trim_blanks(item) : item;
            value = parse_decimal(number, &n)
                ? absolute_value(number, "ABSS requires numeric elements", file, line, column)
                : text_absolute(item);
        }
        else if (*item)
            value = negative_value(item, "NEGS", file, line, column);
        size_t bytes = strlen(value);
        memcpy(write, value, bytes);
        write += bytes;

        const char *end = item + strlen(item);
        char mark = source[end - items];
        *write++ = mark;
        if (!mark) break;
        item = end + 1;
    }
    free(items);
    return out;
}

const char *jbc_negs(const char *source, const char *file, int line, int column)
{
    return array_sign(source, 0, file, line, column);
}

const char *jbc_abss(const char *source, const char *file, int line, int column)
{
    return array_sign(source, 1, file, line, column);
}

enum array_order { ARRAY_LESS = 1, ARRAY_EQUAL = 2, ARRAY_GREATER = 4 };

static int array_pair_matches(const char *left, const char *right, unsigned orders)
{
    /* An empty element is 0, then compared as the operators compare: EQS('',
       '-0') is 1 and GTS('', ' ') is 1, as '0' sorts after ' ' (TAFC
       PB201214, tests/tafc/element-comparisons.b). */
    if (!jbc_size(left)) left = "0"; /* byte 0 is not empty */
    if (!jbc_size(right)) right = "0";
    int compare = jbc_compare(left, right, jbc_precision);
    unsigned order = compare < 0 ? ARRAY_LESS : compare > 0 ? ARRAY_GREATER : ARRAY_EQUAL;
    return (orders & order) != 0;
}

static const char *compare_array_items(const char *left, const char *right, int reuse_left,
                                       int reuse_right, unsigned orders)
{
    struct array_cursor lhs = array_cursor(left, reuse_left, 1);
    struct array_cursor rhs = array_cursor(right, reuse_right, 1);
    /* TAFC PB201214 compares every pair, a missing element as '':
       EQS('', '') is 1 and EQS(1:@VM:'', '':@VM:5) is 0]0]0
       (tests/tafc/multivalue-functions.b). */
    if (lhs.mark == 256 && rhs.mark == 256 && !reuse_left && !reuse_right)
        return array_pair_matches(left, right, orders) ? "1" : "0";

    size_t marks = 0;
    char *a = split_array_items(left, &marks);
    char *b = split_array_items(right, &marks);
    if (marks > (SIZE_MAX - 1) / 2) fail("array comparison result too large");
    char *out = allocate(2 * marks + 1), *write = out;
    for (;;) {
        const char *value_left = lhs.present ? cursor_value(&lhs, left, a) : "";
        const char *value_right = rhs.present ? cursor_value(&rhs, right, b) : "";
        *write++ = array_pair_matches(value_left, value_right, orders) ? '1' : '0';
        unsigned mark = lhs.mark < rhs.mark ? lhs.mark : rhs.mark;
        if (mark == 256) break;
        *write++ = (char)mark;
        advance_array_item(&lhs, mark);
        advance_array_item(&rhs, mark);
    }
    *write = '\0';
    free(a);
    free(b);
    return out;
}

const char *jbc_eqs(const char *left, const char *right, int reuse_left, int reuse_right)
{
    return compare_array_items(left, right, reuse_left, reuse_right, ARRAY_EQUAL);
}

const char *jbc_nes(const char *left, const char *right, int reuse_left, int reuse_right)
{
    return compare_array_items(left, right, reuse_left, reuse_right, ARRAY_LESS | ARRAY_GREATER);
}

const char *jbc_les(const char *left, const char *right, int reuse_left, int reuse_right)
{
    return compare_array_items(left, right, reuse_left, reuse_right, ARRAY_LESS | ARRAY_EQUAL);
}

const char *jbc_lts(const char *left, const char *right, int reuse_left, int reuse_right)
{
    return compare_array_items(left, right, reuse_left, reuse_right, ARRAY_LESS);
}

const char *jbc_ges(const char *left, const char *right, int reuse_left, int reuse_right)
{
    return compare_array_items(left, right, reuse_left, reuse_right, ARRAY_GREATER | ARRAY_EQUAL);
}

const char *jbc_gts(const char *left, const char *right, int reuse_left, int reuse_right)
{
    return compare_array_items(left, right, reuse_left, reuse_right, ARRAY_GREATER);
}

const char *jbc_fields(const char *source, const char *separator, const char *start,
                       const char *count, const char *file, int line, int column)
{
    int64_t first = field_index(start, file, line, column);
    int64_t length = field_index(count, file, line, column);
    size_t width = jbc_size(separator), size = jbc_size(source);
#ifndef JBC_UTF
    if (length > 1 && width > 1) width = 1;
#endif
    char *out = allocate(size);
    memcpy(out, source, size);
    char *write = out, *item = out, *limit = out + size;
    for (;;) {
        char *end = item;
        while (end < limit && !array_mark(*end)) ++end;
        char mark = end < limit ? *end : '\0';
        size_t bytes;
        const char *selected = field_range(item, end, separator, width, first, length, &bytes);
        /* COL1() and COL2() follow each element, as FIELD sets them
           (TAFC PB201214, tests/tafc/field-columns.b). */
        field_before = selected && width ? (size_t)(selected - item) : 0;
        field_after = selected ? field_before + bytes + 1 : 0;
        if (selected) memmove(write, selected, bytes);
        write += bytes;
        if (!mark) return finish_bytes(out, (size_t)(write - out));
        *write++ = mark;
        item = end + 1;
    }
}

#if defined(JBC_HASHED_FILES) && !defined(__wasi__) && !defined(JBC_UTF)
#define JBC_DISK_FILES 1
#include <dirent.h>
#include <fcntl.h>
#include <pwd.h>
#include <sys/stat.h>
#include <unistd.h>

/* jBASE files on disk: the hashed types J4 (HASH4), JR (HASHR), J3 (HASH3)
   and JP (HASHP), read and written as TAFC PB201214 does it, and UD, a
   directory with a file for each record. jfiles/src/jfiles/j4.py, jr.py,
   j3.py and jp.py are the same routines as Python models, which reproduce
   TAFC's files byte for byte; the guide's chapters on the file formats
   describe the layouts. Every operation reads the group of its key from
   the file, so nothing is cached between statements, and takes the locks
   TAFC takes, so that programs of both can work on one file. Encrypted
   files, secondary indexes and the JR secure-update log are not
   implemented. */

#define HASHED_CORRUPT 2007 /* the status TAFC gives for a damaged group */
#define HASHED_SHORT 22 /* and for a file that ends before a frame does */
#define HASHED_PAGE 0x1000

#define J4_HEADER 0x98
#define J4_FRAME_HEADER 0x34
#define J4_RECORD_HEADER 0x10
#define J4_FREE_INFO 0x30 /* free head (8), free count (4), end of file (8) */

#define JR_TABLE 0xd8 /* the pointer table in the header */
#define JR_FRAME_HEADER 0x18
#define JR_RECORD_HEADER 0x0c
#define JR_OUTSIDE 0x10000 /* in the key length field: the body is out of the group */
#define JR_FREE_HEAD 0x2c
#define JR_FREE_COUNT 0x34
#define JR_END_OF_FILE 0x38
#define JR_DATA 0xdada
#define JR_POINTERS 0xcafe
#define JR_BODY 0xbeef
#define JR_FREE 0xdead
#define JR_DEPTH 64 /* more nested pointer frames than this is damage */

/* J3 and JP frames start with the offsets of the next and the previous
   frame, 4 bytes each in J3 and 8 in JP. The fields below follow them. */
#define J3_KIND 0
#define J3_USED 4 /* also the size of a body frame's header */
#define J3_SEQ 8
#define J3_STAMP 12 /* also the size of an overflow frame's header */
#define J3_OUTSIDE 16 /* how many records have their body out of the group */
#define J3_BASE_HEADER 20
#define J3_BASE 1
#define J3_OVERFLOW 2
#define J3_BODY 3
#define J3_FREE 4

struct hashed_bytes {
    unsigned char *data;
    size_t length, capacity;
};

struct hashed_file {
    int fd, writable;
    char type; /* '4', 'R', '3' (J3), 'P' (JP) or 'U' (UD) */
    int error; /* of the operation in progress */
    uint32_t frame_size, secondary, groups, hash_method;
    uint64_t group_offset;
    uint32_t pointer; /* J3 and JP: the size of a file offset */
    /* JR */
    uint32_t revision, min_split, deallocate, internal[3], external[32];
    int internals, externals;
    /* TAFC keeps one frame buffer per open JR, J3 or JP file and builds
       frames in it without clearing it, so its history shows in the file. */
    unsigned char *work;
    char *found; /* the path the file was found by, for STATUS */
    char path[];
};

struct hashed_record {
    size_t at, size, key_length, length;
    int outside;
    uint64_t pointer;
};

static void hashed_reserve(struct hashed_bytes *b, size_t more)
{
    if (more > SIZE_MAX - b->length) fail("record group is too large");
    size_t needed = b->length + more;
    if (needed <= b->capacity) return;
    size_t capacity = b->capacity ? b->capacity : 256;
    while (capacity < needed) capacity = capacity > SIZE_MAX / 2 ? needed : capacity * 2;
    unsigned char *data = realloc(b->data, capacity);
    if (!data) fail("out of memory");
    b->data = data;
    b->capacity = capacity;
}

static void hashed_add(struct hashed_bytes *b, const void *data, size_t size)
{
    hashed_reserve(b, size);
    if (size) memcpy(b->data + b->length, data, size);
    b->length += size;
}

static void hashed_add_zeros(struct hashed_bytes *b, size_t size)
{
    hashed_reserve(b, size);
    memset(b->data + b->length, 0, size);
    b->length += size;
}

/* Replace the bytes from start to end with the given ones. */
static void hashed_splice(struct hashed_bytes *b, size_t start, size_t end, const void *data,
                          size_t size)
{
    size_t tail = b->length - end;
    if (size > end - start) hashed_reserve(b, size - (end - start));
    memmove(b->data + start + size, b->data + end, tail);
    if (size) memcpy(b->data + start, data, size);
    b->length = start + size + tail;
}

static void *hashed_memory(size_t size)
{
    void *memory = calloc(size ? size : 1, 1);
    if (!memory) fail("out of memory");
    return memory;
}

static uint32_t get16(const unsigned char *p)
{
    return (uint32_t)p[0] << 8 | p[1];
}

static uint32_t get32(const unsigned char *p)
{
    return (uint32_t)p[0] << 24 | (uint32_t)p[1] << 16 | (uint32_t)p[2] << 8 | p[3];
}

static uint64_t get64(const unsigned char *p)
{
    return (uint64_t)get32(p) << 32 | get32(p + 4);
}

static void put16(unsigned char *p, uint32_t n)
{
    p[0] = (unsigned char)(n >> 8);
    p[1] = (unsigned char)n;
}

static void put32(unsigned char *p, uint32_t n)
{
    put16(p, n >> 16);
    put16(p + 2, n);
}

static void put64(unsigned char *p, uint64_t n)
{
    put32(p, (uint32_t)(n >> 32));
    put32(p + 4, (uint32_t)n);
}

/* Reads and writes stop at the first failure of an operation: what is
   read after it is zeroes and nothing more is written. */
static int hashed_get(struct hashed_file *h, uint64_t at, void *out, size_t size)
{
    size_t done = 0;
    while (!h->error && done < size) {
        ssize_t n = pread(h->fd, (char *)out + done, size - done, (off_t)(at + done));
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) break;
        done += (size_t)n;
    }
    if (done == size) return 1;
    memset((char *)out + done, 0, size - done);
    if (!h->error) h->error = HASHED_SHORT;
    return 0;
}

/* Locks, as TAFC PB201214 takes them (observed with a logger of its fcntl
   calls in the tafc-106034 image on 2026-12-03). Each is a POSIX lock of
   one byte of the data file, and the offset of the byte names what is
   locked: a group, a frame, a field of the header or a record key. The
   offsets of the kinds never meet. The locks hold between processes, not
   inside one. A file that is open for reading takes a read lock where a
   write lock is asked for. A lock the system cannot give is done without,
   and a deadlock fails the operation. */
static int hashed_fcntl(struct hashed_file *h, uint64_t at, uint64_t length, int type, int wait)
{
    if (type == F_WRLCK && !h->writable) type = F_RDLCK;
    struct flock lock;
    memset(&lock, 0, sizeof lock);
    lock.l_type = (short)type;
    lock.l_whence = SEEK_SET;
    lock.l_start = (off_t)at;
    lock.l_len = (off_t)length;
    while (fcntl(h->fd, wait ? F_SETLKW : F_SETLK, &lock))
        if (errno != EINTR) return 0;
    return 1;
}

static void hashed_lock(struct hashed_file *h, uint64_t at, int type)
{
    if (!hashed_fcntl(h, at, 1, type, 1) && errno == EDEADLK && !h->error) h->error = EDEADLK;
}

static void hashed_unlock(struct hashed_file *h, uint64_t at)
{
    hashed_fcntl(h, at, 1, F_UNLCK, 0);
}

/* The kind of lock another process holds on a byte, or F_UNLCK. */
static int hashed_holder(struct hashed_file *h, uint64_t at)
{
    struct flock lock;
    memset(&lock, 0, sizeof lock);
    lock.l_type = F_WRLCK;
    lock.l_whence = SEEK_SET;
    lock.l_start = (off_t)at;
    lock.l_len = 1;
    return fcntl(h->fd, F_GETLK, &lock) ? F_UNLCK : lock.l_type;
}

/* JRunFileIOLockHash: the byte that stands for a record key in READU,
   READL and RELEASE. It is never a multiple of 512, which the offsets of
   groups and frames are. */
static uint64_t hashed_key_lock(const char *key, size_t length)
{
    uint32_t hash = 0x14a24a5;
    for (size_t i = 0; i < length; ++i) hash = ((unsigned char)key[i] ^ hash) * 0x1000193;
    uint32_t at = hash & 0x7fffffff;
    if (!(hash & 0x1ff) || at <= 0x200)
        do at = (((uint32_t)length + at) & 0x7ffffffe) | 1;
        while (!(at & 0x1ff) || at <= 0x200);
    return at;
}

/* FILELOCK takes this range, which holds the bytes of the record keys and
   of the groups and frames in the first 2 GB. */
#define HASHED_FILE_LOCK 0x1ff
#define HASHED_FILE_LOCK_SIZE 0x7ffffe00

static void hashed_put(struct hashed_file *h, uint64_t at, const void *data, size_t size)
{
    size_t done = 0;
    while (!h->error && done < size) {
        ssize_t n = pwrite(h->fd, (const char *)data + done, size - done, (off_t)(at + done));
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) {
            h->error = 32768;
            break;
        }
        done += (size_t)n;
    }
}

static uint64_t hashed_get64(struct hashed_file *h, uint64_t at)
{
    unsigned char bytes[8];
    hashed_get(h, at, bytes, 8);
    return get64(bytes);
}

static void hashed_put64(struct hashed_file *h, uint64_t at, uint64_t n)
{
    unsigned char bytes[8];
    put64(bytes, n);
    hashed_put(h, at, bytes, 8);
}

static uint32_t hashed_get32(struct hashed_file *h, uint64_t at)
{
    unsigned char bytes[4];
    hashed_get(h, at, bytes, 4);
    return get32(bytes);
}

static void hashed_put32(struct hashed_file *h, uint64_t at, uint32_t n)
{
    unsigned char bytes[4];
    put32(bytes, n);
    hashed_put(h, at, bytes, 4);
}

static uint64_t hashed_size(struct hashed_file *h)
{
    struct stat st;
    if (fstat(h->fd, &st) < 0) {
        if (!h->error) h->error = 32768;
        return 0;
    }
    return (uint64_t)st.st_size;
}

/* The time a write records. JBCC_FILE_TIME, seconds since 1970, replaces
   the clock, which makes the files of a run reproducible. */
static uint64_t hashed_time(void)
{
    const char *fixed = getenv("JBCC_FILE_TIME");
    if (fixed && *fixed) return strtoull(fixed, NULL, 10);
    return (uint64_t)time(NULL);
}

/* JediBaseHashUINT: the hash of a record key for a header hash method. */
static uint64_t hashed_hash(const unsigned char *key, size_t length, uint32_t method)
{
    uint64_t h = 0;
    if (method == 2) {
        for (size_t i = 0; i < length; ++i) {
            h = (h << 4) + key[i];
            uint64_t top = h & 0xf0000000u;
            if (top) h ^= top ^ top >> 24;
        }
        return h & 0x7fffffff;
    }
    if (method == 3) {
        for (size_t i = 0; i < length; ++i) h = h * 10 + key[i];
        return h & 0xffffffffu;
    }
    if (method == 4) {
        for (size_t i = 0; i < length; ++i) h = (h * 10 + key[i]) & 0x7fffffff;
        return h;
    }
    if (method == 5 || method == 6) {
        if (!length) return method == 5 ? 0x14a24a5 : 0x11c9dc5;
        h = method == 5 ? 0x14a24a5 : 0x811c9dc5u;
        for (size_t i = 0; i < length; ++i) h = (key[i] ^ h) * 0x1000193;
        return h & 0x7fffffff;
    }
    for (size_t i = 0; i < length; ++i) h = (h << 4) + key[i];
    return h & 0x7fffffff;
}

/* The next record of a group's bytes, from *at, which moves past it.
   Returns 0 at the end, and at a record that does not fit its group. */
static int hashed_next(struct hashed_file *h, const struct hashed_bytes *d, size_t *at,
                       struct hashed_record *r)
{
    int j4 = h->type == '4';
    size_t header = j4 ? J4_RECORD_HEADER : JR_RECORD_HEADER, offset = h->type == '3' ? 4 : 8;
    if (h->error || *at > d->length || d->length - *at <= header) return 0;
    const unsigned char *p = d->data + *at;
    uint32_t field = get32(p);
    r->at = *at;
    r->key_length = j4 ? field & 0x0fffffff : field & 0xffff;
    r->length = get32(p + 4);
    r->outside = j4 ? r->length >= h->secondary : (field & JR_OUTSIDE) != 0;
    r->pointer = 0;
    size_t key_end = *at + header + r->key_length;
    if (key_end >= d->length || d->data[key_end] != 0xff) {
        h->error = HASHED_CORRUPT;
        return 0;
    }
    r->size = header + r->key_length + 1 + (r->outside ? offset : r->length + 1);
    if (r->size > d->length - *at || (!r->outside && p[r->size - 1] != 0xff)) {
        h->error = HASHED_CORRUPT;
        return 0;
    }
    if (r->outside)
        r->pointer = offset == 4 ? get32(d->data + key_end + 1) : get64(d->data + key_end + 1);
    *at += r->size;
    return 1;
}

static const unsigned char *hashed_key(const struct hashed_file *h, const struct hashed_bytes *d,
                                       const struct hashed_record *r)
{
    return d->data + r->at + (h->type == '4' ? J4_RECORD_HEADER : JR_RECORD_HEADER);
}

static int hashed_find(struct hashed_file *h, const struct hashed_bytes *d, const char *key,
                       size_t key_length, struct hashed_record *r)
{
    size_t at = 0;
    while (hashed_next(h, d, &at, r))
        if (r->key_length == key_length && !memcmp(hashed_key(h, d, r), key, key_length)) return 1;
    return 0;
}

/* J4 frame chains: JRunFileIOLinkRead, JRunFileIONewLink. */

struct j4_chain {
    uint64_t base, *overflow;
    size_t overflows;
    uint32_t seq, flags;
    struct hashed_bytes data;
};

static void j4_free_chain(struct j4_chain *c)
{
    free(c->overflow);
    free(c->data.data);
}

/* A first frame and its overflow frames as one byte string. */
static void j4_read_chain(struct hashed_file *h, uint64_t base, struct j4_chain *c)
{
    memset(c, 0, sizeof *c);
    c->base = base;
    size_t payload = h->frame_size - J4_FRAME_HEADER, capacity = 0;
    unsigned char *frame = hashed_memory(h->frame_size);
    if (hashed_get(h, base, frame, h->frame_size)) {
        uint64_t used = get32(frame + 0x30), previous = base, at = get64(frame);
        uint32_t following = get32(frame + 0x08);
        c->seq = get32(frame + 0x20);
        c->flags = get32(frame + 0x2c);
        hashed_add(&c->data, frame + J4_FRAME_HEADER, payload);
        for (uint32_t i = 0; i < following; ++i) {
            if (!hashed_get(h, at, frame, h->frame_size)) break;
            if (get32(frame + 0x20) != c->seq || get64(frame + 0x0c) != previous) {
                h->error = HASHED_CORRUPT;
                break;
            }
            if (c->overflows == capacity) {
                capacity = capacity ? capacity * 2 : 8;
                c->overflow = realloc(c->overflow, capacity * sizeof *c->overflow);
                if (!c->overflow) fail("out of memory");
            }
            c->overflow[c->overflows++] = at;
            /* The first frame counts as full. Each overflow frame adds the
               bytes it uses. */
            size_t part = get32(frame + 0x30);
            used += part;
            hashed_add(&c->data, frame + J4_FRAME_HEADER, part < payload ? part : payload);
            previous = at;
            at = get64(frame);
        }
        if (used < c->data.length) c->data.length = (size_t)used;
    }
    free(frame);
}

/* jfgetovflink: a frame from the free list, or a new one at the end. */
static uint64_t j4_allocate(struct hashed_file *h)
{
    unsigned char info[0x14];
    hashed_lock(h, J4_FREE_INFO, F_WRLCK);
    hashed_get(h, J4_FREE_INFO, info, sizeof info);
    uint64_t head = get64(info);
    if (head) {
        hashed_get(h, head, info, 8);
        put32(info + 8, get32(info + 8) - 1);
        hashed_put(h, J4_FREE_INFO, info, sizeof info);
        hashed_unlock(h, J4_FREE_INFO);
        return head;
    }
    uint64_t end = get64(info + 0x0c);
    if (!end) end = hashed_size(h);
    if (end % h->frame_size) end += h->frame_size - end % h->frame_size;
    put64(info + 0x0c, end + h->frame_size);
    static const unsigned char zeros[HASHED_PAGE];
    for (uint32_t part = 0; part < h->frame_size; part += HASHED_PAGE)
        hashed_put(h, end + part, zeros, HASHED_PAGE);
    hashed_put(h, J4_FREE_INFO, info, sizeof info);
    hashed_unlock(h, J4_FREE_INFO);
    return end;
}

/* JRunFileIOLinkOverflowRelease: put a frame on the free list. */
static void j4_release(struct hashed_file *h, uint64_t at)
{
    unsigned char info[0x14], page[HASHED_PAGE] = {0};
    hashed_lock(h, J4_FREE_INFO, F_WRLCK);
    hashed_get(h, J4_FREE_INFO, info, sizeof info);
    memcpy(page, info, 8);
    hashed_put(h, at, page, sizeof page);
    put32(info + 8, get32(info + 8) + 1);
    put64(info, at);
    hashed_put(h, J4_FREE_INFO, info, sizeof info);
    hashed_unlock(h, J4_FREE_INFO);
}

/* Write bytes as a chain and return its first frame. A chain that exists
   is rewritten in its own frames: frames it no longer needs go to the free
   list, and frames it lacks are allocated. */
static uint64_t j4_write_chain(struct hashed_file *h, const unsigned char *data, size_t length,
                               uint64_t base, const uint64_t *overflow, size_t overflows,
                               uint32_t seq, uint32_t flags)
{
    uint64_t stamp = hashed_time();
    size_t payload = h->frame_size - J4_FRAME_HEADER;
    size_t count = length / payload + (length % payload || !length);
    if (!base) base = j4_allocate(h);
    unsigned char *frame = hashed_memory(h->frame_size);
    uint64_t at = base, previous = 0;
    size_t spare = 0;
    for (size_t index = 0; index < count && !h->error; ++index) {
        size_t start = index * payload;
        size_t chunk = length - start < payload ? length - start : payload;
        size_t following = count - 1 - index;
        uint64_t after = !following ? 0 : spare < overflows ? overflow[spare++] : j4_allocate(h);
        put64(frame, after);
        put32(frame + 0x08, (uint32_t)following);
        put64(frame + 0x0c, previous);
        put32(frame + 0x14, (uint32_t)index);
        put64(frame + 0x18, base);
        put32(frame + 0x20, seq + 1);
        put64(frame + 0x24, stamp);
        put32(frame + 0x2c, flags | 1);
        put32(frame + 0x30, (uint32_t)chunk);
        if (chunk) memcpy(frame + J4_FRAME_HEADER, data + start, chunk);
        hashed_put(h, at, frame, J4_FRAME_HEADER + chunk);
        previous = at;
        at = after;
    }
    free(frame);
    while (spare < overflows) j4_release(h, overflow[spare++]);
    return base;
}

/* JRunFileIODeleteLink: put every frame of a chain on the free list. */
static void j4_delete_chain(struct hashed_file *h, uint64_t at)
{
    while (at && !h->error) {
        unsigned char head[J4_FRAME_HEADER];
        hashed_get(h, at, head, sizeof head);
        j4_release(h, at);
        at = get64(head);
    }
}

/* A group is locked at its first frame for all of an operation: for
   reading by READ and SELECT and for writing by the others. Taking a frame
   from the free list or giving one to it locks the list in the header. */
static void j4_lock_group(struct hashed_file *h, uint64_t number, int type, struct j4_chain *group)
{
    uint64_t base = h->group_offset + number * h->frame_size;
    hashed_lock(h, base, type);
    j4_read_chain(h, base, group);
}

static void j4_free_group(struct hashed_file *h, struct j4_chain *group)
{
    hashed_unlock(h, group->base);
    j4_free_chain(group);
}

static void j4_read_group(struct hashed_file *h, const char *key, size_t key_length, int type,
                          struct j4_chain *group)
{
    j4_lock_group(h, hashed_hash((const unsigned char *)key, key_length, h->hash_method) % h->groups,
                  type, group);
}

static void j4_write_group(struct hashed_file *h, struct j4_chain *group)
{
    j4_write_chain(h, group->data.data, group->data.length, group->base, group->overflow,
                   group->overflows, group->seq, group->flags);
}

/* JediReadRecordHASH4. */
static int j4_read(struct hashed_file *h, const char *key, size_t key_length,
                   struct hashed_bytes *body)
{
    struct j4_chain group;
    struct hashed_record r;
    j4_read_group(h, key, key_length, F_RDLCK, &group);
    int found = hashed_find(h, &group.data, key, key_length, &r);
    if (found && !r.outside) {
        hashed_add(body, hashed_key(h, &group.data, &r) + key_length + 1, r.length);
    } else if (found) {
        struct j4_chain chain;
        j4_read_chain(h, r.pointer, &chain);
        hashed_add(body, chain.data.data, chain.data.length < r.length ? chain.data.length : r.length);
        j4_free_chain(&chain);
    }
    j4_free_group(h, &group);
    return found;
}

/* JediWriteRecordHASH4. */
static void j4_write(struct hashed_file *h, const char *key, size_t key_length, const char *body,
                     size_t length)
{
    struct j4_chain group;
    struct hashed_record r;
    j4_read_group(h, key, key_length, F_WRLCK, &group);
    int found = hashed_find(h, &group.data, key, key_length, &r);
    if (h->error) {
        j4_free_group(h, &group);
        return;
    }
    int outside = length >= h->secondary;
    unsigned char pointer[8];
    size_t at;
    if (!found) {
        at = group.data.length;
        if (outside)
            put64(pointer, j4_write_chain(h, (const unsigned char *)body, length, 0, NULL, 0, 0, 0));
        hashed_add_zeros(&group.data, J4_RECORD_HEADER);
        hashed_add(&group.data, key, key_length);
        hashed_add(&group.data, "\377", 1);
    } else {
        at = r.at;
        if (r.outside && outside) {
            /* The chain is rewritten in its frames, and its offset stays. */
            struct j4_chain old;
            j4_read_chain(h, r.pointer, &old);
            j4_write_chain(h, (const unsigned char *)body, length, old.base, old.overflow,
                           old.overflows, old.seq, old.flags);
            j4_free_chain(&old);
            put64(pointer, r.pointer);
        } else if (r.outside) {
            j4_delete_chain(h, r.pointer);
        } else if (outside) {
            put64(pointer, j4_write_chain(h, (const unsigned char *)body, length, 0, NULL, 0, 0, 0));
        }
        /* The record keeps its place, and the records after it move. */
        hashed_splice(&group.data, at + J4_RECORD_HEADER + key_length + 1, at + r.size, NULL, 0);
    }
    size_t tail = at + J4_RECORD_HEADER + key_length + 1;
    if (outside) {
        hashed_splice(&group.data, tail, tail, pointer, 8);
    } else {
        hashed_splice(&group.data, tail, tail, "\377", 1);
        hashed_splice(&group.data, tail, tail, body, length);
    }
    put32(group.data.data + at, (uint32_t)key_length);
    put32(group.data.data + at + 4, (uint32_t)length);
    put64(group.data.data + at + 8, hashed_time());
    j4_write_group(h, &group);
    j4_free_group(h, &group);
}

/* JediDeleteRecordHASH4. */
static void j4_delete(struct hashed_file *h, const char *key, size_t key_length)
{
    struct j4_chain group;
    struct hashed_record r;
    j4_read_group(h, key, key_length, F_WRLCK, &group);
    int found = hashed_find(h, &group.data, key, key_length, &r);
    if (!h->error) {
        /* TAFC writes the group back even when it found nothing. */
        if (found) hashed_splice(&group.data, r.at, r.at + r.size, NULL, 0);
        j4_write_group(h, &group);
        if (found && r.outside) j4_delete_chain(h, r.pointer);
    }
    j4_free_group(h, &group);
}

/* JediClearFileHASH4. */
static void j4_clear(struct hashed_file *h)
{
    for (uint32_t number = 0; number < h->groups && !h->error; ++number) {
        struct j4_chain group;
        struct hashed_record r;
        j4_lock_group(h, number, F_WRLCK, &group);
        if (group.data.length > J4_RECORD_HEADER) {
            /* Every record is checked before the first chain is released. */
            size_t at = 0;
            while (hashed_next(h, &group.data, &at, &r)) continue;
            at = 0;
            while (hashed_next(h, &group.data, &at, &r))
                if (r.outside) j4_delete_chain(h, r.pointer);
            group.data.length = 0;
            j4_write_group(h, &group);
        }
        j4_free_group(h, &group);
    }
}

/* The keys of a group's records, each after a field mark. */
static void hashed_add_keys(struct hashed_file *h, const struct hashed_bytes *d,
                            struct hashed_bytes *keys, size_t *count)
{
    struct hashed_record r;
    size_t at = 0;
    while (hashed_next(h, d, &at, &r)) {
        hashed_add(keys, "\376", 1);
        hashed_add(keys, hashed_key(h, d, &r), r.key_length);
        ++*count;
    }
}

/* JediSelectHASH4: by group, then by position in the group. */
static void j4_keys(struct hashed_file *h, struct hashed_bytes *keys, size_t *count)
{
    for (uint32_t number = 0; number < h->groups && !h->error; ++number) {
        struct j4_chain group;
        j4_lock_group(h, number, F_RDLCK, &group);
        hashed_add_keys(h, &group.data, keys, count);
        j4_free_group(h, &group);
    }
}

/* JR. A group is one data frame, found through the header's pointer table
   and then through pointer frames. */

struct jr_group {
    uint64_t parent, frame; /* the offset of the pointer to the frame; the frame, or 0 */
    uint32_t index, level;
    uint64_t held, latch; /* what jr_find_group left locked, or 0 */
    struct hashed_bytes data;
};

/* HASHRLock. A lock is named by an address in the file: of a field or a
   table slot of the header, of a frame, or of a pointer in a pointer
   frame. The byte locked is the address divided by 8 for the header, and
   multiplied by 64 for the others.

   jr_find_group leaves one lock on the group it found, until
   jr_unlock_group. Which one it is depends on where the group's pointer
   is:

   - a table slot that has child slots, or an empty slot: the slot;
   - a slot of the last table level with a frame: the frame;
   - a pointer in a pointer frame, with a frame: the pointer;
   - an empty pointer in a pointer frame: the pointer frame.

   On the way down a frame is locked while it is read, and the lock of a
   pointer is taken before the lock of its frame is given up. A pointer or
   slot is locked for reading by READ and for writing by the others; a
   frame is always locked for writing. Slots that hold a reference to
   child slots are read without a lock. */
static void jr_lock(struct hashed_file *h, uint64_t address, int type)
{
    hashed_lock(h, address <= 0xfff ? address >> 3 : address << 6, type);
}

static void jr_unlock(struct hashed_file *h, uint64_t address)
{
    hashed_unlock(h, address <= 0xfff ? address >> 3 : address << 6);
}

static void jr_unlock_group(struct hashed_file *h, struct jr_group *group)
{
    if (group->latch) jr_unlock(h, group->latch);
    if (group->held) jr_unlock(h, group->held);
    group->latch = group->held = 0;
}

static int jr_read_work(struct hashed_file *h, uint64_t at)
{
    if (!at || at % h->frame_size) {
        if (!h->error) h->error = HASHED_CORRUPT;
        return 0;
    }
    return hashed_get(h, at, h->work, h->frame_size);
}

static void jr_write_work(struct hashed_file *h, uint64_t at)
{
    hashed_put(h, at, h->work, h->frame_size);
}

static uint32_t jr_external(const struct hashed_file *h, uint32_t level)
{
    return h->external[level < (uint32_t)h->externals ? level : (uint32_t)h->externals - 1];
}

/* HASHRRehash: the child index in a pointer frame of a given level. */
static uint32_t jr_rehash(const struct hashed_file *h, uint64_t hash, uint32_t level)
{
    uint32_t mask = 0xf0cc55aau, turn = level & 31;
    if (turn) mask = mask << turn | mask >> (32 - turn);
    return (uint32_t)((mask ^ hash) & 0x7fffffff) % jr_external(h, level);
}

/* HASHRHashUINT: the hash for even levels and the one for odd levels. */
static void jr_hashes(const struct hashed_file *h, const unsigned char *key, size_t length,
                      uint64_t hashes[2])
{
    hashes[0] = hashed_hash(key, length, h->hash_method);
    hashes[1] = h->revision > 1 ? hashed_hash(key, length, 6) : hashes[0];
}

/* HASHRAllocateOVF: frames from the free list, or new ones at the end. The
   list is locked at its two header fields, and the end of the file at the
   field at 0x10. */
static void jr_allocate(struct hashed_file *h, size_t count, uint64_t *frames)
{
    jr_lock(h, JR_FREE_HEAD, F_WRLCK);
    jr_lock(h, JR_FREE_COUNT, F_WRLCK);
    uint64_t head = hashed_get64(h, JR_FREE_HEAD), start = head;
    unsigned char word[4];
    hashed_get(h, JR_FREE_COUNT, word, 4);
    uint32_t available = get32(word);
    for (size_t i = 0; i < count; ++i) {
        frames[i] = 0;
        if (h->error) continue;
        if (head) {
            unsigned char frame[JR_FRAME_HEADER];
            hashed_get(h, head, frame, sizeof frame);
            if (head % h->frame_size || get16(frame) != JR_FREE) {
                if (!h->error) h->error = HASHED_CORRUPT;
                continue;
            }
            frames[i] = head;
            head = get64(frame + 0x10);
            --available;
        } else {
            jr_lock(h, 0x10, F_WRLCK);
            uint64_t end = hashed_size(h);
            unsigned char *zeros = hashed_memory(h->frame_size);
            hashed_put(h, end, zeros, h->frame_size);
            free(zeros);
            frames[i] = end;
            hashed_put64(h, JR_END_OF_FILE, end + h->frame_size);
            available = 0;
            jr_unlock(h, 0x10);
        }
    }
    if (start) {
        put32(word, available);
        hashed_put(h, JR_FREE_COUNT, word, 4);
        hashed_put64(h, JR_FREE_HEAD, head);
    }
    jr_unlock(h, JR_FREE_COUNT);
    jr_unlock(h, JR_FREE_HEAD);
}

/* HASHRReleaseOVF: free a frame. For the first frame of a body chain, free
   the chain. */
static void jr_release(struct hashed_file *h, uint64_t at)
{
    jr_lock(h, JR_FREE_HEAD, F_WRLCK);
    jr_lock(h, JR_FREE_COUNT, F_WRLCK);
    uint64_t head = hashed_get64(h, JR_FREE_HEAD);
    unsigned char word[4];
    hashed_get(h, JR_FREE_COUNT, word, 4);
    uint32_t available = get32(word);
    while (at && !h->error) {
        if (at % h->frame_size || at <= 0xfff || !jr_read_work(h, at)) {
            if (!h->error) h->error = HASHED_CORRUPT;
            break;
        }
        uint32_t kind = get16(h->work);
        uint64_t after = get64(h->work + 0x10);
        memset(h->work, 0, h->frame_size);
        put16(h->work, JR_FREE);
        put64(h->work + 0x10, head);
        jr_write_work(h, at);
        if (kind != JR_DATA && kind != JR_POINTERS && kind != JR_BODY) {
            h->error = HASHED_CORRUPT;
            break;
        }
        head = at;
        ++available;
        at = kind == JR_BODY ? after : 0;
    }
    put32(word, available);
    hashed_put(h, JR_FREE_COUNT, word, 4);
    hashed_put64(h, JR_FREE_HEAD, head);
    jr_unlock(h, JR_FREE_COUNT);
    jr_unlock(h, JR_FREE_HEAD);
}

/* HASHRFindRecord: the group of a key, locked. */
static void jr_find_group(struct hashed_file *h, const char *key, size_t key_length, int type,
                          struct jr_group *group)
{
    uint64_t hashes[2], pointer, parent;
    jr_hashes(h, (const unsigned char *)key, key_length, hashes);
    memset(group, 0, sizeof *group);
    uint32_t base = 0, path = 0, width = 1, level = 0, index;
    for (;;) {
        int last = (int)level >= h->internals - 1;
        index = (uint32_t)(hashes[level & 1] % h->internal[level]);
        path = path * h->internal[level] + index;
        parent = JR_TABLE + 8 * (uint64_t)(base + path);
        pointer = hashed_get64(h, parent);
        if (!pointer || pointer > 0xfff) {
            if (last && pointer) break;
            /* The slot can have changed before its lock was given. */
            jr_lock(h, parent, type);
            group->held = parent;
            pointer = hashed_get64(h, parent);
            if (!pointer || (pointer > 0xfff && !last)) break;
            jr_unlock(h, parent);
            group->held = 0;
            if (pointer > 0xfff) break;
        }
        if (last) {
            h->error = HASHED_CORRUPT; /* an internal reference where a frame was expected */
            return;
        }
        width *= h->internal[level];
        base += width;
        ++level;
    }
    if ((int)level >= h->internals - 1) level = 0;
    while (pointer && !h->error) {
        jr_lock(h, pointer, F_WRLCK);
        group->latch = pointer;
        if (!jr_read_work(h, pointer)) return;
        uint32_t kind = get16(h->work);
        if ((kind != JR_DATA && kind != JR_POINTERS) || get64(h->work + 8) != parent
            || get16(h->work + 4) != index || get16(h->work + 6) != level) {
            h->error = HASHED_CORRUPT;
            return;
        }
        if (kind == JR_DATA) {
            size_t used = get16(h->work + 2), payload = h->frame_size - JR_FRAME_HEADER;
            hashed_add(&group->data, h->work + JR_FRAME_HEADER, used < payload ? used : payload);
            if (group->held) jr_unlock(h, pointer);
            else group->held = pointer;
            group->latch = 0;
            break;
        }
        if (group->held) jr_unlock(h, group->held);
        group->held = 0;
        index = jr_rehash(h, hashes[level & 1], level);
        if (JR_FRAME_HEADER + 8 * (size_t)index + 8 > h->frame_size) {
            h->error = HASHED_CORRUPT;
            return;
        }
        parent = pointer + JR_FRAME_HEADER + 8 * (uint64_t)index;
        uint64_t child = get64(h->work + JR_FRAME_HEADER + 8 * (size_t)index);
        ++level;
        if (child) {
            jr_lock(h, parent, type);
            jr_unlock(h, pointer);
            group->held = parent;
        } else {
            group->held = pointer;
        }
        group->latch = 0;
        pointer = child;
    }
    if (h->error) return;
    group->parent = parent;
    group->frame = pointer;
    group->index = index;
    group->level = level;
}

/* HASHRReadLinkChain: a record body out of its group. */
static void jr_read_body(struct hashed_file *h, uint64_t pointer, size_t length,
                         struct hashed_bytes *body)
{
    uint64_t previous = 0;
    uint32_t index = 0;
    size_t start = body->length;
    while (pointer && body->length - start < length) {
        if (!jr_read_work(h, pointer)) return;
        if (get16(h->work) != JR_BODY || get64(h->work + 8) != previous
            || get16(h->work + 6) != (index & 0xffff)) {
            h->error = HASHED_CORRUPT;
            return;
        }
        hashed_add(body, h->work + JR_FRAME_HEADER, h->frame_size - JR_FRAME_HEADER);
        previous = pointer;
        pointer = get64(h->work + 0x10);
        ++index;
    }
    if (body->length - start < length) h->error = HASHED_CORRUPT;
    else body->length = start + length;
}

static uint64_t jr_write_body(struct hashed_file *h, const char *body, size_t length)
{
    size_t payload = h->frame_size - JR_FRAME_HEADER;
    size_t count = length / payload + (length % payload != 0);
    if (!count) return 0;
    uint64_t *frames = hashed_memory(count * sizeof *frames);
    jr_allocate(h, count, frames);
    for (size_t index = 0; index < count && !h->error; ++index) {
        size_t start = index * payload;
        size_t chunk = length - start < payload ? length - start : payload;
        put16(h->work, JR_BODY);
        put16(h->work + 4, (uint32_t)(count - 1 - index));
        put16(h->work + 6, (uint32_t)index);
        put64(h->work + 8, index ? frames[index - 1] : 0);
        put64(h->work + 0x10, index + 1 < count ? frames[index + 1] : 0);
        memcpy(h->work + JR_FRAME_HEADER, body + start, chunk);
        jr_write_work(h, frames[index]);
    }
    uint64_t first = frames[0];
    free(frames);
    return first;
}

/* JediReadRecordHASHR. */
static int jr_read(struct hashed_file *h, const char *key, size_t key_length,
                   struct hashed_bytes *body)
{
    struct jr_group group;
    struct hashed_record r;
    jr_find_group(h, key, key_length, F_RDLCK, &group);
    int found = hashed_find(h, &group.data, key, key_length, &r);
    if (found && !r.outside)
        hashed_add(body, hashed_key(h, &group.data, &r) + key_length + 1, r.length);
    else if (found) jr_read_body(h, r.pointer, r.length, body);
    jr_unlock_group(h, &group);
    free(group.data.data);
    return found;
}

/* The header slot where the children of an internal slot start, or 0. */
static uint32_t jr_child_table(const struct hashed_file *h, uint64_t slot)
{
    const uint32_t *mods = h->internal;
    if (h->internals == 1) return 0;
    if (slot < mods[0]) return mods[1] * (uint32_t)slot + mods[0];
    uint32_t end = (mods[1] + 1) * mods[0];
    if (slot < end && h->internals == 3) return end + mods[2] * ((uint32_t)slot - mods[0]);
    return 0;
}

static void jr_frame(struct hashed_file *h, uint32_t kind, uint32_t used,
                     const struct jr_group *group, const unsigned char *payload, size_t size)
{
    size_t room = h->frame_size - JR_FRAME_HEADER;
    memset(h->work, 0, h->frame_size);
    put16(h->work, kind);
    put16(h->work + 2, used);
    put16(h->work + 4, group->index);
    put16(h->work + 6, group->level);
    put64(h->work + 8, group->parent);
    if (size) memcpy(h->work + JR_FRAME_HEADER, payload, size < room ? size : room);
    jr_write_work(h, group->frame);
}

/* HASHRWriteGrp. A group that outgrew its frame is split: its records are
   dealt out to children by the next level's hash, into the child slots of
   its table slot when it has them, and otherwise under its own frame,
   which becomes a pointer frame. */
static void jr_write_group(struct hashed_file *h, struct jr_group *group, int top, int depth)
{
    struct hashed_bytes *data = &group->data;
    size_t payload = h->frame_size - JR_FRAME_HEADER;
    if ((data->length && data->length < JR_RECORD_HEADER) || depth > JR_DEPTH) {
        if (!h->error) h->error = HASHED_CORRUPT;
        return;
    }
    uint64_t original = group->frame, table = 0;
    if (!group->frame) jr_allocate(h, 1, &group->frame);
    if (h->error) return;
    if (data->length <= payload) {
        jr_frame(h, JR_DATA, (uint32_t)data->length, group, data->data, data->length);
    } else {
        uint32_t level = group->level;
        if (group->parent <= 0xfff) {
            uint32_t child = jr_child_table(h, (group->parent - JR_TABLE) / 8);
            if (child) {
                table = JR_TABLE + 8 * (uint64_t)child;
                ++level;
            }
        }
        uint32_t modulo = table ? h->internal[level] : jr_external(h, level);
        uint32_t parity = level & 1;
        if (group->parent <= 0xfff && (int)level >= h->internals - 1) level = 0;
        struct hashed_bytes *parts = hashed_memory(modulo * sizeof *parts);
        struct hashed_record r;
        size_t at = 0;
        while (hashed_next(h, data, &at, &r)) {
            uint64_t hashes[2];
            jr_hashes(h, hashed_key(h, data, &r), r.key_length, hashes);
            uint32_t index = table ? (uint32_t)(hashes[parity] % modulo)
                                   : jr_rehash(h, hashes[parity], level);
            hashed_add(&parts[index], data->data + r.at, r.size);
        }
        if (!table) ++level;
        unsigned char *pointers = hashed_memory(8 * (size_t)modulo);
        uint32_t used = 0;
        for (uint32_t index = 0; index < modulo && !h->error; ++index) {
            if (!parts[index].length) continue;
            ++used;
            struct jr_group child = {0};
            child.parent = (table ? table : group->frame + JR_FRAME_HEADER) + 8 * (uint64_t)index;
            child.index = index;
            child.level = level;
            child.data = parts[index];
            jr_write_group(h, &child, 0, depth + 1);
            put64(pointers + 8 * (size_t)index, child.frame);
        }
        if (table) {
            jr_lock(h, table, F_WRLCK);
            hashed_put(h, table, pointers, 8 * (size_t)modulo);
            jr_unlock(h, table);
            group->frame = table;
        } else {
            jr_frame(h, JR_POINTERS, used, group, pointers, 8 * (size_t)modulo);
        }
        for (uint32_t index = 0; index < modulo; ++index) free(parts[index].data);
        free(parts);
        free(pointers);
    }
    if (!top || group->frame == original || h->error) return;
    if (group->parent <= 0xfff) {
        hashed_put64(h, group->parent, group->frame);
        if (table) jr_release(h, original);
    } else {
        uint64_t base = group->parent & ~(uint64_t)0xfff;
        if (!jr_read_work(h, base)) return;
        put16(h->work + 2, get16(h->work + 2) + 1);
        put64(h->work + (size_t)(group->parent - base), group->frame);
        jr_write_work(h, base);
    }
}

/* JediWriteRecordHASHR. A rewritten record moves to the end of its group. */
static void jr_write(struct hashed_file *h, const char *key, size_t key_length, const char *body,
                     size_t length)
{
    if (key_length > 0xffff || length > UINT32_MAX) {
        h->error = 32768;
        return;
    }
    uint64_t pointer = 0, old = 0;
    if (length >= h->secondary) pointer = jr_write_body(h, body, length);
    struct jr_group group;
    struct hashed_record r;
    jr_find_group(h, key, key_length, F_WRLCK, &group);
    if (hashed_find(h, &group.data, key, key_length, &r)) {
        old = r.pointer;
        hashed_splice(&group.data, r.at, r.at + r.size, NULL, 0);
    }
    if (!h->error) {
        unsigned char head[JR_RECORD_HEADER], offset[8];
        put32(head, (uint32_t)key_length | (pointer ? JR_OUTSIDE : 0));
        put32(head + 4, (uint32_t)length);
        put32(head + 8, (uint32_t)hashed_time());
        hashed_add(&group.data, head, sizeof head);
        hashed_add(&group.data, key, key_length);
        hashed_add(&group.data, "\377", 1);
        if (pointer) {
            put64(offset, pointer);
            hashed_add(&group.data, offset, 8);
        } else {
            hashed_add(&group.data, body, length);
            hashed_add(&group.data, "\377", 1);
        }
        jr_write_group(h, &group, 1, 0);
        jr_unlock_group(h, &group);
        if (old) jr_release(h, old);
    }
    jr_unlock_group(h, &group);
    free(group.data.data);
}

/* HASHRDeallocateFrame, for the frame that is in the frame buffer. Returns
   the number of frames given to the free list. A file made without
   DEALLOCATE keeps the frame: it becomes an empty data frame, and the bytes
   after its header stay as they were. */
static int jr_deallocate(struct hashed_file *h, uint64_t at, int depth)
{
    uint32_t kind = get16(h->work), index = get16(h->work + 4), level = get16(h->work + 6);
    uint64_t parent = get64(h->work + 8);
    uint32_t lowest = h->min_split ? h->min_split - 1 : 0;
    if (lowest > level || (kind != JR_DATA && kind != JR_POINTERS && kind != JR_BODY)
        || depth > JR_DEPTH) {
        if (!h->error) h->error = HASHED_CORRUPT;
        return 0;
    }
    int wanted = kind == JR_DATA ? h->deallocate & 1 : kind == JR_POINTERS ? h->deallocate & 2 : 1;
    uint64_t base = parent & ~(uint64_t)0xfff;
    if (!wanted || lowest == level || !base) {
        put16(h->work, JR_DATA);
        put16(h->work + 2, 0);
        jr_write_work(h, at);
        return 0;
    }
    /* The parent frame is locked while its pointer goes. */
    jr_lock(h, base, F_WRLCK);
    if (!jr_read_work(h, base)) {
        jr_unlock(h, base);
        return 0;
    }
    size_t where = JR_FRAME_HEADER + 8 * (size_t)index;
    if (where != parent - base || where + 8 > h->frame_size || get64(h->work + where) != at
        || get16(h->work + 6) + 1 != level) {
        h->error = HASHED_CORRUPT;
        jr_unlock(h, base);
        return 0;
    }
    uint32_t left = (get16(h->work + 2) - 1) & 0xffff;
    int freed = 1;
    if (!left && h->deallocate & 2) {
        freed += jr_deallocate(h, base, depth + 1);
    } else {
        put16(h->work + 2, left);
        put64(h->work + where, 0);
        jr_write_work(h, base);
    }
    jr_unlock(h, base);
    jr_release(h, at);
    return freed;
}

/* JediDeleteRecordHASHR. Deleting a key that is not there writes nothing. */
static void jr_delete(struct hashed_file *h, const char *key, size_t key_length)
{
    struct jr_group group;
    struct hashed_record r;
    jr_find_group(h, key, key_length, F_WRLCK, &group);
    if (hashed_find(h, &group.data, key, key_length, &r) && !h->error) {
        hashed_splice(&group.data, r.at, r.at + r.size, NULL, 0);
        if (group.parent > 0xfff && !group.data.length && group.level >= h->min_split)
            jr_deallocate(h, group.frame, 0);
        else jr_write_group(h, &group, 0, 0);
        jr_unlock_group(h, &group);
        if (r.pointer) jr_release(h, r.pointer);
    }
    jr_unlock_group(h, &group);
    free(group.data.data);
}

/* HASHRScanfileRead: groups in table order, depth first. The children of a
   split slot come in place of the slot, and the children of a pointer
   frame in index order. visit gets each data frame. */
typedef void jr_visit(struct hashed_file *h, uint64_t frame, uint64_t parent,
                      const struct hashed_bytes *data, void *context);

static void jr_scan_frames(struct hashed_file *h, uint64_t pointer, uint32_t level, int depth,
                           jr_visit *visit, void *context)
{
    if (!pointer || h->error) return;
    if (depth > JR_DEPTH) {
        h->error = HASHED_CORRUPT;
        return;
    }
    /* A scan locks each slot and each frame for reading, alone, while it
       reads it. */
    jr_lock(h, pointer, F_RDLCK);
    int read = jr_read_work(h, pointer);
    jr_unlock(h, pointer);
    if (!read) return;
    uint32_t kind = get16(h->work);
    size_t payload = h->frame_size - JR_FRAME_HEADER;
    if (kind == JR_DATA) {
        size_t used = get16(h->work + 2);
        struct hashed_bytes data = {0};
        hashed_add(&data, h->work + JR_FRAME_HEADER, used < payload ? used : payload);
        visit(h, pointer, get64(h->work + 8), &data, context);
        free(data.data);
    } else if (kind == JR_POINTERS) {
        size_t modulo = jr_external(h, level);
        if (modulo > payload / 8) modulo = payload / 8;
        unsigned char *children = hashed_memory(8 * modulo);
        memcpy(children, h->work + JR_FRAME_HEADER, 8 * modulo);
        for (size_t n = 0; n < modulo; ++n)
            jr_scan_frames(h, get64(children + 8 * n), level + 1, depth + 1, visit, context);
        free(children);
    } else {
        h->error = HASHED_CORRUPT;
    }
}

static void jr_scan_slots(struct hashed_file *h, uint32_t start, int level, jr_visit *visit,
                          void *context)
{
    for (uint32_t index = 0; index < h->internal[level] && !h->error; ++index) {
        uint64_t slot = JR_TABLE + 8 * (uint64_t)(start + index);
        jr_lock(h, slot, F_RDLCK);
        uint64_t pointer = hashed_get64(h, slot);
        jr_unlock(h, slot);
        if (pointer && pointer <= 0xfff) {
            if (level + 1 >= h->internals || pointer < JR_TABLE) h->error = HASHED_CORRUPT;
            else jr_scan_slots(h, (uint32_t)((pointer - JR_TABLE) / 8), level + 1, visit, context);
        } else {
            jr_scan_frames(h, pointer, level >= h->internals - 1 ? 0 : (uint32_t)level, 0, visit,
                           context);
        }
    }
}

struct jr_key_scan {
    struct hashed_bytes *keys;
    size_t *count;
};

static void jr_visit_keys(struct hashed_file *h, uint64_t frame, uint64_t parent,
                          const struct hashed_bytes *data, void *context)
{
    struct jr_key_scan *scan = context;
    (void)frame, (void)parent;
    hashed_add_keys(h, data, scan->keys, scan->count);
}

/* The data frames that hold records, each with the offset of its pointer.
   Every record is checked. */
static void jr_visit_clear(struct hashed_file *h, uint64_t frame, uint64_t parent,
                           const struct hashed_bytes *data, void *context)
{
    struct hashed_bytes *list = context;
    struct hashed_record r;
    unsigned char offsets[16];
    size_t at = 0, records = 0;
    while (hashed_next(h, data, &at, &r)) ++records;
    if (!records) return;
    put64(offsets, frame);
    put64(offsets + 8, parent);
    hashed_add(list, offsets, sizeof offsets);
}

/* JediClearFileHASHR: every data frame that holds records is deallocated,
   and the bodies out of the group of its records are released. Each frame
   is cleared under the lock of its group, if it still is the group it was
   when the scan saw it. (TAFC locks the frames from the table down as it
   goes, and leaves some of them locked; that is not followed.) */
static void jr_clear(struct hashed_file *h)
{
    struct hashed_bytes list = {0};
    jr_scan_slots(h, 0, 0, jr_visit_clear, &list);
    for (size_t at = 0; at < list.length && !h->error; at += 16) {
        uint64_t frame = get64(list.data + at), parent = get64(list.data + at + 8);
        uint64_t lock = parent > 0xfff || jr_child_table(h, (parent - JR_TABLE) / 8) ? parent : frame;
        struct hashed_bytes data = {0}, bodies = {0};
        struct hashed_record r;
        jr_lock(h, lock, F_WRLCK);
        if (jr_read_work(h, frame) && get16(h->work) == JR_DATA && get64(h->work + 8) == parent
            && get16(h->work + 2)) {
            size_t used = get16(h->work + 2), payload = h->frame_size - JR_FRAME_HEADER;
            hashed_add(&data, h->work + JR_FRAME_HEADER, used < payload ? used : payload);
            for (size_t next = 0; hashed_next(h, &data, &next, &r);)
                if (r.pointer) hashed_add(&bodies, &r.pointer, sizeof r.pointer);
            if (!h->error) jr_deallocate(h, frame, 0);
        }
        jr_unlock(h, lock);
        for (size_t next = 0; next < bodies.length && !h->error; next += sizeof r.pointer) {
            memcpy(&r.pointer, bodies.data + next, sizeof r.pointer);
            jr_release(h, r.pointer);
        }
        free(data.data);
        free(bodies.data);
    }
    free(list.data);
}

/* J3 (HASH3) and JP (HASHP). The two have one structure: a group is a base
   frame at a fixed place and a chain of overflow frames, and a record body
   of the secondary size or more is a chain of body frames. JP holds file
   offsets in 8 bytes where J3 has 4. */

struct j3_group {
    uint64_t base, *frames; /* the overflow frames */
    size_t count;
    uint32_t seq, outside;
    int locked;
    struct hashed_bytes data;
};

static void j3_unlock_group(struct hashed_file *h, struct j3_group *g)
{
    if (g->locked) hashed_unlock(h, g->base);
    g->locked = 0;
}

static void j3_free_group(struct hashed_file *h, struct j3_group *g)
{
    j3_unlock_group(h, g);
    free(g->frames);
    free(g->data.data);
}

static size_t j3_at(const struct hashed_file *h, size_t field)
{
    return 2 * h->pointer + field;
}

static uint64_t j3_offset(const struct hashed_file *h, const unsigned char *p)
{
    return h->pointer == 8 ? get64(p) : get32(p);
}

static void j3_set_offset(const struct hashed_file *h, unsigned char *p, uint64_t n)
{
    if (h->pointer == 8) put64(p, n);
    else put32(p, (uint32_t)n);
}

/* The header's free list: its first frame, the count, and the end of file. */
static uint64_t j3_free_head(const struct hashed_file *h)
{
    return 0x24 + h->pointer;
}

static uint64_t j3_free_count(const struct hashed_file *h)
{
    return 0x24 + 2 * h->pointer;
}

static uint64_t j3_get(struct hashed_file *h, uint64_t at)
{
    unsigned char bytes[8];
    hashed_get(h, at, bytes, h->pointer);
    return j3_offset(h, bytes);
}

static void j3_put(struct hashed_file *h, uint64_t at, uint64_t n)
{
    unsigned char bytes[8];
    j3_set_offset(h, bytes, n);
    hashed_put(h, at, bytes, h->pointer);
}

static void j3_reserve_frames(struct j3_group *g, size_t count)
{
    if (count > SIZE_MAX / sizeof *g->frames) fail("record group is too large");
    uint64_t *frames = realloc(g->frames, (count ? count : 1) * sizeof *frames);
    if (!frames) fail("out of memory");
    g->frames = frames;
}

/* JediHASH3ReadGroup. Every frame goes through the frame buffer. The group
   is locked at its base frame, for reading or for writing, until
   j3_free_group. */
static void j3_read_group(struct hashed_file *h, uint32_t number, int type, struct j3_group *g)
{
    memset(g, 0, sizeof *g);
    g->base = h->group_offset + (uint64_t)number * h->frame_size;
    hashed_lock(h, g->base, type);
    g->locked = 1;
    if (!jr_read_work(h, g->base)) return;
    const unsigned char *w = h->work;
    size_t base_header = j3_at(h, J3_BASE_HEADER), overflow_header = j3_at(h, J3_STAMP);
    uint64_t next = j3_offset(h, w);
    uint32_t used = get32(w + j3_at(h, J3_USED));
    /* JP keeps a second number in the high half of this field. */
    if (h->pointer == 8) used &= 0xffff;
    if (j3_offset(h, w + h->pointer) || get32(w + j3_at(h, J3_KIND)) != J3_BASE
        || (next && used != h->frame_size) || used < base_header || used > h->frame_size) {
        h->error = HASHED_CORRUPT;
        return;
    }
    g->seq = get32(w + j3_at(h, J3_SEQ));
    g->outside = get32(w + j3_at(h, J3_OUTSIDE));
    hashed_add(&g->data, w + base_header, used - base_header);
    uint64_t previous = g->base, limit = hashed_size(h) / h->frame_size;
    size_t room = 0;
    while (next && !h->error) {
        if (g->count > limit || !jr_read_work(h, next)) {
            if (!h->error) h->error = HASHED_CORRUPT;
            break;
        }
        used = get32(w + j3_at(h, J3_USED));
        if (j3_offset(h, w + h->pointer) != previous || get32(w + j3_at(h, J3_KIND)) != J3_OVERFLOW
            || get32(w + j3_at(h, J3_SEQ)) != g->seq || used < overflow_header
            || used > h->frame_size) {
            h->error = HASHED_CORRUPT;
            break;
        }
        if (g->count == room) j3_reserve_frames(g, room = room ? room * 2 : 8);
        g->frames[g->count++] = next;
        hashed_add(&g->data, w + overflow_header, used - overflow_header);
        previous = next;
        next = j3_offset(h, w);
    }
}

static void j3_find_group(struct hashed_file *h, const char *key, size_t key_length, int type,
                          struct j3_group *g)
{
    uint64_t hash = hashed_hash((const unsigned char *)key, key_length, h->hash_method);
    j3_read_group(h, (uint32_t)(hash % h->groups), type, g);
}

/* A record body out of its group: a chain of body frames. */
static void j3_read_body(struct hashed_file *h, uint64_t pointer, size_t length,
                         struct hashed_bytes *out)
{
    size_t header = j3_at(h, J3_USED);
    uint64_t previous = 0;
    while (pointer && out->length < length && !h->error) {
        if (!jr_read_work(h, pointer)) break;
        if (get32(h->work + j3_at(h, J3_KIND)) != J3_BODY
            || j3_offset(h, h->work + h->pointer) != previous) {
            h->error = HASHED_CORRUPT;
            break;
        }
        size_t take = h->frame_size - header;
        if (take > length - out->length) take = length - out->length;
        hashed_add(out, h->work + header, take);
        previous = pointer;
        pointer = j3_offset(h, h->work);
    }
    if (out->length < length && !h->error) h->error = HASHED_CORRUPT;
}

static int j3_read(struct hashed_file *h, const char *key, size_t key_length,
                   struct hashed_bytes *body)
{
    struct j3_group g;
    struct hashed_record r;
    j3_find_group(h, key, key_length, F_RDLCK, &g);
    int found = hashed_find(h, &g.data, key, key_length, &r);
    if (found && r.outside) j3_read_body(h, r.pointer, r.length, body);
    else if (found) hashed_add(body, hashed_key(h, &g.data, &r) + key_length + 1, r.length);
    j3_free_group(h, &g);
    return found;
}

/* A frame that can be free or hold a body: one after the groups. */
static int j3_valid(const struct hashed_file *h, uint64_t at)
{
    return at && at % h->frame_size == 0
           && at >= h->group_offset + (uint64_t)h->groups * h->frame_size;
}

/* HASH3AllocateOVF: frames from the free list, or new ones at the end of
   the file. A frame taken from the list is not written. The list is
   locked at its two header fields, and the end of the file at byte 2. */
static void j3_allocate(struct hashed_file *h, size_t count, uint64_t *frames)
{
    hashed_lock(h, j3_free_head(h), F_WRLCK);
    hashed_lock(h, j3_free_count(h), F_WRLCK);
    uint64_t head = j3_get(h, j3_free_head(h));
    uint32_t available = hashed_get32(h, j3_free_count(h));
    for (size_t i = 0; i < count; ++i) {
        frames[i] = 0;
        if (h->error) continue;
        if (head) {
            unsigned char frame[20];
            if (j3_valid(h, head)) hashed_get(h, head, frame, j3_at(h, J3_USED));
            if (!j3_valid(h, head) || get32(frame + j3_at(h, J3_KIND)) != J3_FREE) {
                if (!h->error) h->error = HASHED_CORRUPT;
                continue;
            }
            frames[i] = head;
            head = j3_offset(h, frame);
            --available;
        } else {
            hashed_lock(h, 2, F_WRLCK);
            uint64_t end = hashed_size(h);
            unsigned char *zeros = hashed_memory(h->frame_size);
            hashed_put(h, end, zeros, h->frame_size);
            free(zeros);
            frames[i] = end;
            j3_put(h, 0x28 + 2 * h->pointer, end + h->frame_size);
            available = 0;
            hashed_unlock(h, 2);
        }
    }
    hashed_put32(h, j3_free_count(h), available);
    j3_put(h, j3_free_head(h), head);
    hashed_unlock(h, j3_free_count(h));
    hashed_unlock(h, j3_free_head(h));
}

/* HASH3ReleaseOVF: free a frame and the frames linked after it. Only the
   frame headers are rewritten, and the last frame of the chain becomes the
   head of the list. */
static void j3_release(struct hashed_file *h, uint64_t at)
{
    hashed_lock(h, j3_free_head(h), F_WRLCK);
    hashed_lock(h, j3_free_count(h), F_WRLCK);
    uint64_t head = j3_get(h, j3_free_head(h));
    uint32_t available = hashed_get32(h, j3_free_count(h));
    while (at && !h->error) {
        if (!j3_valid(h, at)) {
            h->error = HASHED_CORRUPT;
            break;
        }
        unsigned char frame[20] = {0};
        uint64_t after = j3_get(h, at);
        j3_set_offset(h, frame, head);
        put32(frame + j3_at(h, J3_KIND), J3_FREE);
        hashed_put(h, at, frame, j3_at(h, J3_USED));
        ++available;
        head = at;
        at = after;
    }
    hashed_put32(h, j3_free_count(h), available);
    j3_put(h, j3_free_head(h), head);
    hashed_unlock(h, j3_free_count(h));
    hashed_unlock(h, j3_free_head(h));
}

/* HASH3WriteGroup. The overflow frames are written whole from the frame
   buffer, and the base frame as far as it is used. */
static void j3_write_group(struct hashed_file *h, struct j3_group *g)
{
    size_t base_header = j3_at(h, J3_BASE_HEADER), overflow_header = j3_at(h, J3_STAMP);
    size_t payload = h->frame_size - base_header, rest = h->frame_size - overflow_header;
    size_t length = g->data.length;
    size_t needed = length <= payload ? 1 : 1 + (length - payload + rest - 1) / rest;
    size_t have = 1 + g->count;
    unsigned char *w = h->work;
    uint64_t first = 0;
    ++g->seq;
    if (needed == 1) {
        if (have > 1) j3_release(h, g->frames[0]);
    } else {
        if (needed < have) {
            j3_release(h, g->frames[needed - 1]);
        } else if (needed > have) {
            j3_reserve_frames(g, needed - 1);
            j3_allocate(h, needed - have, g->frames + g->count);
        }
        g->count = needed - 1;
        for (size_t i = 0; i < g->count && !h->error; ++i) {
            size_t start = payload + i * rest, chunk = length - start < rest ? length - start : rest;
            j3_set_offset(h, w, i + 1 < g->count ? g->frames[i + 1] : 0);
            j3_set_offset(h, w + h->pointer, i ? g->frames[i - 1] : g->base);
            put32(w + j3_at(h, J3_KIND), J3_OVERFLOW);
            put32(w + j3_at(h, J3_USED), (uint32_t)(chunk + overflow_header));
            put32(w + j3_at(h, J3_SEQ), g->seq);
            memcpy(w + overflow_header, g->data.data + start, chunk);
            hashed_put(h, g->frames[i], w, h->frame_size);
        }
        first = g->frames[0];
    }
    size_t used = length < payload ? length + base_header : h->frame_size;
    /* JP: the high half tells a reader how many frames of memory the group
       needs. It is 0 for a group shorter than a frame. */
    size_t hint = h->pointer == 8 ? length / h->frame_size : 0;
    j3_set_offset(h, w, first);
    j3_set_offset(h, w + h->pointer, 0);
    put32(w + j3_at(h, J3_KIND), J3_BASE);
    put32(w + j3_at(h, J3_USED), (uint32_t)(used | (hint ? (hint + 1) << 16 : 0)));
    put32(w + j3_at(h, J3_SEQ), g->seq);
    put32(w + j3_at(h, J3_STAMP), (uint32_t)hashed_time());
    put32(w + j3_at(h, J3_OUTSIDE), g->outside);
    if (used > base_header) memcpy(w + base_header, g->data.data, used - base_header);
    hashed_put(h, g->base, w, used);
}

/* JediWriteRecordHASH3. The body frames are written before the group is
   read and locked, and the old body is released after the group's lock.
   A rewritten record moves to the end of its group. */
static void j3_write(struct hashed_file *h, const char *key, size_t key_length, const char *body,
                     size_t length)
{
    if (key_length > 0xffff || length > UINT32_MAX) {
        h->error = 22;
        return;
    }
    uint64_t pointer = 0, old = 0;
    if (length && length >= h->secondary) {
        size_t header = j3_at(h, J3_USED), payload = h->frame_size - header;
        size_t count = (length + payload - 1) / payload;
        uint64_t *frames = hashed_memory(count * sizeof *frames);
        j3_allocate(h, count, frames);
        for (size_t i = 0; i < count && !h->error; ++i) {
            size_t start = i * payload, chunk = length - start < payload ? length - start : payload;
            j3_set_offset(h, h->work, i + 1 < count ? frames[i + 1] : 0);
            j3_set_offset(h, h->work + h->pointer, i ? frames[i - 1] : 0);
            put32(h->work + j3_at(h, J3_KIND), J3_BODY);
            memcpy(h->work + header, body + start, chunk);
            hashed_put(h, frames[i], h->work, h->frame_size);
        }
        pointer = frames[0];
        free(frames);
    }
    struct j3_group g;
    struct hashed_record r;
    j3_find_group(h, key, key_length, F_WRLCK, &g);
    if (hashed_find(h, &g.data, key, key_length, &r)) {
        old = r.pointer;
        hashed_splice(&g.data, r.at, r.at + r.size, NULL, 0);
    }
    if (!h->error) {
        unsigned char head[JR_RECORD_HEADER], offset[8];
        put32(head, (uint32_t)key_length | (pointer ? JR_OUTSIDE : 0));
        put32(head + 4, (uint32_t)length);
        put32(head + 8, (uint32_t)hashed_time());
        hashed_add(&g.data, head, sizeof head);
        hashed_add(&g.data, key, key_length);
        hashed_add(&g.data, "\377", 1);
        if (pointer) {
            j3_set_offset(h, offset, pointer);
            hashed_add(&g.data, offset, h->pointer);
            ++g.outside;
        } else {
            hashed_add(&g.data, body, length);
            hashed_add(&g.data, "\377", 1);
        }
        if (old) --g.outside;
        j3_write_group(h, &g);
        j3_unlock_group(h, &g);
        if (old) j3_release(h, old);
    }
    j3_free_group(h, &g);
}

/* JediDeleteRecordHASH3. Deleting a key that is not there writes nothing. */
static void j3_delete(struct hashed_file *h, const char *key, size_t key_length)
{
    struct j3_group g;
    struct hashed_record r;
    j3_find_group(h, key, key_length, F_WRLCK, &g);
    if (hashed_find(h, &g.data, key, key_length, &r)) {
        hashed_splice(&g.data, r.at, r.at + r.size, NULL, 0);
        if (r.outside) --g.outside;
        j3_write_group(h, &g);
        j3_unlock_group(h, &g);
        if (r.pointer) j3_release(h, r.pointer);
    }
    j3_free_group(h, &g);
}

/* JediClearFileHASH3: every group that holds records is written empty, and
   then the bodies out of the group of its records are released. */
static void j3_clear(struct hashed_file *h)
{
    for (uint32_t number = 0; number < h->groups && !h->error; ++number) {
        struct j3_group g;
        struct hashed_bytes bodies = {0};
        struct hashed_record r;
        j3_read_group(h, number, F_WRLCK, &g);
        if (g.data.length > JR_RECORD_HEADER) {
            for (size_t at = 0; hashed_next(h, &g.data, &at, &r);)
                if (r.pointer) hashed_add(&bodies, &r.pointer, sizeof r.pointer);
            if (!h->error) {
                g.outside = 0;
                g.data.length = 0;
                j3_write_group(h, &g);
                j3_unlock_group(h, &g);
                for (size_t at = 0; at < bodies.length; at += sizeof r.pointer) {
                    memcpy(&r.pointer, bodies.data + at, sizeof r.pointer);
                    j3_release(h, r.pointer);
                }
            }
        }
        free(bodies.data);
        j3_free_group(h, &g);
    }
}

/* By group, then by position in the group. */
static void j3_keys(struct hashed_file *h, struct hashed_bytes *keys, size_t *count)
{
    for (uint32_t number = 0; number < h->groups && !h->error; ++number) {
        struct j3_group g;
        j3_read_group(h, number, F_RDLCK, &g);
        hashed_add_keys(h, &g.data, keys, count);
        j3_free_group(h, &g);
    }
}

/* UD: a directory, with a file for each record (observed in the
   tafc-106034 image on 2026-12-03). The file is named by the key, where a
   slash is written `]2f`. In the file a line feed stands for a field mark,
   and a record that is not empty ends with a line feed. `.jbase_header`,
   which CREATE-FILE puts there, is no record for SELECT and CLEARFILE. A
   directory in it reads as an empty record. */

#define UD_HEADER ".jbase_header"

/* The path of a record's file, to free, or NULL for a key without one. */
static char *ud_path(const struct hashed_file *h, const char *key, size_t key_length)
{
    size_t length = strlen(h->path), slashes = 0;
    key_length = strnlen(key, key_length);
    for (size_t i = 0; i < key_length; ++i) slashes += key[i] == '/';
    if (!key_length) return NULL;
    char *path = hashed_memory(length + key_length + 2 * slashes + 2), *out = path + length;
    memcpy(path, h->path, length);
    *out++ = '/';
    for (size_t i = 0; i < key_length; ++i) {
        if (key[i] == '/') {
            memcpy(out, "]2f", 3);
            out += 3;
        } else *out++ = key[i];
    }
    *out = '\0';
    return path;
}

static int ud_read(struct hashed_file *h, const char *key, size_t key_length,
                   struct hashed_bytes *body)
{
    char *path = ud_path(h, key, key_length);
    int fd = path ? open(path, O_RDONLY | O_CLOEXEC) : -1;
    free(path);
    if (fd < 0) return 0;
    struct stat st;
    if (fstat(fd, &st) == 0 && !S_ISDIR(st.st_mode)) {
        for (;;) {
            hashed_reserve(body, 65536);
            ssize_t n = read(fd, body->data + body->length, 65536);
            if (n < 0 && errno == EINTR) continue;
            if (n < 0) h->error = errno;
            if (n <= 0) break;
            body->length += (size_t)n;
        }
    }
    close(fd);
    if (body->length && body->data[body->length - 1] == '\n') --body->length;
    for (size_t i = 0; i < body->length; ++i)
        if (body->data[i] == '\n') body->data[i] = 254;
    return 1;
}

static void ud_write(struct hashed_file *h, const char *key, size_t key_length, const char *body,
                     size_t length)
{
    char *path = ud_path(h, key, key_length);
    int fd = -1;
    /* A key that names no file: TAFC gives 2 for an empty one. */
    if (!path) h->error = ENOENT;
    else if ((fd = open(path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0666)) < 0)
        h->error = errno ? errno : 32768;
    free(path);
    if (fd < 0) return;
    struct hashed_bytes text = {0};
    hashed_add(&text, body, length);
    for (size_t i = 0; i < length; ++i)
        if (text.data[i] == 254) text.data[i] = '\n';
    if (length && text.data[length - 1] != '\n') hashed_add(&text, "\n", 1);
    for (size_t done = 0; done < text.length;) {
        ssize_t n = write(fd, text.data + done, text.length - done);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) {
            h->error = errno ? errno : 32768;
            break;
        }
        done += (size_t)n;
    }
    free(text.data);
    if (close(fd) && !h->error) h->error = errno;
}

static void ud_delete(struct hashed_file *h, const char *key, size_t key_length)
{
    char *path = ud_path(h, key, key_length);
    struct stat st;
    if (path && lstat(path, &st) == 0) {
        if (S_ISDIR(st.st_mode)) h->error = EISDIR;
        else if (unlink(path) && errno != ENOENT) h->error = errno;
    }
    free(path);
}

/* The names in the directory that are records, each after a field mark. */
static void ud_names(struct hashed_file *h, struct hashed_bytes *names, size_t *count)
{
    DIR *directory = opendir(h->path);
    if (!directory) {
        h->error = errno;
        return;
    }
    for (struct dirent *entry; (entry = readdir(directory)) != NULL;) {
        const char *name = entry->d_name;
        if (!strcmp(name, ".") || !strcmp(name, "..") || !strcmp(name, UD_HEADER)) continue;
        hashed_add(names, "\376", 1);
        hashed_add(names, name, strlen(name));
        ++*count;
    }
    closedir(directory);
}

/* CLEARFILE removes the files and leaves the directories. */
static void ud_clear(struct hashed_file *h)
{
    struct hashed_bytes names = {0};
    size_t count = 0;
    ud_names(h, &names, &count);
    hashed_add(&names, "\376", 1);
    for (size_t at = 1; at < names.length && !h->error;) {
        size_t end = at;
        while (names.data[end] != 254) ++end;
        char *path = hashed_memory(strlen(h->path) + (end - at) + 2);
        sprintf(path, "%s/%.*s", h->path, (int)(end - at), (const char *)names.data + at);
        struct stat st;
        if (lstat(path, &st) == 0 && !S_ISDIR(st.st_mode) && unlink(path) && errno != ENOENT)
            h->error = errno;
        free(path);
        at = end + 1;
    }
    free(names.data);
}

/* The keys in the order the directory gives its names. */
static void ud_keys(struct hashed_file *h, struct hashed_bytes *keys, size_t *count)
{
    ud_names(h, keys, count);
    size_t out = 0;
    for (size_t at = 0; at < keys->length; ++at) {
        if (at + 3 <= keys->length && !memcmp(keys->data + at, "]2f", 3)) {
            keys->data[out++] = '/';
            at += 2;
        } else keys->data[out++] = keys->data[at];
    }
    keys->length = out;
}

/* The driver table: what a file statement does for each type. */

static struct hashed_file *hashed_open(const char *path)
{
    int writable = 1;
    int fd = open(path, O_RDWR | O_CLOEXEC);
    if (fd < 0) {
        writable = 0;
        fd = open(path, O_RDONLY | O_CLOEXEC);
    }
    if (fd < 0) return NULL;
    struct stat st;
    unsigned char head[HASHED_PAGE] = {0};
    struct hashed_file *h = NULL;
    if (fstat(fd, &st) == 0 && S_ISDIR(st.st_mode)) {
        /* Any directory is a UD file. */
        h = hashed_memory(sizeof *h + strlen(path) + 1);
        strcpy(h->path, path);
        h->fd = fd;
        h->type = 'U';
        h->writable = access(path, W_OK) == 0;
        return h;
    }
    if (fstat(fd, &st) == 0 && S_ISREG(st.st_mode) && pread(fd, head, sizeof head, 0) >= J4_HEADER) {
        h = hashed_memory(sizeof *h + strlen(path) + 1);
        strcpy(h->path, path);
        h->fd = fd;
        h->writable = writable;
        h->frame_size = get32(head + 0x08);
        h->secondary = get32(head + 0x0c);
        int usable = 0;
        if (!memcmp(head, "JBC__HS4", 8)) {
            h->type = '4';
            h->groups = get32(head + 0x10);
            h->hash_method = get32(head + 0x20);
            h->group_offset = get64(head + 0x28);
            usable = h->groups && h->frame_size > J4_FRAME_HEADER && h->frame_size <= 1 << 24;
        } else if (!memcmp(head, "JBC__HSR", 8)) {
            h->type = 'R';
            h->revision = get32(head + 0x14);
            h->hash_method = get32(head + 0x1c);
            h->internal[0] = get32(head + 0x10) & 0xffff;
            h->internal[1] = get32(head + 0x40) & 0xffff;
            h->internal[2] = get32(head + 0xc4) & 0xffff;
            h->internals = !h->internal[0] ? 0 : !h->internal[1] ? 1 : !h->internal[2] ? 2 : 3;
            while (h->externals < 32 && get16(head + 0x84 + 2 * h->externals)) {
                h->external[h->externals] = get16(head + 0x84 + 2 * h->externals);
                ++h->externals;
            }
            h->min_split = get32(head + 0xc8) & 0xffff;
            h->deallocate = get32(head + 0xcc);
            /* Several of TAFC's routines take the frame size as 4096. */
            usable = h->internals && h->externals && h->revision <= 2
                     && h->frame_size == HASHED_PAGE && st.st_size >= HASHED_PAGE;
            if (usable) h->work = hashed_memory(h->frame_size);
        } else if (!memcmp(head, "JBC__HS3", 8) || !memcmp(head, "JBC__HSP", 8)) {
            h->type = head[7] == '3' ? '3' : 'P';
            h->pointer = h->type == '3' ? 4 : 8;
            h->groups = get32(head + 0x10);
            h->hash_method = get32(head + 0x1c);
            h->group_offset = j3_offset(h, head + 0x24);
            /* In JP the count of used bytes of a frame has 16 bits. */
            usable = h->groups && h->frame_size > j3_at(h, J3_BASE_HEADER)
                     && h->frame_size <= (h->type == 'P' ? 0x8000 : 1 << 26)
                     && h->group_offset && h->group_offset % h->frame_size == 0;
            if (usable) h->work = hashed_memory(h->frame_size);
        }
        if (!usable) {
            free(h);
            h = NULL;
        }
    }
    if (!h) close(fd);
    return h;
}

static void hashed_close(struct hashed_file *h)
{
    close(h->fd);
    free(h->work);
    free(h->found);
    free(h);
}

static const char *hashed_type(const struct hashed_file *h)
{
    return h->type == '4' ? "J4" : h->type == 'R' ? "JR" : h->type == '3' ? "J3"
           : h->type == 'P' ? "JP" : "UD";
}

static const char *hashed_value(struct hashed_bytes *bytes)
{
    char *out = allocate(bytes->length);
    if (bytes->length) memcpy(out, bytes->data, bytes->length);
    finish_bytes(out, bytes->length);
    free(bytes->data);
    return out;
}

/* The record of a key, or NULL when the file has none or cannot be read:
   h->error then tells which. */
static const char *hashed_read(struct hashed_file *h, const char *key)
{
    struct hashed_bytes body = {0};
    size_t key_length = jbc_size(key);
    h->error = 0;
    int found = h->type == '4' ? j4_read(h, key, key_length, &body)
                : h->type == 'R' ? jr_read(h, key, key_length, &body)
                : h->type == 'U' ? ud_read(h, key, key_length, &body)
                : j3_read(h, key, key_length, &body);
    if (found && !h->error) return hashed_value(&body);
    free(body.data);
    return NULL;
}

static int hashed_write(struct hashed_file *h, const char *key, const char *value)
{
    size_t key_length = jbc_size(key), length = jbc_size(value);
    h->error = h->writable ? 0 : 24576;
    if (key_length > 0x0fffffff || length > UINT32_MAX) h->error = 32768;
    if (h->error) return h->error;
    if (h->type == '4') j4_write(h, key, key_length, value, length);
    else if (h->type == 'R') jr_write(h, key, key_length, value, length);
    else if (h->type == 'U') ud_write(h, key, key_length, value, length);
    else j3_write(h, key, key_length, value, length);
    return h->error;
}

static int hashed_delete(struct hashed_file *h, const char *key)
{
    size_t key_length = jbc_size(key);
    h->error = h->writable ? 0 : 24576;
    if (h->error) return h->error;
    if (h->type == '4') j4_delete(h, key, key_length);
    else if (h->type == 'R') jr_delete(h, key, key_length);
    else if (h->type == 'U') ud_delete(h, key, key_length);
    else j3_delete(h, key, key_length);
    return h->error;
}

/* The name a dictionary's own record has: `name` for the file `name]D`,
   or NULL for a file that is no dictionary. */
static const char *hashed_dictionary_name(const struct hashed_file *h)
{
    const char *base = strrchr(h->path, '/');
    base = base ? base + 1 : h->path;
    size_t length = strlen(base);
    if (length < 3 || strcmp(base + length - 2, "]D")) return NULL;
    char *name = allocate(length - 2);
    memcpy(name, base, length - 2);
    return finish_bytes(name, length - 2);
}

/* A dictionary made without its data section holds the record `name` =
   "Q", which makes the name open the dictionary. Clearing the dictionary
   puts that record back (TAFC PB201214, observed 2026-12-03 for CLEARFILE
   and for CLEAR-FILE: the group is written twice). */
static int hashed_clear(struct hashed_file *h)
{
    h->error = h->writable ? 0 : 24576;
    if (h->error) return h->error;
    const char *name = hashed_dictionary_name(h), *own = name ? hashed_read(h, name) : NULL;
    int pointer = own && !strcmp(own, "Q");
    h->error = 0;
    if (h->type == '4') j4_clear(h);
    else if (h->type == 'R') jr_clear(h);
    else if (h->type == 'U') ud_clear(h);
    else j3_clear(h);
    if (!h->error && pointer) hashed_write(h, name, "Q");
    return h->error;
}

/* The keys in the order of TAFC's SELECT, with a field mark between them;
   NULL when the file cannot be read. */
static const char *hashed_keys(struct hashed_file *h, size_t *count)
{
    struct hashed_bytes keys = {0};
    *count = 0;
    h->error = 0;
    if (h->type == '4') {
        j4_keys(h, &keys, count);
    } else if (h->type == 'R') {
        struct jr_key_scan scan = {&keys, count};
        jr_scan_slots(h, 0, 0, jr_visit_keys, &scan);
    } else if (h->type == 'U') {
        ud_keys(h, &keys, count);
    } else {
        j3_keys(h, &keys, count);
    }
    if (h->error) {
        free(keys.data);
        return NULL;
    }
    /* Each key came after a field mark. */
    if (keys.length) memmove(keys.data, keys.data + 1, --keys.length);
    return hashed_value(&keys);
}

#ifdef JBC_EXECUTE
/* CREATE-FILE, as TAFC PB201214 runs it (observed in the tafc-106034
   image on 2026-12-03; J4-JR-REIMPLEMENTATION.md lists what was seen):

       CREATE-FILE [DICT|DATA] name [dict-size] [data-size] [NAME=value ...]

   A size is modulo[,separation[,secondary]]. A J4, J3 or JP file needs
   one, and a JR or UD file ignores it. DICT or DATA makes one section,
   with the first size. The qualifiers are TYPE (J4, the default, JR, J3,
   JP or UD), HASHMETHOD and, for JR, INTMODS, EXTMODS, SECSIZE and
   DEALLOCATE; others are ignored. The dictionary is the file `name]D`.
   Making it writes the record `name` = "Q" into it, and making the data
   section deletes that record: both leave their marks in the file, as in
   TAFC's. */

/* A file is opened once in a process, because closing a descriptor of a
   file gives up all the locks the process has on it. */
static struct hashed_file *disk_file_at(const char *path);

static int create_bytes(int fd, const unsigned char *data, size_t size)
{
    while (size) {
        ssize_t n = write(fd, data, size);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return 0;
        data += n;
        size -= (size_t)n;
    }
    return 1;
}

/* The length from which a record body is kept out of its group: so many
   frames, and at least 32 bytes. TAFC multiplies in 32 bits with a sign,
   so a product that comes out negative also gives 32 (observed
   2026-12-03: 1,1,1048575 for J4 and JP, 1,1,4194303 for J3). */
static uint32_t create_threshold(uint32_t frame_size, uint32_t secondary)
{
    uint32_t threshold = frame_size * secondary;
    return threshold < 0x20 || threshold > 0x7fffffff ? 0x20 : threshold;
}

/* JediCreateFileHASH4: a header frame and a frame for each group. */
static int j4_create(const char *path, uint32_t modulo, uint32_t separation, uint32_t secondary,
                     uint32_t method, uint64_t stamp)
{
    int fd = open(path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0666);
    if (fd < 0) return 0;
    uint32_t frame_size = separation * HASHED_PAGE, groups = modulo | 1;
    unsigned char *frame = hashed_memory(frame_size);
    memcpy(frame, "JBC__HS4", 8);
    put32(frame + 0x08, frame_size);
    put32(frame + 0x0c, create_threshold(frame_size, secondary));
    put32(frame + 0x10, groups);
    put32(frame + 0x14, 1);
    put64(frame + 0x18, stamp);
    put32(frame + 0x20, method);
    put64(frame + 0x28, frame_size);
    int made = create_bytes(fd, frame, frame_size);
    memset(frame, 0, J4_HEADER);
    put32(frame + 0x20, 1); /* the sequence number */
    put64(frame + 0x24, stamp);
    for (uint64_t number = 1; made && number <= groups; ++number) {
        put64(frame + 0x18, number * frame_size);
        made = create_bytes(fd, frame, frame_size);
    }
    free(frame);
    if (close(fd)) made = 0;
    if (!made) unlink(path);
    return made;
}

/* JediCreateFileHASHR without preallocation: a header and nothing else. */
static int jr_create(const char *path, const uint32_t *internal, const uint32_t *external,
                     int externals, uint32_t threshold, uint32_t method, uint32_t deallocate,
                     uint64_t stamp)
{
    int fd = open(path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0666);
    if (fd < 0) return 0;
    unsigned char head[HASHED_PAGE] = {0};
    memcpy(head, "JBC__HSR", 8);
    put32(head + 0x08, HASHED_PAGE);
    put32(head + 0x0c, threshold < 0x20 ? 0x20 : threshold);
    put32(head + 0x10, internal[0]);
    put32(head + 0x14, 2);
    put32(head + 0x18, (uint32_t)stamp);
    put32(head + 0x1c, method);
    put32(head + 0x20, 0x240);
    put64(head + 0x24, HASHED_PAGE);
    put64(head + JR_END_OF_FILE, HASHED_PAGE);
    put32(head + 0x40, internal[1]);
    for (int n = 0; n < externals; ++n) put16(head + 0x84 + 2 * n, external[n]);
    put32(head + 0xc4, internal[2]);
    put32(head + 0xcc, deallocate);
    int made = create_bytes(fd, head, sizeof head);
    if (close(fd)) made = 0;
    if (!made) unlink(path);
    return made;
}

/* JediCreateHASH3: a header frame and a base frame for each group. A
   separation is 1024 bytes in J3 and 4096 in JP. */
static int j3_create(const char *path, int jp, uint32_t modulo, uint32_t separation,
                     uint32_t secondary, uint32_t method, uint64_t stamp)
{
    int fd = open(path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0666);
    if (fd < 0) return 0;
    uint32_t frame_size = separation * (jp ? 4096 : 1024), groups = modulo | 1;
    uint64_t end = (uint64_t)frame_size * ((uint64_t)groups + 1);
    size_t pointer = jp ? 8 : 4;
    unsigned char *frame = hashed_memory(frame_size);
    memcpy(frame, jp ? "JBC__HSP" : "JBC__HS3", 8);
    put32(frame + 0x08, frame_size);
    put32(frame + 0x0c, create_threshold(frame_size, secondary));
    put32(frame + 0x10, groups);
    put32(frame + 0x14, jp ? 3 : 1);
    put32(frame + 0x18, (uint32_t)stamp);
    put32(frame + 0x1c, method);
    put32(frame + 0x20, jp ? 0x40 : 0x20);
    /* The offset of the first group, and the end of the file. */
    if (jp) {
        put64(frame + 0x24, frame_size);
        put64(frame + 0x38, end);
    } else {
        put32(frame + 0x24, frame_size);
        put32(frame + 0x30, (uint32_t)end);
    }
    int made = create_bytes(fd, frame, frame_size);
    memset(frame, 0, 0x40);
    put32(frame + 2 * pointer + J3_KIND, J3_BASE);
    put32(frame + 2 * pointer + J3_USED, (uint32_t)(2 * pointer + J3_BASE_HEADER));
    put32(frame + 2 * pointer + J3_STAMP, (uint32_t)stamp);
    for (uint32_t number = 0; made && number < groups; ++number)
        made = create_bytes(fd, frame, frame_size);
    free(frame);
    if (close(fd)) made = 0;
    if (!made) unlink(path);
    return made;
}

/* A UD file: a directory, and in it the file `.jbase_header` of four
   zero bytes that everybody may write. */
static int ud_create(const char *path)
{
    if (mkdir(path, 0777)) return 0;
    const char *header = jbc_concat(path, "/" UD_HEADER);
    int fd = open(header, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0666);
    if (fd < 0) return 0;
    int made = create_bytes(fd, (const unsigned char *)"\0\0\0", 4);
    if (fchmod(fd, 0666)) made = 0;
    if (close(fd)) made = 0;
    return made;
}

/* A list of numbers between commas, at most `limit` of them. Returns how
   many, or -1 for anything else. */
static int create_numbers(const char *text, uint32_t *out, int limit)
{
    int count = 0;
    while (*text) {
        if (count == limit || *text < '0' || *text > '9') return -1;
        uint64_t n = 0;
        while (*text >= '0' && *text <= '9') {
            n = n * 10 + (uint64_t)(*text++ - '0');
            if (n > UINT32_MAX) return -1;
        }
        out[count++] = (uint32_t)n;
        if (*text == ',' && text[1]) ++text;
        else if (*text) return -1;
    }
    return count;
}

struct create_options {
    char type; /* as in struct hashed_file */
    uint32_t method, internal[3], external[32], threshold, deallocate;
    int externals;
    uint64_t stamp;
};

/* The names TAFC PB201214 runs a file command by (the aliases of its bin
   programs, observed 2026-12-04, tests/tafc/file-command-names.b): the
   name, its lower case, and both with a full stop for the hyphen. Other
   spellings go to the shell, as in TAFC. */
static int file_command_name(const char *word, const char *name)
{
    char lower[16], dotted[16], dotted_lower[16];
    size_t length = strlen(name);
    if (length >= sizeof lower) return 0;
    for (size_t i = 0; i <= length; ++i) {
        char c = name[i];
        lower[i] = (char)(c >= 'A' && c <= 'Z' ? c - 'A' + 'a' : c);
        dotted[i] = c == '-' ? '.' : c;
        dotted_lower[i] = lower[i] == '-' ? '.' : lower[i];
    }
    return !strcmp(word, name) || !strcmp(word, lower) || !strcmp(word, dotted)
           || !strcmp(word, dotted_lower);
}

/* The words of a CREATE-FILE or DELETE-FILE command as TAFC PB201214's
   JBASEParseCommandLine1 leaves them (observed 2026-12-04, tests/tafc/
   file-command-*.b): the words that start with a hyphen before any
   other are options, and so is the last word from its first `(`. The
   letters of the first kind go to dashes and those of the second to
   parens. Another word that starts with `(` loses it and a `)` at its end.
   words[0] stays the command's name. Returns the number of words left. */
static int command_options(char **words, int count, struct hashed_bytes *dashes,
                           struct hashed_bytes *parens)
{
    int first = 1;
    while (first < count && words[first][0] == '-') {
        hashed_add(dashes, words[first] + 1, strlen(words[first] + 1));
        ++first;
    }
    memmove(words + 1, words + first, (size_t)(count - first) * sizeof *words);
    count -= first - 1;
    char *open = count > 1 ? strchr(words[count - 1], '(') : NULL;
    if (open) {
        hashed_add(parens, open + 1, strlen(open + 1));
        *open = '\0';
        if (!*words[count - 1]) --count;
    }
    for (int i = 1; i < count; ++i) {
        if (words[i][0] != '(') continue;
        size_t length = strlen(++words[i]);
        if (length && words[i][length - 1] == ')') words[i][length - 1] = '\0';
    }
    hashed_add(dashes, "", 1);
    hashed_add(parens, "", 1);
    return count;
}

static void create_text(struct hashed_bytes *out, const char *a, const char *b, const char *c)
{
    hashed_add(out, a, strlen(a));
    hashed_add(out, b, strlen(b));
    hashed_add(out, c, strlen(c));
}

/* What CREATE-FILE prints and what RETURNING gets for it. */
static void create_report(struct hashed_bytes out[2], const char *line, const char *code)
{
    create_text(&out[0], line, "\n", "");
    create_text(&out[1], out[1].length ? "\376" : "", code, "");
}

static void create_parents(const char *path)
{
    char *copy = hashed_memory(strlen(path) + 1);
    strcpy(copy, path);
    for (char *slash = strchr(copy + 1, '/'); slash; slash = strchr(slash + 1, '/')) {
        *slash = '\0';
        mkdir(copy, 0777);
        *slash = '/';
    }
    free(copy);
}

/* One section. Returns the exit status: 0, 1 when the file is there or
   cannot be made, 22 for a size that will not do. */
static int create_section(const struct create_options *o, const char *name, int dictionary,
                          const char *size, struct hashed_bytes out[2])
{
    const char *path = dictionary ? jbc_concat(name, "]D") : name;
    const char *base = strrchr(name, '/');
    base = base ? base + 1 : name;
    uint32_t n[3] = {0, 1, 2};
    int sizes = size ? create_numbers(size, n, 3) : 0;
    /* The record that marks a dictionary without its data section goes
       before the data section's size is looked at, so it also goes when
       the size will not do. */
    if (!dictionary && access(path, F_OK)) {
        struct hashed_file *d = disk_file_at(jbc_concat(name, "]D"));
        if (d) hashed_delete(d, base);
    }
    /* TAFC takes a separation of 8 for JP and not 9, and 65536 for J3 and
       not 2097152 (observed 2026-12-03). jbcc stops J3 at 65536. */
    uint32_t separations = o->type == '4' ? 4096 : o->type == 'P' ? 8 : 65536;
    if (o->type != 'R' && o->type != 'U'
        && (sizes < 1 || !n[0] || !n[1] || n[1] > separations || n[0] > 0x7fffffff)) {
        create_report(out, "[ 416 ] Illegal or missing modulo or separation",
                      "416\375\375JEDI_FILEOP_MOD_SEP");
        return 22;
    }
    create_parents(path);
    int made = o->type == 'R' ? jr_create(path, o->internal, o->external, o->externals,
                                          o->threshold, o->method, o->deallocate, o->stamp)
               : o->type == 'U' ? ud_create(path)
               : o->type == '4' ? j4_create(path, n[0], n[1], n[2], o->method, o->stamp)
               : j3_create(path, o->type == 'P', n[0], n[1], n[2], o->method, o->stamp);
    if (!made && errno == EEXIST) {
        const char *shown = dictionary ? jbc_concat("DICT ", name) : name;
        create_report(out, jbc_concat(dictionary ? "[ 413 ] File name " : "[ 409 ] File name ",
                                      jbc_concat(shown, " already exists")),
                      jbc_concat(dictionary ? "413\375" : "409\375",
                                 jbc_concat(shown, dictionary ? "\375JEDI_FILEOP_FILE_EXISTS_MD"
                                                              : "\375JEDI_FILEOP_FILE_EXISTS_DATA")));
        return 1;
    }
    if (!made) {
        fprintf(stderr, "CREATE-FILE: cannot create %s: %s\n", path, strerror(errno));
        return 1;
    }
    const char *type = o->type == 'R' ? "JR" : o->type == 'U' ? "UD" : o->type == '3' ? "J3"
                       : o->type == 'P' ? "JP" : "J4";
    create_report(out, jbc_concat(jbc_concat("[ 417 ] File ", path),
                                  jbc_concat(" created , type = ", type)),
                  jbc_concat(jbc_concat("417\375", path),
                             jbc_concat(jbc_concat("\375", type), "\375\375JEDI_FILEOP_CREATE_OK")));
    struct hashed_file *d = dictionary ? disk_file_at(path) : NULL;
    if (d) hashed_write(d, base, "Q");
    return 0;
}

/* A line of input for CREATE-FILE's question: what DATA stacked, or else
   the terminal. */
static const char *account_answer(void)
{
    struct hashed_bytes b = {0};
    for (;;) {
        int c;
        if (input_data) {
            c = input_data->bytes[input_data->offset++];
            if (input_data->offset == input_data->length) drop_input_chunk();
        } else {
            c = fgetc(stdin);
        }
        if (c == EOF || c == '\n') break;
        if (c != '\r') hashed_add(&b, &(char){(char)c}, 1);
    }
    hashed_add(&b, "", 1);
    const char *answer = jbc_concat((char *)b.data, "");
    free(b.data);
    return answer;
}

/* Run a CREATE-FILE command. Returns its exit status, or -1 when the
   command is another one. out[0] gets what it prints and out[1] the
   RETURNING value. */
static int hashed_create_file(const char *command, struct hashed_bytes out[2])
{
    char *text = hashed_memory(strlen(command) + 1), *words[64];
    strcpy(text, command);
    int count = 0;
    for (char *word = strtok(text, " \t"); word && count < 64; word = strtok(NULL, " \t"))
        words[count++] = word;
    if (!count || !file_command_name(words[0], "CREATE-FILE")) {
        free(text);
        return -1;
    }
    struct hashed_bytes dashes = {0}, parens = {0};
    count = command_options(words, count, &dashes, &parens);
    /* -S: nothing is printed, and RETURNING gets the exit status and 0
       when it is not 0. (I): the file goes into an account's directory,
       the home directory of the user of that name. TAFC looks the name up
       in the MD file first; jbcc has none. */
    int silent = strchr((char *)dashes.data, 'S') != NULL;
    int account = strchr((char *)parens.data, 'I') != NULL;
    free(dashes.data);
    free(parens.data);
    struct create_options o = {0};
    o.type = '4';
    o.method = 5;
    o.internal[0] = 3, o.internal[1] = 7, o.internal[2] = 19;
    o.external[0] = 31;
    o.externals = 1;
    o.threshold = HASHED_PAGE / 2;
    o.stamp = hashed_time();
    const char *name = NULL, *sizes[2] = {NULL, NULL}, *failure = NULL;
    int section = 0, given = 0, first = 1; /* section: 'D' for DICT, 'A' for DATA */
    if (count > 1 && (!strcmp(words[1], "DICT") || !strcmp(words[1], "DATA"))) {
        section = words[1][1] == 'I' ? 'D' : 'A';
        first = 2;
    }
    for (int i = first; i < count && !failure; ++i) {
        char *word = words[i], *value = strchr(word, '=');
        uint32_t n[32] = {0};
        if (!name) {
            name = word;
        } else if (!value) {
            if (given == 2) failure = "FORMAT";
            else sizes[given++] = word;
        } else {
            *value++ = '\0';
            if (!strcmp(word, "TYPE")) {
                /* The type is taken in either case. */
                for (char *c = value; *c; ++c)
                    if (*c >= 'a' && *c <= 'z') *c = (char)(*c - 'a' + 'A');
                if (!strcmp(value, "JR")) o.type = 'R';
                else if (!strcmp(value, "J3")) o.type = '3';
                else if (!strcmp(value, "JP")) o.type = 'P';
                else if (!strcmp(value, "UD")) o.type = 'U';
                else if (!strcmp(value, "J4")) o.type = '4';
                else failure = "TYPE";
            } else if (!strcmp(word, "HASHMETHOD")) {
                if (create_numbers(value, n, 1) == 1) o.method = n[0];
            } else if (!strcmp(word, "SECSIZE")) {
                if (create_numbers(value, n, 1) == 1) o.threshold = n[0];
            } else if (!strcmp(word, "DEALLOCATE")) {
                o.deallocate = *value == 'D' ? 1 : *value == 'P' ? 3 : 0;
            } else if (!strcmp(word, "INTMODS")) {
                int mods = create_numbers(value, n, 3);
                uint64_t slots = 0, width = 1;
                for (int m = 0; m < mods; ++m) {
                    /* TAFC: "Internal hash values must ascend." */
                    if (!n[m] || n[m] > 0xffff || (m && n[m] <= n[m - 1])) mods = -1;
                    else slots += width *= n[m];
                }
                /* The header's pointer table has 485 slots. */
                if (mods < 1 || slots > 485) failure = "SIZE";
                else for (int m = 0; m < 3; ++m) o.internal[m] = m < mods ? n[m] : 0;
            } else if (!strcmp(word, "EXTMODS")) {
                int mods = create_numbers(value, n, 32);
                for (int m = 0; m < mods; ++m)
                    if (!n[m] || n[m] > (HASHED_PAGE - JR_FRAME_HEADER) / 8) mods = -1;
                if (mods < 1) failure = "SIZE";
                else {
                    memcpy(o.external, n, sizeof o.external);
                    o.externals = mods;
                }
            }
        }
    }
    int status = 0;
    size_t asked = 0;
    if (account) {
        hashed_add(&out[0], "Account Name ", 13);
        fflush(stdout);
        const char *answer = account_answer();
        hashed_add(&out[0], "\n", 1);
        asked = out[0].length;
        struct passwd *user = *answer ? getpwnam(answer) : NULL;
        if (!user) {
            create_report(out, jbc_concat(" ** Error [ 201 ] ** \nUnable to open file ", answer),
                          jbc_concat("201\375", jbc_concat(answer, "\375201")));
            free(text);
            return 1;
        }
        const char *base = name ? strrchr(name, '/') : NULL;
        if (name) name = jbc_concat(jbc_concat(user->pw_dir, "/"), base ? base + 1 : name);
    }
    if (!name) {
        create_report(out, "[ 200 ] No file name specified", "200\375JEDI_FILEOP_NO_FILE_NAME");
        status = 1;
    } else if (failure && !strcmp(failure, "FORMAT")) {
        create_report(out, "** Error [ JEDI_FILEOP_FORMAT_ERROR ] **\n"
                           "File operation command format error",
                      "JEDI_FILEOP_FORMAT_ERR\375JEDI_FILEOP_FORMAT_ERR");
        status = 1;
    } else if (failure && !strcmp(failure, "TYPE")) {
        create_report(out, "** Error [ JEDI_FILEOP_ILLEGAL_CMD ] **\n"
                           "Illegal file operation command passed to jedi",
                      "JEDI_FILEOP_ILLEGAL_CMD\375JEDI_FILEOP_ILLEGAL_CMD");
        status = 1;
    } else if (failure || (o.type == 'R' && !o.internal[0])) {
        create_report(out, "[ 416 ] Illegal or missing modulo or separation",
                      "416\375\375JEDI_FILEOP_MOD_SEP");
        status = 22;
    } else {
        if (section != 'A') status = create_section(&o, name, 1, sizes[0], out);
        if (!status && section != 'D')
            status = create_section(&o, name, 0, sizes[section ? 0 : 1], out);
    }
    if (silent) {
        out[0].length = asked;
        out[1].length = 0;
        if (status) create_text(&out[1], size_value((size_t)status), "\376", "0");
    }
    free(text);
    return status;
}
#endif
#else
struct hashed_file;
#endif

/* Test files own their record bytes independently of expression temporaries.
   Each opened descriptor is the unique address of its file's name. */
struct memory_record {
    struct memory_record *next;
    size_t serial;
    char *key, *value;
};

struct record_lock {
    struct record_lock *next;
    int foreign, shared; /* shared: taken by READL or READVL */
    char key[];
};

struct memory_file {
    struct memory_file *next;
    struct memory_record *records, *last_read;
    struct record_lock *locks;
    struct hashed_file *disk; /* a J4 or JR file that holds the records */
    size_t serial;
    int file_locked;
    char list_token;
    const char *section;
    char name[];
};

static struct memory_file *files;
jbc_variable jbc_default_file;
static void unlock_file(struct memory_file *f);

/* Record keys and values carry a buffer header outside the collected
   list, so jbc_size knows a length that holds byte 0 (NUL-BYTES.md). */
static char *record_text(const char *s)
{
    size_t length = jbc_size(s);
    if (length >= SIZE_MAX - sizeof(struct jbc_buffer)) fail("value is too large");
    struct jbc_buffer *buffer = malloc(sizeof *buffer + length + 1);
    if (!buffer) fail("out of memory");
    buffer->next = NULL;
    buffer->length = SIZE_MAX;
    memcpy(buffer->text, s, length);
    return finish_bytes(buffer->text, length);
}

static void free_record_text(char *text)
{
    if (!text) return;
    struct jbc_buffer *buffer = buffer_of(text);
    forget_buffer(buffer);
    free(buffer);
}

/* A copy of a value in a collected buffer. */
static const char *copy_value(const char *value)
{
    size_t length = jbc_size(value);
    char *out = allocate(length);
    memcpy(out, value, length);
    return finish_bytes(out, length);
}

static int same_bytes(const char *a, const char *b)
{
    size_t n = jbc_size(a);
    return n == jbc_size(b) && !memcmp(a, b, n);
}

static void free_record(struct memory_record *record)
{
    free_record_text(record->key);
    free_record_text(record->value);
    free(record);
}

static void clear_records(struct memory_file *file)
{
    file->last_read = NULL;
    while (file->records) {
        struct memory_record *record = file->records;
        file->records = record->next;
        free_record(record);
    }
}

/* The lock of a record of a file on disk, which other processes see. A UD
   file has none (TAFC PB201214, observed 2026-12-03: its READU takes no
   lock that another process meets). Returns 0 when another process holds
   the record, or the file with FILELOCK, and wait is 0. */
static int lock_record(struct memory_file *f, const char *key, int shared, int wait)
{
#ifdef JBC_DISK_FILES
    if (f->disk && f->disk->type != 'U')
        return hashed_fcntl(f->disk, hashed_key_lock(key, strlen(key)), 1,
                            shared ? F_RDLCK : F_WRLCK, wait)
               || (errno != EAGAIN && errno != EACCES);
#endif
    (void)f, (void)key, (void)shared, (void)wait;
    return 1;
}

static void unlock_record(struct memory_file *f, const char *key)
{
#ifdef JBC_DISK_FILES
    if (f->disk && f->disk->type != 'U')
        hashed_unlock(f->disk, hashed_key_lock(key, strlen(key)));
#endif
    (void)f, (void)key;
}

/* A lock is keyed independently of record existence. NULL selects every key. */
static void release_locks(struct memory_file *f, const char *key, int include_foreign)
{
    struct record_lock **link = &f->locks;
    while (*link) {
        struct record_lock *lock = *link;
        if ((include_foreign || !lock->foreign) && (!key || strcmp(lock->key, key) == 0)) {
            *link = lock->next;
            if (!lock->foreign) unlock_record(f, lock->key);
            free(lock);
        } else {
            link = &lock->next;
        }
    }
}

static int has_foreign_record_lock(const struct memory_file *file)
{
    for (const struct record_lock *lock = file->locks; lock; lock = lock->next)
        if (lock->foreign) return 1;
    return 0;
}

static struct record_lock *find_lock(struct memory_file *f, const char *key)
{
    for (struct record_lock *lock = f->locks; lock; lock = lock->next)
        if (!strcmp(lock->key, key)) return lock;
    return NULL;
}

static void add_lock(struct memory_file *f, const char *key, int foreign)
{
    struct record_lock *lock = malloc(sizeof *lock + strlen(key) + 1);
    if (!lock) fail("out of memory");
    lock->foreign = foreign;
    lock->shared = 0;
    strcpy(lock->key, key);
    lock->next = f->locks;
    f->locks = lock;
}

static void free_files(void)
{
    while (files) {
        struct memory_file *file = files;
        files = file->next;
        clear_records(file);
        release_locks(file, NULL, 1);
#ifdef JBC_DISK_FILES
        if (file->disk) hashed_close(file->disk);
#endif
        free(file);
    }
}

#if defined(JBC_SAVED_LISTS) || defined(JBC_REPORT)
static char *record_copy(const char *s)
{
    char *copy = malloc(strlen(s) + 1);
    if (!copy) fail("out of memory");
    return strcpy(copy, s);
}
#endif

static struct memory_file *find_memory_file(const char *section, const char *name)
{
    for (struct memory_file *f = files; f; f = f->next)
        if (strcmp(f->section, section) == 0 && strcmp(f->name, name) == 0) return f;
    return NULL;
}

static struct memory_file *add_file(const char *section, const char *name)
{
    if (!files && atexit(free_files) != 0) fail("cannot register file cleanup");
    struct memory_file *f = calloc(1, sizeof *f + strlen(name) + 1);
    if (!f) fail("out of memory");
    f->section = section;
    strcpy(f->name, name);
    f->next = files;
    files = f;
    return f;
}

void jbc_create_memory_file(const char *section, const char *name)
{
    if (!find_memory_file(section, name)) add_file(section, name);
}

#ifdef JBC_DISK_FILES
/* A J4 or JR file on disk, for a name that is no in-memory file. The data
   section is the file of that name and the dictionary is `name]D`, as
   CREATE-FILE makes them. A name without a slash is looked up in the
   working directory and then in the directories of JEDIFILEPATH. The file
   is registered under its absolute path, so every OPEN of it in the
   process gives the same descriptor. */
static struct memory_file *disk_path(const char *candidate)
{
    char directory[PATH_MAX];
    const char *resolved = candidate;
    if (*candidate != '/')
        resolved = getcwd(directory, sizeof directory)
                       ? jbc_concat(jbc_concat(directory, "/"), candidate) : NULL;
    if (!resolved) return NULL;
    struct stat named, opened;
    int there = !stat(resolved, &named);
    struct memory_file *f = find_memory_file("", resolved);
    if (f && f->disk && (!there || fstat(f->disk->fd, &opened) || named.st_dev != opened.st_dev
                         || named.st_ino != opened.st_ino)) {
        /* Another file has the name now, or none. The descriptors of the
           old one stay as they are. */
        f->section = "]deleted";
        f = NULL;
    }
    if (f && f->disk) return f;
    if (!there) return NULL;
    /* The file can be open under another spelling of its path. */
    for (f = files; f; f = f->next)
        if (f->disk && !*f->section && !fstat(f->disk->fd, &opened)
            && named.st_dev == opened.st_dev && named.st_ino == opened.st_ino)
            return f;
    struct hashed_file *disk = hashed_open(resolved);
    if (!disk) return NULL;
    const char *found = strchr(candidate, '/') ? candidate : jbc_concat("./", candidate);
    disk->found = strcpy(hashed_memory(strlen(found) + 1), found);
    f = add_file("", resolved);
    f->disk = disk;
    return f;
}

#ifdef JBC_EXECUTE
static struct hashed_file *disk_file_at(const char *path)
{
    struct memory_file *f = disk_path(path);
    return f ? f->disk : NULL;
}
#endif

static struct memory_file *disk_section(const char *section, const char *name)
{
    if (!*name || (*section && strcmp(section, "DICT"))) return NULL;
    const char *path = *section ? jbc_concat(name, "]D") : name;
    const char *directories = strchr(name, '/') ? NULL : getenv("JEDIFILEPATH");
    for (const char *candidate = path; candidate;) {
        struct memory_file *f = disk_path(candidate);
        if (f) return f;
        candidate = NULL;
        while (directories && *directories && !candidate) {
            const char *directory = take_field(&directories, ':');
            if (*directory) candidate = jbc_concat(jbc_concat(directory, "/"), path);
        }
    }
    return NULL;
}

/* A data section that is not there can be a Q pointer: the record `name`
   of the dictionary `name]D`, whose first field is Q. With nothing more in
   it the name opens the dictionary itself, which is how a dictionary made
   without a data section opens. A file name in its third field is opened
   instead; a second field, another account, is not followed. (TAFC
   PB201214, observed 2026-12-03.) */
static struct memory_file *disk_file(const char *section, const char *name)
{
    static int depth;
    struct memory_file *f = disk_section(section, name);
    if (f || *section || depth >= 8) return f;
    struct memory_file *dictionary = disk_section("DICT", name);
    const char *base = strrchr(name, '/');
    const char *pointer = dictionary ? hashed_read(dictionary->disk, base ? base + 1 : name) : NULL;
    if (!pointer || pointer[0] != 'Q' || (pointer[1] && (unsigned char)pointer[1] != 254))
        return NULL;
    take_field(&pointer, 254);
    const char *account = take_field(&pointer, 254), *target = take_field(&pointer, 254);
    if (*account) return NULL;
    if (!*target) return dictionary;
    ++depth;
    f = disk_file("", target);
    --depth;
    return f;
}
#endif

/* The file of a name: an in-memory file first, then one on disk. */
static struct memory_file *named_file(const char *section, const char *name)
{
    struct memory_file *f = find_memory_file(section, name);
#ifdef JBC_DISK_FILES
    if (!f) f = disk_file(section, name);
#endif
    return f;
}

#if defined(JBC_DISK_FILES) && defined(JBC_EXECUTE)
/* CLEAR-FILE and DELETE-FILE, as TAFC PB201214 runs them (observed in the
   tafc-106034 image on 2026-12-03):

       CLEAR-FILE [DICT|DATA] name
       DELETE-FILE [DICT|DATA] name

   Words after the name are ignored. CLEAR-FILE clears the data section, or
   the dictionary after DICT, and ends with status 50 without a name and 51
   for a name that does not open. DELETE-FILE takes away both sections, or
   the one named; its status is always 0. Without DICT or DATA it wants the
   dictionary to be there. Deleting the data section alone leaves the
   record `name` = "Q" in the dictionary, as CREATE-FILE DICT does. */

/* Remove a file, or a directory with all that is in it. */
static void remove_tree(const char *path)
{
    struct stat st;
    if (lstat(path, &st)) return;
    if (!S_ISDIR(st.st_mode)) {
        unlink(path);
        return;
    }
    DIR *directory = opendir(path);
    if (directory) {
        for (struct dirent *entry; (entry = readdir(directory)) != NULL;) {
            if (!strcmp(entry->d_name, ".") || !strcmp(entry->d_name, "..")) continue;
            char *child = hashed_memory(strlen(path) + strlen(entry->d_name) + 2);
            sprintf(child, "%s/%s", path, entry->d_name);
            remove_tree(child);
            free(child);
        }
        closedir(directory);
    }
    rmdir(path);
}

/* Delete a file on disk. No name opens it after that. A descriptor the
   program still holds reads and writes the file that was deleted, as in
   TAFC PB201214 (observed 2026-12-03); for a UD file, whose records went
   with their directory, it stays as an empty file. */
static void remove_disk_file(struct memory_file *f)
{
    remove_tree(f->name);
    f->section = "]deleted";
    if (f->disk->type != 'U') return;
    hashed_close(f->disk);
    f->disk = NULL;
}

/* DELETE-FILE -r or (R): each word names one file, which goes alone, its
   dictionary or data section staying (TAFC PB201214, observed 2026-12-04,
   tests/tafc/file-command-delete.b). TAFC walks into a directory and
   never comes back: the loop that skips `.` and `..` reads no further
   entry (delete-fileC.c's DeleteSingleFile in jbc-internals' asm/bin), so
   it does not end. jbcc leaves a directory and says it is not a file. */
static void delete_named_file(const char *name, struct hashed_bytes out[2])
{
    struct memory_file *f = disk_section("", name);
    if (!f || f->disk->type == 'U') {
        create_report(out, jbc_concat(jbc_concat("[ 201 ] ", name), " is not a file name"),
                      jbc_concat("201\375", jbc_concat(name, "\375JEDI_FILEOP_NO_SUCH_FILE")));
        return;
    }
    remove_disk_file(f);
    create_report(out, jbc_concat(jbc_concat("FILE ", name), " DELETED"),
                  jbc_concat("JEDI_FILEOP_DELETEFILE_OK\375",
                             jbc_concat(name, "\375JEDI_FILEOP_DELETEFILE_OK")));
}

/* Run a CLEAR-FILE or DELETE-FILE command. Returns its exit status, or -1
   when the command is another one. out[0] gets what it prints and out[1]
   the RETURNING value. */
static int file_command(const char *command, struct hashed_bytes out[2])
{
    while (*command == ' ' || *command == '\t') ++command;
    size_t length = strcspn(command, " \t");
    char *verb = hashed_memory(length + 1);
    memcpy(verb, command, length);
    verb[length] = '\0';
    int clear = file_command_name(verb, "CLEAR-FILE");
    int known = clear || file_command_name(verb, "DELETE-FILE");
    free(verb);
    if (!known) return -1;
    char *text = hashed_memory(strlen(command) + 1), *words[64];
    strcpy(text, command);
    if (clear) {
        /* CLEAR-FILE takes no options: TAFC's JBASEParseCommandLine3 only
           drops a `(` that the words start with and a `)` they end with
           (observed 2026-12-04, tests/tafc/file-command-option-rules.b). */
        char *rest = text + length;
        while (*rest == ' ' || *rest == '\t') ++rest;
        size_t end = strlen(rest);
        while (end && (rest[end - 1] == ' ' || rest[end - 1] == '\t')) rest[--end] = '\0';
        if (end && rest[end - 1] == ')') rest[--end] = '\0';
        if (*rest == '(') *rest = ' ';
    }
    int count = 0, status = 0;
    for (char *word = strtok(text, " \t"); word && count < 64; word = strtok(NULL, " \t"))
        words[count++] = word;
    int recursive = 0;
    if (!clear) {
        struct hashed_bytes dashes = {0}, parens = {0};
        count = command_options(words, count, &dashes, &parens);
        recursive = strchr((char *)dashes.data, 'r') || strchr((char *)parens.data, 'R');
        free(dashes.data);
        free(parens.data);
    }
    if (recursive) {
        for (int i = 1; i < count; ++i) delete_named_file(words[i], out);
        free(text);
        return 0;
    }
    const char *word = count > 1 ? words[1] : "";
    int section = !strcmp(word, "DICT") ? 'D' : !strcmp(word, "DATA") ? 'A' : 0;
    const char *name = count > (section ? 2 : 1) ? words[section ? 2 : 1] : NULL;
    if (name) name = jbc_concat(name, "");
    free(text);
    const char *base = name ? strrchr(name, '/') : NULL;
    base = base ? base + 1 : name;
    if (clear && !name) {
        create_report(out, " ** Error [ 200 ] ** \nWhat is the file name ??", "200\375200");
        status = 50;
    } else if (clear) {
        struct memory_file *f = named_file(section == 'D' ? "DICT" : "", name);
        if (!f) {
            const char *shown = jbc_concat(section == 'D' ? "DICT " : section ? "DATA " : "", name);
            create_report(out, jbc_concat(" ** Error [ 201 ] ** \nUnable to open file ", shown),
                          jbc_concat("201\375", jbc_concat(shown, "\375201")));
            status = 51;
        } else if (f->disk) {
            hashed_clear(f->disk);
        } else {
            clear_records(f);
        }
    } else if (!name) {
        create_report(out, "[ 200 ] No file name specified", "200\375JEDI_FILEOP_NO_FILE_NAME");
    } else {
        struct memory_file *dictionary = disk_section("DICT", name);
        struct memory_file *data = section == 'D' ? NULL : disk_section("", name);
        const char *pointer = !data && dictionary ? hashed_read(dictionary->disk, base) : NULL;
        if (section == 'A' && !data && pointer && pointer[0] == 'Q'
            && (!pointer[1] || (unsigned char)pointer[1] == 254)) {
            create_report(out, jbc_concat(jbc_concat("[ 410 ] File operation is illegal, file ", name),
                                          " is a Q pointer"),
                          jbc_concat("410\375", jbc_concat(name, "\375JEDI_FILEOP_QPOINTER")));
        } else if (section == 'A' ? !data : !dictionary) {
            create_report(out, jbc_concat(jbc_concat("[ 201 ] ", name), " is not a file name"),
                          jbc_concat("201\375", jbc_concat(name, "\375JEDI_FILEOP_NO_SUCH_FILE")));
        } else {
            if (data) remove_disk_file(data);
            if (section == 'A' && dictionary) hashed_write(dictionary->disk, base, "Q");
            if (section != 'A') remove_disk_file(dictionary);
        }
    }
    return status;
}
#endif

/* What a statement gets when the file's driver failed, as TAFC PB201214
   gives it (observed 2026-12-03): 32768 in SETTING and the driver's status
   in STATUS(), which is 2007 for a damaged group and 22 for a file that
   ends too early or a key that is too long. A file that cannot be written
   gives 24576 and 13. */
static int disk_failed(int status, jbc_variable *setting)
{
    int shown = status == 24576 ? 24576 : 32768;
    if (setting) assign_value(setting, size_value((size_t)shown));
    file_result(status == 24576 ? EACCES : status);
    return shown;
}

/* The value of a record, or NULL. It stays valid until the file's next
   write. *failed is the driver's status when it could not read the file. */
static const char *stored_value(struct memory_file *f, const char *key, int *failed)
{
    *failed = 0;
#ifdef JBC_DISK_FILES
    if (f->disk) {
        const char *value = hashed_read(f->disk, key);
        *failed = f->disk->error;
        return value;
    }
#endif
    struct memory_record *r = f->records;
    while (r && !same_bytes(r->key, key)) r = r->next;
    return r ? r->value : NULL;
}

void jbc_seed_memory_lock(const char *name, const char *key)
{
    struct memory_file *f = find_memory_file("", name);
    if (!f) fail("memory lock requires a registered data file");
    if (!find_lock(f, key)) add_lock(f, key, 1);
}

/* A descriptor can be closed through a reference argument in a nested call.
   Track its slot as well as its opening frame to retire that cleanup entry. */
struct opened_file {
    struct opened_file *next;
    struct memory_file *file;
    const void *scope;
    jbc_variable *slot;
};

static struct opened_file *local_opens;

static void remember_open(const void *scope, jbc_variable *slot, struct memory_file *f)
{
    for (struct opened_file *p = local_opens; p; p = p->next)
        if (p->scope == scope && p->slot == slot && p->file == f) return;
    struct opened_file *p = malloc(sizeof *p);
    if (!p) fail("out of memory");
    *p = (struct opened_file){local_opens, f, scope, slot};
    local_opens = p;
}

void jbc_close_local_files(const void *scope)
{
    struct opened_file **link = &local_opens;
    while (*link) {
        struct opened_file *p = *link;
        if (p->scope == scope) {
            release_locks(p->file, NULL, 0);
            unlock_file(p->file);
            *link = p->next;
            free(p);
        } else link = &p->next;
    }
}

#ifdef JBC_UTF
static struct memory_file *utf_memory_file(const char *name);
#endif

int jbc_open_file(const char *section, const char *name, jbc_variable *out, const void *scope,
                  jbc_variable *setting)
{
#ifdef JBC_UTF
    /* A unit test's files are its records (UTF.setRecord). */
    struct memory_file *f = *section ? find_memory_file(section, name) : utf_memory_file(name);
#else
    struct memory_file *f = named_file(section, name);
#endif
    if (f && scope) remember_open(scope, out, f);
    if (f) count_userstat(&record_open_count);
    assign_value(out, f ? f->name : "");
    if (setting) assign_value(setting, f ? "0" : "128");
    if (!f) {
        /* OPEN of a missing file leaves STATUS() 2 (TAFC PB201214,
           tests/tafc/select-lists.b). */
        last_file_status = 2;
        return 128;
    }
    return file_result(0);
}

static struct memory_file *file_for(const char *handle)
{
    for (struct memory_file *f = files; f; f = f->next)
        if (f->name == handle) return f;
    return NULL;
}


int jbc_close_file(jbc_variable *slot)
{
    struct memory_file *f = file_for(slot->value);
#ifdef JBC_UTF
    /* In a unit test, closing a file the target never opened does nothing. */
    if (!f) return 1;
#endif
    if (!f) return file_succeeded(128);
    struct opened_file **link = &local_opens;
    while (*link) {
        struct opened_file *p = *link;
        if (p->slot == slot && p->file == f) {
            *link = p->next;
            free(p);
            break;
        }
        link = &p->next;
    }
    release_locks(f, NULL, 0);
    unlock_file(f);
    assign_value(slot, NULL);
    return file_succeeded(0);
}

/* Each cursor stores its last record serial, so deletion cannot leave it
   pointing at freed storage. last_read speeds up sequential iteration. */

static jbc_variable *list_slot(jbc_variable *slot)
{
    if (slot->array_list) return slot;
    const char *s = slot->value;
    if (s && *s >= '0' && *s <= '9' && !s[1]) return &select_lists[*s - '0'];
    if (s && strcmp(s, "10") == 0) return &select_lists[10];
    return slot;
}

/* @SELECTED and SYSTEM(11): the keys left in the default list after
   SSELECT, FORMLIST or SELECT of a dynamic array makes it, less one for
   each READNEXT; 0 after SELECT of a file, and once READLIST or
   CLEARSELECT takes the list (TAFC PB201214, tests/tafc/select-lists.b). */
static size_t last_external_selection;

const char *jbc_selected(void)
{
    return size_value(last_external_selection);
}

static void note_selection(const jbc_variable *list, size_t count)
{
    if (list == &select_lists[0]) last_external_selection = count;
}

/* CLEARSELECT ALL clears every numbered list, the default one too. */
void jbc_clearselect_all(void)
{
    for (size_t i = 0; i < sizeof select_lists / sizeof *select_lists; ++i) assign_value(&select_lists[i], "");
    last_external_selection = 0;
}

void jbc_clearselect(jbc_variable *slot, const char *file, int line, int column)
{
    /* CLEARSELECT also accepts list 11, unlike SELECT and READNEXT. */
    if (!slot->array_list && slot->value && strcmp(slot->value, "11") == 0) slot = &select_lists[11];
    else slot = list_slot(slot);
    if (!slot->array_list && slot->value && *slot->value)
        numeric_error(file, line, column, "CLEARSELECT requires a select list");
    assign_value(slot, "");
    note_selection(slot, 0);
}

static void set_array_list(jbc_variable *slot, const char *value, int has_entries)
{
    assign_value(slot, value);
    slot->array_list = 1;
    if (!has_entries) slot->remove_offset = SIZE_MAX;
}

void jbc_formlist(const char *source, jbc_variable *list, jbc_variable *setting)
{
    list = list_slot(list);
    set_array_list(list, source, *source != '\0');
    note_selection(list, *source ? 1 + occurrences(source, "\376") : 0);
    /* TAFC PB201214 sets the SETTING variable of FORMLIST to 0. */
    if (setting) assign_value(setting, "0");
}

void jbc_selecte(jbc_variable *list, jbc_variable *setting)
{
    jbc_variable *dest = list_slot(list);
    if (setting) assign_value(setting, "0");
    /* The copy starts at the beginning of the default list, whatever
       READNEXT has taken from it (TAFC PB201214, tests/tafc/sort-selecte.b). */
    if (select_lists[0].value) {
        *dest = select_lists[0];
        if (!dest->array_list || *dest->value) dest->remove_offset = 0;
    } else assign_value(dest, "");
    file_result(0);
}

int jbc_select(const char *source, jbc_variable *list, jbc_variable *setting)
{
    int use_default = source == NULL;
    struct memory_file *f = file_for(use_default ? jbc_default_file.value : source);
    int success = f || !use_default;
    list = list_slot(list);
#ifdef JBC_DISK_FILES
    if (f && f->disk) {
        /* The keys as the file holds them now, in the order of TAFC's
           SELECT. READLIST still finds no list to read (array_list 2). */
        size_t count;
        const char *keys = hashed_keys(f->disk, &count);
        if (!keys) {
            assign_value(list, "");
            note_selection(list, 0);
            return !disk_failed(f->disk->error, setting);
        }
        set_array_list(list, keys, count != 0);
        list->array_list = 2;
        note_selection(list, 0);
        if (setting) assign_value(setting, "0");
        return 1;
    }
#endif
    if (!f && !use_default) set_array_list(list, source, *source != '\0');
    else assign_value(list, f ? &f->list_token : "");
    /* SELECT of a file leaves @SELECTED 0; TAFC counts its keys lazily. */
    note_selection(list, !f && !use_default && *source ? 1 + occurrences(source, "\376") : 0);
    /* SETTING is 0 after a SELECT or SSELECT that worked (TAFC PB201214,
       tests/tafc/snippet-sweep-functions.b). */
    if (setting) assign_value(setting, success ? "0" : "128");
    return success;
}

int jbc_sselect(const char *source, jbc_variable *list, jbc_variable *setting)
{
    struct memory_file *f = file_for(source ? source : jbc_default_file.value);
    /* SSELECT of a dynamic array sorts it into the list (TAFC PB201214,
       tests/tafc/data-stack.b). */
    if (!f && source) return jbc_select(jbc_sort(source), list, setting);
#ifdef JBC_DISK_FILES
    if (f && f->disk) {
        size_t count;
        const char *keys = hashed_keys(f->disk, &count);
        if (!keys) {
            assign_value(list_slot(list), "");
            return !disk_failed(f->disk->error, setting);
        }
        list = list_slot(list);
        set_array_list(list, jbc_sort(keys), count != 0);
        note_selection(list, count);
        if (setting) assign_value(setting, "0");
        return 1;
    }
#endif
    const char *value = "";
    size_t count = 0, length = 0;
    for (struct memory_record *r = f ? f->records : NULL; r; r = r->next) {
        size_t bytes = strlen(r->key);
        if (bytes >= SIZE_MAX - length) fail("select list too large");
        length += bytes + 1;
        ++count;
    }
    if (count) {
        struct sort_element *elements = calloc(count, sizeof *elements);
        if (!elements) fail("out of memory");
        size_t i = 0;
        for (struct memory_record *r = f->records; r; r = r->next)
            elements[i++] = (struct sort_element){r->key, strlen(r->key)};
        value = join_sorted_elements(elements, count, length - 1);
        free(elements);
    }
    list = list_slot(list);
    if (f) set_array_list(list, value, count != 0);
    else assign_value(list, "");
    note_selection(list, count);
    if (setting) assign_value(setting, f ? "0" : "128");
    return f != NULL;
}

static struct memory_file *selected_file(const char *token)
{
    for (struct memory_file *f = files; f; f = f->next)
        if (&f->list_token == token) return f;
    return NULL;
}

/* The default select list is shared with EXECUTEd jbcc programs, as TAFC
   PB201214 shares it with jBC programs it EXECUTEs (tests/tafc/
   execute-passlist.b): a child starts with what is left of the caller's
   list, or with the PASSLIST value, and the caller continues with what is
   left of the child's. The lists travel in two files named in the child's
   environment. */
#define PASSLIST_VARIABLE "JBCC_PASSLIST"
#define RTNLIST_VARIABLE "JBCC_RTNLIST"

#ifdef __wasi__
/* The browser has no EXECUTE, so no list files: linking fopen would also
   import WASI calls the playground does not grant. */
static void write_return_list(void) {}

void jbc_init_lists(void) {}
#else
static const char *remaining_default_list(void)
{
    jbc_variable *list = &select_lists[0];
    if (list->remove_offset == SIZE_MAX || !list->value) return "";
    if (list->array_list) {
        size_t bytes = jbc_size(list->value) - list->remove_offset;
        char *keys = allocate(bytes);
        memcpy(keys, list->value + list->remove_offset, bytes);
        return finish_bytes(keys, bytes);
    }
    struct memory_file *f = selected_file(list->value);
    if (!f) return "";
    const char *keys = NULL;
    for (struct memory_record *r = f->records; r; r = r->next) {
        if (r->serial <= list->remove_offset) continue;
        keys = keys ? jbc_concat(jbc_concat(keys, "\376"), r->key) : r->key;
    }
    return keys ? keys : "";
}

static int return_list_written;

static void write_return_list(void)
{
    const char *path = getenv(RTNLIST_VARIABLE);
    if (return_list_written || !path || !*path) return;
    return_list_written = 1;
    FILE *stream = fopen(path, "wb");
    if (!stream) return;
    /* A leading L shows that a jbcc program wrote the list. */
    fputc('L', stream);
    const char *keys = remaining_default_list();
    fwrite(keys, 1, jbc_size(keys), stream);
    fclose(stream);
}

static void write_return_list_at_exit(void)
{
    write_return_list();
}

static const char *read_whole_file(const char *path);

/* Called first in every jbcc program. */
void jbc_init_lists(void)
{
    const char *path = getenv(PASSLIST_VARIABLE);
    if (path && *path) {
        const char *keys = read_whole_file(path);
        set_array_list(&select_lists[0], keys, *keys != '\0');
    }
    if (getenv(RTNLIST_VARIABLE) && atexit(write_return_list_at_exit) != 0)
        fail("cannot register the return list");
}
#endif

int jbc_readnext(jbc_variable *list, jbc_variable *key, jbc_variable *mv, jbc_variable *setting,
                 const char *file, int line, int column)
{
    list = list_slot(list);
    if (list->array_list) {
        int found = list->remove_offset != SIZE_MAX;
        const char *value = "";
        if (found) {
            const char *field = list->value + list->remove_offset;
            value = take_field(&field, 254);
            list->remove_offset = field ? (size_t)(field - list->value) : SIZE_MAX;
            /* An empty last field is no key (TAFC PB201214,
               tests/tafc/select-lists.b). */
            if (!field && !*value && list->value[0]) found = 0;
        }
        /* The key is the field's first value; the second variable takes
           the rest when there is one (TAFC PB201214, tests/tafc/select-lists.b). */
        const char *vm = strchr(value, (char)253);
        if (vm) {
            if (mv) assign_value(mv, strcpy(allocate(strlen(vm + 1)), vm + 1));
            char *first = allocate((size_t)(vm - value));
            memcpy(first, value, (size_t)(vm - value));
            first[vm - value] = '\0';
            value = first;
        } else if (mv && (!found || jbc_unassigned_value(mv->value))) {
            assign_value(mv, "");
        }
        assign_value(key, value);
        if (setting) assign_value(setting, "");
        if (!found) note_selection(list, 0);
        else if (list == &select_lists[0] && last_external_selection) --last_external_selection;
        return found;
    }
    struct memory_file *f = selected_file(list->value);
    if (!f && list->value && *list->value) {
        /* A variable that holds a dynamic array is a list of its fields
           and keeps its value (TAFC PB201214, tests/tafc/readnext-variable.b). */
        list->array_list = 1;
        return jbc_readnext(list, key, mv, setting, file, line, column);
    }
    struct memory_record *r = NULL;
    if (f && list->remove_offset != SIZE_MAX) {
        r = f->last_read && f->last_read->serial == list->remove_offset
            ? f->last_read->next : f->records;
        while (r && r->serial <= list->remove_offset) r = r->next;
        list->remove_offset = r ? r->serial : SIZE_MAX;
        f->last_read = r;
    }
    assign_value(key, r ? copy_value(r->key) : "");
    if (mv) assign_value(mv, r ? "0" : "");
    if (setting) assign_value(setting, "");
    if (!r) note_selection(list, 0);
    else if (list == &select_lists[0] && last_external_selection) --last_external_selection;
    return r != NULL;
}

#if defined(JBC_SAVED_LISTS) || defined(JBC_SEQUENTIAL)
static int file_error(int error)
{
    if (error == ENOENT || error == ENOTDIR) return 128;
    if (error == EACCES || error == EPERM || error == EROFS) return 24576;
    return 32768;
}

/* OSREAD and OSWRITE that cannot open the file leave the system's error
   number in STATUS(), 2 for a missing file (TAFC PB201214,
   tests/tafc/os-files.b). */
int jbc_os_open_failed(int error)
{
    int status = file_result(file_error(error));
    last_file_status = error;
    return status;
}
#endif

#ifdef JBC_SAVED_LISTS
#include <unistd.h>

/* Copy the remaining keys when a file-backed cursor crosses the list boundary. */
static const char *list_snapshot(const char *value, size_t offset, size_t *count)
{
    *count = 0;
    if (offset == SIZE_MAX) return "";
    struct memory_file *f = selected_file(value);
    if (f) {
        struct memory_record *first = f->records;
        while (first && first->serial <= offset) first = first->next;
        size_t length = 0;
        for (struct memory_record *r = first; r; r = r->next) {
            size_t bytes = strlen(r->key);
            if (bytes >= SIZE_MAX - length) fail("select list too large");
            length += bytes + 1;
            ++*count;
        }
        char *out = allocate(length), *end = out;
        for (struct memory_record *r = first; r; r = r->next) {
            if (r != first) *end++ = (char)254;
            size_t bytes = strlen(r->key);
            memcpy(end, r->key, bytes);
            end += bytes;
        }
        *end = '\0';
        return out;
    }
    const char *tail = value + offset;
    *count = *value ? 1 + occurrences(tail, "\376") : 0;
    return offset ? strcpy(allocate(strlen(tail)), tail) : tail;
}

/* List names are arbitrary bytes. Encode every byte in one path component. */
static const char *saved_list_path(const char *directory, const char *name)
{
    static const char hex[] = "0123456789abcdef";
    size_t length = strlen(name);
    if (length > SIZE_MAX / 2) fail("list name too long");
    char *encoded = allocate(2 * length);
    for (size_t i = 0; i < length; ++i) {
        unsigned char c = (unsigned char)name[i];
        encoded[2 * i] = hex[c >> 4];
        encoded[2 * i + 1] = hex[c & 15];
    }
    encoded[2 * length] = '\0';
    return jbc_concat(jbc_concat(directory, "/list-"), encoded);
}

int jbc_writelist(const char *source, const char *name, jbc_variable *setting)
{
    size_t count;
    const char *value = list_snapshot(source, 0, &count);
    int status = 0;
    if (!*name) {
        set_array_list(&select_lists[0], value, count != 0);
        last_external_selection = count;
    } else {
        const char *directory = getenv("JBCC_LIST_DIR");
        if (!directory || !*directory) status = 128;
        else {
            const char *path = saved_list_path(directory, name);
            char *temp = record_copy(jbc_concat(directory, "/.list-XXXXXX"));
            int fd = mkstemp(temp);
            if (fd < 0) status = file_error(errno);
            else {
                FILE *out = fdopen(fd, "wb");
                if (!out) {
                    status = file_error(errno);
                    close(fd);
                } else {
                    if (fputs(value, out) == EOF) status = file_error(errno);
                    if (fclose(out) && !status) status = file_error(errno);
                }
                if (!status && rename(temp, path)) status = file_error(errno);
                if (status) unlink(temp);
            }
            free(temp);
        }
    }
    /* SETTING is left alone when the list is written (TAFC PB201214,
       tests/tafc/sequential-status.b). */
    if (setting && status) assign_value(setting, size_value((size_t)status));
    return !status;
}

/* READLIST of the default list or a numbered one, as TAFC PB201214 has it
   (tests/tafc/select-lists.b, tests/tafc/readlist-position.b): ELSE when no
   keys are left, leaving the variable and SETTING alone. The variable takes
   the whole list with its position, so its text has the keys READNEXT
   already took and a READNEXT from it goes on after them. SELECT of a file
   makes no list to read: READLIST takes ELSE and READNEXT goes on. */
static int readlist_numbered(jbc_variable *active, jbc_variable *out)
{
    size_t left = 0;
    if (active->array_list != 1) return 0;
    list_snapshot(active->value, active->remove_offset, &left);
    if (!left) return 0;
    size_t taken = active->remove_offset;
    set_array_list(out, strcpy(allocate(strlen(active->value)), active->value), 1);
    out->remove_offset = taken;
    assign_value(active, NULL);
    note_selection(active, 0);
    return 1;
}

int jbc_readlist(const char *name, jbc_variable *out, jbc_variable *setting)
{
    size_t count = 0;
    const char *value = "";
    int found = 0;
    if (!*name) {
        /* GETLIST '' takes the default list and gives SETTING ''. */
        found = readlist_numbered(&select_lists[0], out);
        if (setting) assign_value(setting, "");
        return found;
    } else {
        const char *directory = getenv("JBCC_LIST_DIR");
        FILE *in = directory && *directory ? fopen(saved_list_path(directory, name), "rb") : NULL;
        if (in) {
            char *bytes = NULL;
            size_t capacity = 0;
            ssize_t n = getdelim(&bytes, &capacity, '\0', in);
            found = feof(in) && !ferror(in);
            if (fclose(in)) found = 0;
            if (found && n > 0) {
                value = strcpy(allocate((size_t)n), bytes);
                count = 1 + occurrences(value, "\376");
            }
            free(bytes);
        }
    }
    if (found) set_array_list(out, value, count != 0);
    else assign_value(out, "");
    if (setting) assign_value(setting, size_value(count));
    return found;
}

/* READLIST var FROM n reads numbered list n, for n from 0 to 10, when it
   has keys, and the saved list of that name otherwise. */
int jbc_readlist_from(const char *name, jbc_variable *out, jbc_variable *setting)
{
    int number = name[0] >= '0' && name[0] <= '9' && !name[1] ? name[0] - '0' : !strcmp(name, "10") ? 10 : -1;
    if (!*name) return readlist_numbered(&select_lists[0], out);
    if (number >= 0 && readlist_numbered(&select_lists[number], out)) return 1;
    return jbc_readlist(name, out, setting);
}

void jbc_deletelist(const char *name, const char *file, int line, int column)
{
    if (!*name) {
        assign_value(&select_lists[0], NULL);
        return;
    }
    const char *directory = getenv("JBCC_LIST_DIR");
    if (!directory || !*directory)
        numeric_error(file, line, column, "DELETELIST requires JBCC_LIST_DIR");
    if (unlink(saved_list_path(directory, name)) && errno != ENOENT)
        numeric_error(file, line, column, strerror(errno));
}
#endif

static struct memory_record **record_link(struct memory_file *f, const char *key)
{
    struct memory_record **link = &f->records;
    while (*link && !same_bytes((*link)->key, key)) link = &(*link)->next;
    return link;
}

int jbc_clear_file(const char *handle, jbc_variable *setting)
{
    struct memory_file *file = file_for(handle);
    if (!file) return not_a_file(setting);
    if (setting) assign_value(setting, "");
    if (has_foreign_record_lock(file)) {
        /* Keep the original error status unless a LOCKED arm handles it. */
        if (setting) assign_value(setting, "32768");
        file_result(32768);
        return JBC_LOCKED;
    }
#ifdef JBC_DISK_FILES
    if (file->disk && hashed_clear(file->disk)) return disk_failed(file->disk->error, setting);
#endif
    clear_records(file);
    release_locks(file, NULL, 0);
    count_userstat(&record_clear_count);
    return file_result(0);
}

/* FILELOCK of a file on disk locks one range of it, which holds the bytes
   of all record locks, groups and frames (TAFC PB201214, observed
   2026-12-03). So it waits for, or with LOCKED gives way to, a process
   that holds a record or is at work in the file, and holds all of them
   up until FILEUNLOCK. */
static int lock_file(struct memory_file *f, int wait)
{
#ifdef JBC_DISK_FILES
    if (f->disk && f->disk->type != 'U' && !f->file_locked
        && !hashed_fcntl(f->disk, HASHED_FILE_LOCK, HASHED_FILE_LOCK_SIZE, F_WRLCK, 0)
        && (errno == EAGAIN || errno == EACCES))
        return wait && !fflush(stdout)
               && hashed_fcntl(f->disk, HASHED_FILE_LOCK, HASHED_FILE_LOCK_SIZE, F_WRLCK, 1);
#endif
    (void)f, (void)wait;
    return 1;
}

/* Unlocking the range gives up the record locks in it, which are taken
   again. */
static void unlock_file(struct memory_file *f)
{
#ifdef JBC_DISK_FILES
    if (f->disk && f->disk->type != 'U' && f->file_locked) {
        hashed_fcntl(f->disk, HASHED_FILE_LOCK, HASHED_FILE_LOCK_SIZE, F_UNLCK, 0);
        for (struct record_lock *lock = f->locks; lock; lock = lock->next)
            if (!lock->foreign) lock_record(f, lock->key, lock->shared, 0);
    }
#endif
    f->file_locked = 0;
}

int jbc_lock_waits;

int jbc_filelock(const char *handle, jbc_variable *setting)
{
    int wait = jbc_lock_waits;
    jbc_lock_waits = 0;
    struct memory_file *file = file_for(handle);
    if (!file) return not_a_file(setting);
    if (setting) assign_value(setting, "0");
    if (has_foreign_record_lock(file) || !lock_file(file, wait)) {
        if (setting) assign_value(setting, "32768");
        file_result(32768);
        return JBC_LOCKED;
    }
    file->file_locked = 1;
    return file_result(0);
}

int jbc_fileunlock(const char *handle)
{
    struct memory_file *file = file_for(handle);
    if (!file) return !not_a_file(NULL);
    unlock_file(file);
    return file_succeeded(0);
}

int jbc_delete_record(const char *handle, const char *key, jbc_variable *setting)
{
    struct memory_file *f = file_for(handle);
#ifdef JBC_UTF
    /* In a unit test, a delete from a file the target never opened does
       nothing, as a write to one (write_record_status). */
    if (!f) {
        if (setting) assign_value(setting, "0");
        return file_result(0);
    }
#endif
    if (!f) return not_a_file(setting);
    if (setting) assign_value(setting, "0");
    struct record_lock *lock = find_lock(f, key);
    if (lock && lock->foreign) {
        if (setting) assign_value(setting, "32768");
        file_result(32768);
        return JBC_LOCKED;
    }
    release_locks(f, key, 0);
#ifdef JBC_DISK_FILES
    if (f->disk && hashed_delete(f->disk, key)) return disk_failed(f->disk->error, setting);
#endif
    struct memory_record **link = record_link(f, key);
    if (*link) {
        struct memory_record *record = *link;
        *link = record->next;
        if (f->last_read == record) f->last_read = NULL;
        free_record(record);
    }
    count_userstat(&record_delete_count);
    return file_result(0);
}

/* TRANS and XLATE (file, key, field, code), as TAFC PB201214 runs them
   (tests/tafc/trans-xlate.b): field -1 is the whole record and field 0 the
   key; the result has its marks lowered one level (field marks to value
   marks, value marks to subvalue marks, subvalue marks to text marks). For a missing record, or an empty field with C,
   the code decides: X gives '', C the key, V warns and gives ''. A key with
   value marks gives one result per key. "DICT name" reads the dictionary. */
const char *jbc_trans(const char *filename, const char *keys, const char *field,
                      const char *code, const char *file, int line, int column)
{
    const char *section = "", *name = filename;
    if (!strncmp(filename, "DICT ", 5)) {
        section = "DICT";
        name = filename + 5;
    }
    struct memory_file *f = named_file(section, name);
    if (!f) numeric_error(file, line, column, jbc_concat("TRANS cannot open file ", filename));
    struct decimal n;
    if (!parse_decimal(field, &n) || n.places)
        numeric_error(file, line, column, "TRANS requires an integer field number");
    int64_t position = integer(field, file, line, column);
    char action = *code ? *code : 'X';
    const char *out = "";
    char *items = split_array_items(keys, NULL);
    for (const char *key = items;;) {
        const char *end = key + strlen(key);
        int failed;
        const char *r = stored_value(f, key, &failed);
        const char *value = "";
        if (r && position == 0) {
            value = key;
        } else if (r) {
            char index[24];
            snprintf(index, sizeof index, "%" PRId64, position);
            value = position < 0 ? r : jbc_array(r, (const char *[]){index}, 1, NULL);
            char *lowered = strcpy(allocate(strlen(value)), value);
            for (char *c = lowered; *c; ++c)
                if ((unsigned char)*c >= 252 && (unsigned char)*c <= 254) --*c;
            value = lowered;
        }
        if ((!r || !*value) && action == 'C') {
            value = key;
        } else if (!r && action == 'V') {
            fprintf(stderr, "%s:%d:%d: warning: record %s is not on file %s\n", file, line, column,
                    key, filename);
        }
        out = jbc_concat(out, value);
        if (!keys[end - items]) break;
        out = jbc_concat(out, "\375");
        key = end + 1;
    }
    free(items);
    return out;
}

int jbc_read_record(const char *handle, const char *key, jbc_variable *out, jbc_variable *setting)
{
    struct memory_file *f = file_for(handle);
    if (!f) {
        assign_value(out, "");
        return not_a_file(setting);
    }
    int failed;
    const char *r = stored_value(f, key, &failed);
    assign_value(out, !r ? "" : f->disk ? r : copy_value(r));
    if (failed) return disk_failed(failed, setting);
    if (setting) assign_value(setting, r ? "" : "128");
    if (r) count_userstat(&record_read_count);
    return r ? file_result(0) : record_missing();
}

const char *jbc_recordlocked(const char *handle, const char *key)
{
    struct memory_file *f = file_for(handle);
    /* 3 for this process's FILELOCK, whatever the key (TAFC PB201214,
       observed 2026-12-03). */
    if (f && f->file_locked) return "3";
    struct record_lock *lock = f ? find_lock(f, key) : NULL;
    /* 1 for this process's READL lock and 2 for its READU lock, as the
       guide's table and TAFC PB201214 give them (tests/tafc/shared-locks.b). */
    if (lock) return lock->foreign ? "-2" : lock->shared ? "1" : "2";
#ifdef JBC_DISK_FILES
    /* Another process: -3 for its FILELOCK, -2 for its READU lock and -1
       for its READL lock (observed 2026-12-03). */
    if (f && f->disk && f->disk->type != 'U') {
        if (hashed_holder(f->disk, HASHED_FILE_LOCK) != F_UNLCK) return "-3";
        int held = hashed_holder(f->disk, hashed_key_lock(key, strlen(key)));
        if (held != F_UNLCK) return held == F_WRLCK ? "-2" : "-1";
    }
#endif
    return "0";
}

int jbc_release_lock(const char *handle, const char *key)
{
    if (key) {
        struct memory_file *f = file_for(handle);
        /* A variable that holds no file takes ON ERROR with STATUS() -1
           (TAFC PB201214, tests/tafc/sequential-status.b). */
        if (!f) return -1;
        release_locks(f, key, 0);
    } else {
        for (struct memory_file *f = files; f; f = f->next)
            release_locks(f, NULL, 0);
    }
    return 0;
}

static int lock_for_update(struct memory_file *f, const char *key, jbc_variable *setting,
                           int shared)
{
    if (!f) return not_a_file(setting);
    struct record_lock *lock = find_lock(f, key);
    if (lock && lock->foreign) {
        if (blocked_record_locks < SIZE_MAX) ++blocked_record_locks;
        if (setting) assign_value(setting, "-2");
        return JBC_LOCKED;
    }
    /* Another process can hold the record of a file on disk. A statement
       with LOCKED takes that arm, and one without waits (TAFC PB201214,
       observed 2026-12-03). A lock this process has needs no asking,
       unless READU follows READL. */
    if ((!lock || (lock->shared && !shared)) && !lock_record(f, key, shared, 0)) {
        if (blocked_record_locks < SIZE_MAX) ++blocked_record_locks;
        if (!jbc_lock_waits) {
            if (setting) assign_value(setting, "-2");
            return JBC_LOCKED;
        }
        fflush(stdout);
        lock_record(f, key, shared, 1);
    }
    if (!lock) {
        add_lock(f, key, 0);
        f->locks->shared = shared;
    } else if (!shared) {
        lock->shared = 0;
    }
    return 0;
}

static int read_locked(const char *handle, const char *key, jbc_variable *out, jbc_variable *setting,
                       int shared)
{
    struct memory_file *f = file_for(handle);
    if (!f) {
        assign_value(out, "");
        return not_a_file(setting);
    }
    int status = lock_for_update(f, key, setting, shared);
    if (status) return file_result(status);
    return jbc_read_record(handle, key, out, setting);
}

int jbc_readu(const char *handle, const char *key, jbc_variable *out, jbc_variable *setting)
{
    return read_locked(handle, key, out, setting, 0);
}

/* READL takes a shared lock, which only another process's READU blocks. */
int jbc_readl(const char *handle, const char *key, jbc_variable *out, jbc_variable *setting)
{
    return read_locked(handle, key, out, setting, 1);
}

int jbc_recordlocku(const char *handle, const char *key, jbc_variable *setting)
{
    struct memory_file *f = file_for(handle);
    if (!f) return not_a_file(setting);
    int status = lock_for_update(f, key, setting, 0);
    if (!status && setting) assign_value(setting, "");
    return file_result(status);
}

int jbc_matread(const char *handle, const char *key, jbc_variable *dest, int rank,
                const int *bounds, size_t storage_count, jbc_variable *setting, int update)
{
    /* A record that is not there leaves INMAT() as it was (TAFC PB201214,
       tests/tafc/group1-files.b). */
    struct memory_file *f = file_for(handle);
    if (!f) return not_a_file(setting);
    if (update) {
        int status = lock_for_update(f, key, setting, 0);
        if (status) return file_result(status);
    }
    int failed;
    const char *record = stored_value(f, key, &failed);
    if (failed) return disk_failed(failed, setting);
    if (!record) {
        if (setting) assign_value(setting, "128");
        return record_missing();
    }

    size_t total = matrix_elements(rank, bounds);
    const char *field = *record ? record : NULL;
    jbc_matrix_fill(dest, storage_count, "");
    /* Fields past the last element go into element 0 under prime and into
       the last element under jbase, as MATPARSE leaves them (TAFC PB201214,
       tests/tafc/file-io-t24.b). */
    for (size_t i = 0; i < total && field; ++i) {
        const char *value = take_field(&field, i + 1 == total && !jbc_emulation_prime ? 0 : 254);
        assign_value(&dest[matrix_element_offset(i, rank, bounds)], value);
    }
    if (field && jbc_emulation_prime) assign_value(&dest[0], strcpy(allocate(strlen(field)), field));
    size_t fields = *record ? 1 + occurrences(record, "\376") : 0;
    last_matrix_load = fields <= total ? fields : 0;
    if (setting) assign_value(setting, size_value(fields));
    count_userstat(&record_read_count);
    return file_result(0);
}

int jbc_read_field(const char *handle, const char *key, const char *field, jbc_variable *out,
                   jbc_variable *setting, int update, const char *file, int line, int column)
{
    struct decimal n;
    if (!parse_decimal(field, &n))
        numeric_error(file, line, column, update ? "READVU requires a numeric field number"
                                                 : "READV requires a numeric field number");
    struct memory_file *f = file_for(handle);
    if (!f) {
        assign_value(out, "");
        return not_a_file(setting);
    }
    if (update) {
        int status = lock_for_update(f, key, setting, update == 2); /* 2: READVL */
        if (status) return file_result(status);
    }
    int failed;
    const char *record = stored_value(f, key, &failed);
    if (failed) {
        assign_value(out, "");
        return disk_failed(failed, setting);
    }
    const char *value = "";
    if (record && n.sign == 0) value = key;
    if (record && n.sign > 0 && !n.places) {
        errno = 0;
        intmax_t index = strtoimax(field, NULL, 10);
        if (!errno && index <= INT64_MAX) {
            int64_t position = (int64_t)index;
            value = array_part(record, jbc_size(record), &position, 1, 0, NULL, 0);
        }
    }
    assign_value(out, value);
    if (setting) assign_value(setting, record ? "" : "128");
    if (record) count_userstat(&record_read_count);
    return record ? file_result(0) : record_missing();
}

static int write_record_status(const char *handle, const char *key, const char *value,
                               int64_t field, int keep_lock)
{
    struct memory_file *f = file_for(handle);
#ifdef JBC_UTF
    /* In a unit test, a write to a file the target never opened (its
       OPF stubbed) is lost (inferred: R19 tests pass whose targets write
       to such files, as LOG.WRITE does). */
    if (!f) return 0;
#endif
    if (!f) return -1;
    struct record_lock *lock = find_lock(f, key);
    if (lock && lock->foreign) return 32768;
#ifdef JBC_DISK_FILES
    if (f->disk) {
        if (field) {
            int failed;
            const char *current = stored_value(f, key, &failed);
            if (failed) return failed;
            if (!current) current = "";
            value = array_part(current, jbc_size(current), &field, 1, 0, value, 0);
        }
        int status = hashed_write(f->disk, key, value);
        if (status) return status;
        if (lock && !keep_lock) release_locks(f, key, 0);
        count_userstat(&record_write_count);
        return 0;
    }
#endif
    struct memory_record **link = record_link(f, key);
    struct memory_record *r = *link;
    if (field) {
        const char *current = r ? r->value : "";
        value = array_part(current, jbc_size(current), &field, 1, 0, value, 0);
    }
    if (!r) {
        r = calloc(1, sizeof *r);
        if (!r) fail("out of memory");
        r->key = record_text(key);
        if (f->serial == SIZE_MAX - 1) fail("file record counter overflow");
        r->serial = ++f->serial;
        *link = r;
    }
    char *copy = record_text(value);
    free_record_text(r->value);
    r->value = copy;
    if (lock && !keep_lock) release_locks(f, key, 0);
    count_userstat(&record_write_count);
    return 0;
}

int jbc_write_record(const char *handle, const char *key, const char *value,
                     jbc_variable *setting, int keep_lock)
{
    int status = write_record_status(handle, key, value, 0, keep_lock);
    if (status == -1) return !not_a_file(setting);
    if (status) return !disk_failed(status, setting);
    if (setting) assign_value(setting, "");
    return file_succeeded(0);
}

int jbc_write_field(const char *handle, const char *key, const char *field, const char *value,
                    jbc_variable *setting, int keep_lock, const char *file, int line, int column)
{
    struct decimal n;
    if (!parse_decimal(field, &n) || n.sign <= 0 || n.places)
        numeric_error(file, line, column, keep_lock ? "WRITEVU requires a positive integer field number"
                                                    : "WRITEV requires a positive integer field number");
    int64_t position = integer(field, file, line, column);
    int status = write_record_status(handle, key, value, position, keep_lock);
    if (status == -1) return !not_a_file(setting);
    if (status) return !disk_failed(status, setting);
    if (setting) assign_value(setting, "");
    return file_succeeded(0);
}

int jbc_matwrite(const char *handle, const char *key, const jbc_variable *src, int rank,
                 const int *bounds, jbc_variable *setting, int keep_lock, const char *name,
                 const char *file, int line, int column)
{
    /* As MATBUILD: element 0, which holds what MATREAD left over, goes
       after the rest under prime, and the field marks at the end are
       dropped (TAFC PB201214, tests/tafc/matread-excess.b,
       matrix-element-zero-cleared.b). */
    const char *record = matbuild(src, rank, bounds, NULL, NULL, "\376", name, 1, file, line, column);
    int status = write_record_status(handle, key, record, 0, keep_lock);
    if (status == -1) return not_a_file(setting);
    if (setting) {
        const char *result = status == 128 ? "128" : "32768";
        assign_value(setting, status ? result : jbc_dcount(record, "\376"));
    }
    return file_result(status);
}

const char *jbc_char(const char *value, const char *file, int line, int column)
{
    struct decimal n;
    /* CHAR('') is byte 0 (TAFC PB201214, tests/tafc/literals-and-trim.b). */
    /* '' is byte 0, and so is text, which TAFC PB201214 reads as a stale
       number: CHAR(' ') is byte 0 (tests/tafc/no-stops.b). */
    (void)file, (void)line, (void)column;
    if (!*value || !parse_decimal(trim_blanks(value), &n)) parse_decimal("0", &n);
    /* The integer part modulo 256, as TAFC PB201214 gives it: CHAR(300) is
       ',' and CHAR(-1) is byte 255 (tests/tafc/char-bytes.b), after
       rounding to the PRECISION (tests/tafc/precision-integers.b). */
    limit_places(&n, jbc_precision < 0 ? 4 : jbc_precision);
    unsigned int code = 0;
    for (size_t i = 0; i < n.digits; ++i)
        code = (code * 10 + (unsigned int)(n.whole[i] - '0')) % 256;
    if (n.sign < 0) code = (256 - code) % 256;
    /* Past 64 bits the number is the most negative integer, byte 0
       (tests/tafc/no-stops.b). */
    if (n.digits > 18 && integer(trim_blanks(value), file, line, column) == INT64_MIN) code = 0;
    char *out = allocate(1);
    ((unsigned char *)out)[0] = (unsigned char)code;
    return finish_bytes(out, 1);
}

const char *jbc_seq(const char *value)
{
    return size_value((unsigned char)*value);
}

/* An integer from a number, truncated. '' is 0, as TAFC PB201214 takes an
   empty substring start or length and an empty INS position
   (tests/tafc/empty-positions.b). */
static int64_t truncated(const char *value, const char *file, int line, int column)
{
    struct decimal n;
    if (!*value) return 0;
    /* Read as arithmetic reads an operand: prime skips blanks around it,
       and text warns and is 0, so SPACE('abc') is '' and STR('a', ' 2 ')
       aa (TAFC PB201214, tests/tafc/functions-t24.b). */
    value = numeric_operand(value, file, line, column);
    if (!parse_decimal(value, &n)) return 0;
    /* Nineteen digits and more are read exactly, up to the 64-bit range. */
    if (n.digits > 18) return integer(value, file, line, column);
    position_rounding(value, &n);
    return whole_number(n);
}

void jbc_exit(const char *value, const char *file, int line, int column)
{
    int64_t status = truncated(value, file, line, column);
    if (status < INT_MIN || status > INT_MAX)
        numeric_error(file, line, column, "EXIT status out of range");
    jbc_run_exit_callbacks();
#ifdef JBC_REPORT
    finish_reports();
#endif
    exit((int)status);
}

/* The jBASE error messages jbcc knows, as TAFC PB201214 prints them
   (tests/tafc/group1-functions.b): 202 is known and prints nothing. NULL
   for any other. */
static const char *known_error_text(const char *id, const char *argument)
{
    if (!strcmp(id, "200")) return " ** Error [ 200 ] ** \nWhat is the file name ??\n";
    if (!strcmp(id, "201"))
        return jbc_concat(jbc_concat(" ** Error [ 201 ] ** \nUnable to open file ", argument), "\n");
    if (!strcmp(id, "202")) return "";
    if (!strcmp(id, "203")) return " ** Error [ 203 ] ** \nWhat is the record name ??\n";
    return NULL;
}

/* STOP and ABORT end with status 0. With a message, TAFC PB201214 prints a
   message it knows as PRINTERR does and ends with its number less 150
   (201 gives 51), and reports any other on stderr as not found
   (tests/tafc/group1-functions.b). */
void jbc_stop(int aborting, const char *const *args, size_t count)
{
    if (!aborting) jbc_run_exit_callbacks();
#ifdef JBC_REPORT
    if (!aborting) finish_reports();
#endif
    int status = EXIT_SUCCESS;
    if (count) {
        const char *text = known_error_text(args[0], count > 1 ? args[1] : "");
        if (text) {
            fputs(text, stdout);
            status = atoi(args[0]) - 150;
        } else {
            fflush(stdout);
            fprintf(stderr, "!!! Error message %s not found !!!\n", args[0]);
        }
    }
    jbc_terminate(status);
}

const char *jbc_update_array(const char *source, const char *value, const char **indices,
                             int count, int inserting, const char *file, int line, int column)
{
    int64_t index[3];
    int appended = 0;
    int64_t raw[3];
    for (int i = 0; i < count; ++i) {
        raw[i] = truncated(indices[i], file, line, column);
        /* Past 64 bits a position is 0, either sign (TAFC PB201214,
           tests/tafc/replace-positions.b). */
        if (raw[i] == INT64_MIN || raw[i] == INT64_MAX) raw[i] = 0;
        if (raw[i] < -1) raw[i] = -1;
    }
    if (inserting) {
        /* INSERT into '' at field -1 is the value alone; <0,0,s> is
           <1,1,s> for s not 0; and past the last field <f,0,s> pads
           subvalues as REPLACE does (TAFC PB201214,
           tests/tafc/replace-positions.b). */
        if (!jbc_size(source) && raw[0] == -1) return value;
        if (count == 3 && raw[0] == 0 && raw[1] == 0 && raw[2] != 0) raw[0] = raw[1] = 1;
        if (count == 3 && raw[0] != 0 && raw[1] == 0 && raw[2] >= 2) {
            size_t len = jbc_size(source);
            int64_t fields = len ? 1 : 0;
            for (size_t i = 0; i < len; ++i) fields += (unsigned char)source[i] == 254;
            /* Field -1 is a new field after the last. */
            int64_t at[3] = {raw[0] < 0 ? fields + 1 : raw[0], 0, raw[2]};
            if (at[0] > fields) return special_update(source, at, count, value);
        }
    } else if (raw[0] >= 0) {
        const char *special = special_update(source, raw, count, value);
        if (special) return special;
    }
    for (int i = 0; i < count; ++i) {
        index[i] = raw[i];
        if (index[i] < 0) {
            index[i] = appended ? 1 : -1;
            appended = 1;
        }
    }
    /* INSERT and INS take a 0 after the field as the end of the position:
       INSERT(R, 1, 0, 1; v) inserts a field; REPLACE takes it as 1 (TAFC
       PB201214, tests/tafc/zero-positions.b). */
    if (inserting)
        for (int i = 1; i < count; ++i)
            if (!index[i]) count = i;
    while (count > 1 && index[count - 1] == 0) --count;
    for (int i = 0; i < count; ++i) {
        if (!index[i]) index[i] = 1;
    }
    return array_part(source, jbc_size(source), index, count, 0, value, inserting);
}

void jbc_ins(jbc_variable *slot, const char *value, const char **indices, int count,
             const char *file, int line, int column)
{
    const char *source = slot->value ? slot->value : "";
    /* INS before field 0 of '' keeps the empty field after the value:
       INS 'x' BEFORE A<0> gives x and a field mark, A<1> gives x (TAFC
       PB201214, tests/tafc/dynamic-array-edits.b). */
    int last = count;
    while (last > 1 && !truncated(indices[last - 1], file, line, column)) --last;
    if (!jbc_size(source) && last == 1 && !truncated(indices[0], file, line, column)) {
        assign_value(slot, jbc_concat(value, "\376"));
        return;
    }
    assign_value(slot, jbc_update_array(source, value, indices, count, 1, file, line, column));
}

const char *jbc_index(const char *text, const char *needle, const char *occurrence,
                      const char *file, int line, int column)
{
    size_t width = jbc_size(needle), length = jbc_size(text);
    /* An empty needle is found at position 1, whatever the occurrence:
       INDEX(X, '', -1) is 1 (TAFC PB201214, tests/tafc/search-edges.b,
       index-empty.b). */
    if (!width) return "1";
    int64_t remaining = truncated(occurrence, file, line, column);
    if (remaining < 1) return "0";
    const char *cursor = text, *end = text + length;
    while ((cursor = find_bytes(cursor, (size_t)(end - cursor), needle, width)) != NULL) {
        if (--remaining == 0) return size_value((size_t)(cursor - text) + 1);
        cursor += width;
    }
    return "0";
}

const char *jbc_int(const char *value, const char *file, int line, int column)
{
    (void)file, (void)line, (void)column;
    if (!jbc_size(value)) return "0"; /* INT(CHAR(0)) is '' */
    /* INT keeps the text's leading sign and digits as written (TAFC
       PB201214, tests/tafc/int-text.b and int-as-written.b): INT('+3.7')
       is +3, INT('007') 007, INT('12abc') 12, INT('.5') and INT('abc') '',
       and a 20-digit number comes back as written. It truncates the
       number, so under PRECISION 0 INT(1.5) is still 1
       (tests/tafc/precision-integers.b). A number written as jbcc writes
       one is truncated as a number: INT(-0.4) is 0, where INT('-0.0') is
       -0. */
    size_t n = *value == '+' || *value == '-';
    while (value[n] >= '0' && value[n] <= '9') ++n;
    if (n == 2 && value[0] == '-' && value[1] == '0' && value[2] == '.') {
        size_t end = 3;
        while (value[end] >= '0' && value[end] <= '9') ++end;
        if (end > 3 && !value[end] && value[end - 1] != '0') return "0";
    }
    char *out = allocate(n);
    memcpy(out, value, n);
    return finish_bytes(out, n);
}

static uint32_t decimal_word(const char *value, const char *message,
                             const char *file, int line, int column)
{
    struct decimal n;
    (void)message, (void)file, (void)line, (void)column;
    /* '' is 0; TAFC PB201214 gives other text a value jbcc does not model. */
    if (!parse_decimal(value, &n)) return 0;
    uint32_t bits = 0;
    for (size_t i = 0; i < n.digits; ++i)
        bits = (uint32_t)(UINT64_C(10) * bits + (unsigned)(n.whole[i] - '0'));
    return n.sign < 0 ? (uint32_t)(0u - bits) : bits;
}

/* The bit functions' operand as TAFC PB201214 takes it (tests/tafc/
   bit-unsigned.b): the integer part's low 32 bits; an empty or nonnumeric
   operand is 0, as is a value outside the signed 64-bit range. */
static uint32_t bit_operand(const char *value)
{
    struct decimal n;
    if (!parse_decimal(value, &n) || n.digits > 19) return 0;
    uint64_t magnitude = 0;
    for (size_t i = 0; i < n.digits; ++i)
        magnitude = UINT64_C(10) * magnitude + (unsigned)(n.whole[i] - '0');
    if (magnitude > (uint64_t)INT64_MAX + (n.sign < 0)) return 0;
    return (uint32_t)(n.sign < 0 ? 0u - magnitude : magnitude);
}

static const char *signed_word_value(uint32_t bits)
{
    int64_t result = bits <= INT32_MAX ? (int64_t)bits : (int64_t)bits - (INT64_C(1) << 32);
    char *out = allocate(11);
    snprintf(out, 12, "%" PRId64, result);
    return out;
}

static const char *unsigned_word_value(uint32_t bits)
{
    char *out = allocate(10);
    snprintf(out, 11, "%" PRIu32, bits);
    return out;
}

/* BITAND, BITOR, BITXOR and BITNOT return unsigned 32-bit values. */
const char *jbc_bitxor(const char *left, const char *right, const char *file, int line, int column)
{
    (void)file, (void)line, (void)column;
    return unsigned_word_value(bit_operand(left) ^ bit_operand(right));
}

const char *jbc_bitand(const char *left, const char *right, const char *file, int line, int column)
{
    (void)file, (void)line, (void)column;
    return unsigned_word_value(bit_operand(left) & bit_operand(right));
}

const char *jbc_bitnot(const char *value, const char *file, int line, int column)
{
    (void)file, (void)line, (void)column;
    return unsigned_word_value(~bit_operand(value));
}

const char *jbc_bitor(const char *left, const char *right, const char *file, int line, int column)
{
    (void)file, (void)line, (void)column;
    return unsigned_word_value(bit_operand(left) | bit_operand(right));
}

const char *jbc_dtx(const char *value, const char *file, int line, int column)
{
    uint32_t bits = decimal_word(value, "DTX requires a numeric operand", file, line, column);
    /* A number whose double is past the signed 64-bit range is 0 in TAFC
       PB201214: DTX('9223372036854775806') is 0, as its double is 2^63
       (tests/tafc/snippet-sweep-functions.b). */
    struct decimal n;
    if (parse_decimal(value, &n) && n.digits > 18) {
        double number = strtod(value, NULL);
        if (!(number >= -9223372036854775808.0 && number < 9223372036854775808.0)) bits = 0;
        else if (n.sign < 0 && number == -9223372036854775808.0) bits = 0;
    }
    char *out = allocate(8);
    snprintf(out, 9, "%" PRIX32, bits);
    return out;
}

const char *jbc_xtd(const char *value)
{
    /* The leading hexadecimal number as C reads it, sign and all, in 32
       bits: +3 is 3, -2.5 is -2, and past the range -1 (TAFC PB201214,
       tests/tafc/fuzz-batch-1.b). */
    unsigned long long digits = strtoull(value, NULL, 16);
    return signed_word_value((uint32_t)digits);
}

const char *jbc_str(const char *text, const char *count, const char *file, int line, int column)
{
    int64_t repetitions = truncated(count, file, line, column);
    size_t width = jbc_size(text);
    if (repetitions <= 0 || !width) return "";
    if (repetitions == 1) return text;
    if ((uint64_t)repetitions > (SIZE_MAX - sizeof(struct jbc_buffer) - 1) / width)
        numeric_error(file, line, column, "STR result too large");
    size_t bytes = width * (size_t)repetitions;
    char *out = allocate(bytes);
    for (size_t offset = 0; offset < bytes; offset += width)
        memcpy(out + offset, text, width);
    return finish_bytes(out, bytes);
}

static size_t space_count(const char *value, const char *file, int line, int column,
                          const char *size_error)
{
    int64_t n = truncated(value, file, line, column);
    if (n <= 0) return 0;
    if ((uint64_t)n > SIZE_MAX - sizeof(struct jbc_buffer) - 1)
        numeric_error(file, line, column, size_error);
    return (size_t)n;
}

const char *jbc_space(const char *value, const char *file, int line, int column)
{
    size_t count = space_count(value, file, line, column, "SPACE result too large");
    if (!count) return "";
    char *out = allocate(count);
    memset(out, ' ', count);
    out[count] = '\0';
    return out;
}

/* Size every element before allocating the result, then fill it in place. */
static size_t fill_space_array(const char *source, const char *items, char *out,
                               const char *file, int line, int column)
{
    const size_t limit = SIZE_MAX - sizeof(struct jbc_buffer) - 1;
    size_t used = 0;
    for (const char *item = items;;) {
        /* An empty element stays empty, and TAFC PB201214 holds a count in
           32 bits, so 9223372036854775807 is -1 and gives no spaces. */
        int32_t wanted = (int32_t)(uint32_t)(uint64_t)index_value(item);
        size_t count = *item && wanted > 0
            ? space_count(item, file, line, column, "SPACES result too large") : 0;
        const char *end = item + strlen(item);
        char mark = source[end - items];
        size_t bytes = count + (mark != '\0');
        if (bytes > limit - used) numeric_error(file, line, column, "SPACES result too large");
        if (out) {
            memset(out + used, ' ', count);
            out[used + count] = mark;
        }
        used += bytes;
        if (!mark) return used;
        item = end + 1;
    }
}

const char *jbc_spaces(const char *source, const char *file, int line, int column)
{
    char *items = split_array_items(source, NULL);
    size_t length = fill_space_array(source, items, NULL, file, line, column);
    char *out = allocate(length);
    fill_space_array(source, items, out, file, line, column);
    free(items);
    return out;
}

static size_t substring_range(size_t n, int64_t start, int64_t count, size_t *offset)
{
    *offset = 0;
    if (start > 0) *offset = (uint64_t)(start - 1) > n ? n : (size_t)(start - 1);
    if (start < 0 && start >= -(int64_t)n) *offset = n - (size_t)(-start);
    size_t available = n - *offset;
    return count <= 0 ? 0 : (uint64_t)count > available ? available : (size_t)count;
}

const char *jbc_substrings(const char *source, const char *start, const char *length,
                           const char *file, int line, int column)
{
    int64_t first = truncated(start, file, line, column);
    int64_t count = truncated(length, file, line, column);
    char *out = allocate(strlen(source));
    char *write = out;
    for (;;) {
        size_t bytes = strcspn(source, "\376\375\374");
        size_t offset;
        size_t take = substring_range(bytes, first, count, &offset);
        memcpy(write, source + offset, take);
        write += take;
        source += bytes;
        *write++ = *source;
        if (!*source) return out;
        ++source;
    }
}

const char *jbc_substring(const char *text, const char *start, const char *length,
                          const char *file, int line, int column, const char *replacement)
{
    int64_t first = start ? truncated(start, file, line, column) : 0;
    int64_t count = truncated(length, file, line, column);
    if (!start && !replacement && count <= 0) return "";
    size_t n = jbc_size(text);
    size_t offset, take;
    if (start) {
        take = substring_range(n, first, count, &offset);
    } else {
        take = count <= 0 ? 0 : (uint64_t)count > n ? n : (size_t)count;
        offset = n - take;
    }
    /* TAFC PB201214 (tests/tafc/substrings-t24.b): a negative length runs
       to the end, X[2,-1] of abcdef is bcdef. Assigning, a start of 0
       inserts at the front, and a start past the end pads with blanks:
       T[10,2] = 'XY' gives abcdef followed by three blanks and XY. */
    size_t pad = 0;
    if (start && count < 0) take = n - offset;
    /* Read, a length of -k stops k - 1 characters short of the end:
       ABCDEFGH[3,-2] is CDEFG (tests/tafc/substring-lengths.b). */
    if (start && count < -1 && !replacement) {
        uint64_t short_by = (uint64_t)(-(count + 1));
        take = short_by >= take ? 0 : take - (size_t)short_by;
    }
    if (start && replacement && first == 0) take = 0;
    if (start && replacement && first > 0 && (uint64_t)(first - 1) > n) {
        if ((uint64_t)(first - 1) - n > SIZE_MAX / 2) fail("substring result too large");
        pad = (size_t)(first - 1) - n;
    }
    if (!replacement) {
        char *out = allocate(take);
        memcpy(out, text + offset, take);
        return finish_bytes(out, take);
    }
    size_t added = jbc_size(replacement);
    if (added > SIZE_MAX - (n - take) - pad) fail("substring result too large");
    char *out = allocate(n - take + pad + added);
    memcpy(out, text, offset);
    memset(out + offset, ' ', pad);
    memcpy(out + offset + pad, replacement, added);
    memcpy(out + offset + pad + added, text + offset + take, n - offset - take);
    return finish_bytes(out, n - take + pad + added);
}

const char *jbc_left(const char *text, const char *length, const char *file, int line, int column)
{
    /* A negative length is '' here, where X[1,-1] runs to the end
       (TAFC PB201214, tests/snippets/left-right.b). */
    if (truncated(length, file, line, column) < 0) return "";
    return jbc_substring(text, "1", length, file, line, column, NULL);
}

const char *jbc_right(const char *text, const char *length, const char *file, int line, int column)
{
    return jbc_substring(text, NULL, length, file, line, column, NULL);
}

#ifdef JBC_MATH
/* The reference compiles FSUB to its floating-point routine, unlike "-".
   The guide's example, 2.54 - 5.703358 at PRECISION 7, prints -3.163358,
   so the double result is rounded to the precision. */
static const char *significant_value(long double value, const char *name, const char *file,
                                     int line, int column);

const char *jbc_fsub(const char *left, const char *right, const char *file, int line, int column)
{
    struct decimal n;
    if (!parse_decimal(left, &n) || !parse_decimal(right, &n) || !*left || !*right)
        numeric_error(file, line, column, "FSUB requires numeric operands");
    long double value = (long double)strtod(left, NULL) - (long double)strtod(right, NULL);
    return significant_value(value, "FSUB", file, line, column);
}

/* TAFC PB201214 computes LN, EXP, SQRT, PWR and ASIN in double precision
   and goes on past a result that is not a number: it prints an infinity
   as 0.0inf and a NaN as 0.0nan (tests/tafc/math-domains.b). Text is 0. */
static const char *float_result(long double value)
{
    if (isnan(value)) return "0.0nan";
    if (isinf(value)) return "0.0inf";
    return format_decimal(value);
}

/* A number rounded at the PRECISION, as TAFC PB201214 reads the operands of
   SQRT, LN, EXP, the trigonometric functions and PWR: SQRT('0.00004') is 0
   and PWR('2.00005', 2) 4.0004 under the default precision
   (tests/tafc/math-operands.b). */
static const char *at_precision(const char *text)
{
    struct decimal n;
    /* A floating-point value is read whole: SQRT(SADD('x', '0.000001'))
       is 0.001. */
    if (is_floating(text) || !parse_decimal(text, &n)) return text;
    limit_places(&n, jbc_precision < 0 ? 4 : jbc_precision);
    return fmt_decimal(n, n.places);
}

static long double math_operand(const char *text)
{
    struct decimal n;
    const char *number = trim_blanks(text);
    if (!parse_decimal(number, &n)) return 0;
    return (long double)strtod(is_floating(text) ? number : at_precision(number), NULL);
}

const char *jbc_ln(const char *text, const char *file, int line, int column)
{
    (void)file, (void)line, (void)column;
    return float_result(logl(math_operand(text)));
}

const char *jbc_exp(const char *text, const char *file, int line, int column)
{
    (void)file, (void)line, (void)column;
    return float_result(expl(math_operand(text)));
}

const char *jbc_sqrt(const char *text, const char *file, int line, int column)
{
    (void)file, (void)line, (void)column;
    long double value = math_operand(text);
    /* A negative operand gives 0, not a NaN. */
    return value <= 0 ? "0" : float_result(sqrtl(value));
}

const char *jbc_pwr(const char *left, const char *right, const char *file, int line, int column)
{
    /* Operands as the other arithmetic reads them: '' ** 2 is 0 and
       2 ** '' is 1 (tests/tafc/rare-operators.b). */
    left = at_precision(numeric_operand(left, file, line, column));
    right = at_precision(numeric_operand(right, file, line, column));
    struct decimal base, exponent;
    if (!parse_decimal(left, &base) || !parse_decimal(right, &exponent))
        numeric_error(file, line, column, "PWR requires numeric operands");
    /* TAFC PB201214 gives NaN, as C does (tests/tafc/data-stack.b). */
    if (base.sign < 0 && exponent.places) {
        long double whole = strtold(right, NULL);
        if (whole != floorl(whole)) return "0.0nan";
    }
    if (!base.sign && exponent.sign < 0) return "0.0inf";

    long double x = strtod(left, NULL), y = strtod(right, NULL);
    long double result = powl(fabsl(x), y);
    if (!isfinite(result)) return float_result(result);
    /* The decimal text retains the parity of integer exponents too large
       to be represented exactly by the host floating-point type. */
    if (base.sign < 0 && exponent.digits && (exponent.whole[exponent.digits - 1] - '0') % 2)
        result = -result;
    return format_decimal(result);
}

static long double radians(const char *s, const char *file, int line, int column)
{
    struct decimal n;
    long double degrees = strtold(s, NULL);
    if (!parse_decimal(s, &n) || !isfinite(degrees))
        numeric_error(file, line, column, "expected an angle in degrees");
    return fmodl(degrees, 360.0L) * (3.14159265358979323846L / 180.0L);
}

const char *jbc_sin(const char *s, const char *file, int line, int column)
{
    return format_decimal(sinl(radians(s, file, line, column)));
}

const char *jbc_cos(const char *s, const char *file, int line, int column)
{
    return format_decimal(cosl(radians(s, file, line, column)));
}
#endif

/* PASSDATA and RTNDATA between jbcc programs, as TAFC PB201214 passes them
   (tests/tafc/execute-passdata.b): EXECUTE names two files in the child's
   environment. COLLECTDATA reads the first, as often as asked, and gives ''
   without one; RTNDATA replaces the second and is discarded without one.
   A nested EXECUTE passes neither unless it has the clause. */
#define PASSDATA_VARIABLE "JBCC_PASSDATA"
#define RTNDATA_VARIABLE "JBCC_RTNDATA"

#ifdef __wasi__
/* Without EXECUTE in the browser, nothing passes data in or takes it back. */
const char *jbc_collectdata(void)
{
    return "";
}

void jbc_rtndata(const char *value)
{
    (void)value;
}
#else
static const char *read_whole_file(const char *path)
{
    FILE *stream = path && *path ? fopen(path, "rb") : NULL;
    if (!stream) return "";
    char *bytes = NULL;
    size_t length = 0, capacity = 0;
    int ch;
    while ((ch = getc(stream)) != EOF) {
        if (length + 1 >= capacity) {
            size_t larger = capacity ? 2 * capacity : 64;
            char *grown = allocate(larger);
            if (length) memcpy(grown, bytes, length);
            bytes = grown;
            capacity = larger;
        }
        bytes[length++] = (char)ch;
    }
    fclose(stream);
    if (!bytes) return "";
    /* Grown buffers are allocations of their own; copy into one sized buffer. */
    char *out = allocate(length);
    memcpy(out, bytes, length);
    return finish_bytes(out, length);
}

const char *jbc_collectdata(void)
{
    return read_whole_file(getenv(PASSDATA_VARIABLE));
}

void jbc_rtndata(const char *value)
{
    const char *path = getenv(RTNDATA_VARIABLE);
    FILE *stream = path && *path ? fopen(path, "wb") : NULL;
    if (!stream) return;
    fwrite(value, 1, jbc_size(value), stream);
    fclose(stream);
}
#endif

#ifdef JBC_EXECUTE
#include <fcntl.h>
#include <sys/wait.h>
#include <unistd.h>

static int command_exit_code(int status)
{
    return WIFSIGNALED(status) ? 128 + WTERMSIG(status) : WEXITSTATUS(status);
}

/* All of a command's output, byte 0 included, with each LF a field mark. */
static const char *read_command_output(FILE *stream, const char **result)
{
    char *bytes = NULL;
    size_t length = 0, capacity = 0;
    char block[4096];
    size_t count;
    while ((count = fread(block, 1, sizeof block, stream)) > 0) {
        if (count > SIZE_MAX - sizeof(struct jbc_buffer) - 1 - length) {
            free(bytes);
            return "command output is too large";
        }
        if (length + count > capacity) {
            size_t grown = 2 * (length + count);
            char *larger = realloc(bytes, grown);
            if (!larger) {
                free(bytes);
                return "cannot read command output";
            }
            bytes = larger;
            capacity = grown;
        }
        memcpy(bytes + length, block, count);
        length += count;
    }
    if (ferror(stream)) {
        free(bytes);
        return "cannot read command output";
    }
    char *out = allocate(length);
    for (size_t i = 0; i < length; ++i) out[i] = bytes[i] == '\n' ? (char)254 : bytes[i];
    free(bytes);
    *result = finish_bytes(out, length);
    return NULL;
}

static void redirect_command_fd(int fd, int target)
{
    if (fd == target) {
        if (fcntl(fd, F_SETFD, 0) == -1) _exit(127);
    } else {
        if (dup2(fd, target) == -1) _exit(127);
        close(fd);
    }
}

static FILE *command_input(void)
{
    FILE *stream = tmpfile();
    if (!stream) return NULL;
    for (const struct input_chunk *chunk = input_data; chunk; chunk = chunk->next) {
        size_t length = chunk->length - chunk->offset;
        if (fwrite(chunk->bytes + chunk->offset, 1, length, stream) != length) {
            fclose(stream);
            return NULL;
        }
    }
    if (!fseek(stream, 0, SEEK_SET)) return stream;
    fclose(stream);
    return NULL;
}

/* A file for PASSDATA or RTNDATA in the temporary directory. */
static char *exchange_file(const char *data, const char *file, int line, int column)
{
    const char *directory = getenv("TMPDIR");
    if (!directory || !*directory) directory = "/tmp";
    size_t length = strlen(directory) + sizeof "/jbcc-data-XXXXXX";
    char *path = allocate(length);
    snprintf(path, length + 1, "%s/jbcc-data-XXXXXX", directory);
    int fd = mkstemp(path);
    if (fd == -1) numeric_error(file, line, column, "cannot create EXECUTE data file");
    size_t size = jbc_size(data);
    while (size) {
        ssize_t written = write(fd, data, size);
        if (written <= 0) {
            close(fd);
            unlink(path);
            numeric_error(file, line, column, "cannot write EXECUTE data file");
        }
        data += written;
        size -= (size_t)written;
    }
    close(fd);
    return path;
}

void jbc_execute(const char *command, jbc_variable *capture, jbc_variable *returning,
                 jbc_variable *return_list, const char *passlist, const char *passdata,
                 jbc_variable *rtndata, const char *file, int line, int column)
{
    if ((unsigned char)command[0] == 255) {
        if (command[1] != 's')
            numeric_error(file, line, column, "unsupported EXECUTE shell selector");
        command += 2;
    }
    /* A command of nothing but blanks, or with an empty first field, ends
       the program: TAFC PB201214 writes PERFORM_NULL to standard error and
       exits with status 7 (tests/tafc/execute-null.b). */
    if (!command[strspn(command, " \t")] || (unsigned char)command[strspn(command, " \t")] == 254) {
        const char *source = strrchr(file, '/');
        fflush(stdout);
        fprintf(stderr,
                " ** Error [ PERFORM_NULL ] **\n"
                "Attempt to PERFORM a NULL command line , Line %5d , Source %s\n",
                line, source ? source + 1 : file);
        jbc_terminate(7);
    }
    if (strchr(command, 254))
        numeric_error(file, line, column, "field-mark-separated EXECUTE commands are unsupported");
    if (fflush(stdout) == EOF || fflush(stderr) == EOF)
        numeric_error(file, line, column, "cannot flush output before EXECUTE");
#ifdef JBC_DISK_FILES
    /* CREATE-FILE, CLEAR-FILE and DELETE-FILE are jbcc's own: no jBASE is
       there to run them. */
    struct hashed_bytes created[2] = {{0}, {0}};
    int created_status = hashed_create_file(command, created);
    if (created_status < 0) created_status = file_command(command, created);
    if (created_status >= 0) {
        if (!capture) {
            fwrite(created[0].data, 1, created[0].length, stdout);
            fflush(stdout);
        } else {
            /* Each LF a field mark, without the last one. */
            for (size_t i = 0; i < created[0].length; ++i)
                if (created[0].data[i] == '\n') created[0].data[i] = 254;
            if (created[0].length) --created[0].length;
        }
        const char *printed = hashed_value(&created[0]), *codes = hashed_value(&created[1]);
        if (capture) assign_value(capture, printed);
        if (returning) assign_value(returning, codes);
        if (return_list && return_list != &select_lists[0]) assign_value(return_list, "");
        last_command_code = created_status;
        count_userstat(&command_count);
        return;
    }
#endif
    const char *passdata_path = passdata ? exchange_file(passdata, file, line, column) : NULL;
    const char *rtndata_path = rtndata ? exchange_file("", file, line, column) : NULL;
    const char *passlist_path =
        exchange_file(passlist ? passlist : remaining_default_list(), file, line, column);
    const char *rtnlist_path = exchange_file("", file, line, column);

    /* Spool stdin to let a child read any amount or exit without reading. */
    FILE *input = input_data ? command_input() : NULL;
    if (input_data && !input) numeric_error(file, line, column, "cannot prepare queued command input");
    int input_fd = input ? fileno(input) : -1;
    int output_pipe[2];
    FILE *output = NULL;
    if (capture) {
        if (pipe(output_pipe) == -1 || !(output = fdopen(output_pipe[0], "r")))
            numeric_error(file, line, column, "cannot open command output pipe");
    }
    /* Spool stderr so the child can write either stream without blocking on the other. */
    FILE *errors = returning ? tmpfile() : NULL;
    if (returning && !errors) numeric_error(file, line, column, "cannot open command error file");
    int error_fd = errors ? fileno(errors) : -1;
    pid_t child = fork();
    if (child == -1) numeric_error(file, line, column, "cannot start command");
    if (!child) {
        if (input_fd != -1) redirect_command_fd(input_fd, STDIN_FILENO);
        if (capture) {
            close(output_pipe[0]);
            redirect_command_fd(output_pipe[1], STDOUT_FILENO);
        }
        if (returning) redirect_command_fd(error_fd, STDERR_FILENO);
        if (passdata_path) setenv(PASSDATA_VARIABLE, passdata_path, 1);
        else unsetenv(PASSDATA_VARIABLE);
        if (rtndata_path) setenv(RTNDATA_VARIABLE, rtndata_path, 1);
        else unsetenv(RTNDATA_VARIABLE);
        setenv(PASSLIST_VARIABLE, passlist_path, 1);
        setenv(RTNLIST_VARIABLE, rtnlist_path, 1);
        execl("/bin/sh", "sh", "-c", command, (char *)NULL);
        _exit(127);
    }
    if (input) {
        fclose(input);
        jbc_cleardata();
    }

    const char *captured = "", *messages = "", *error = NULL;
    if (capture) {
        close(output_pipe[1]);
        error = read_command_output(output, &captured);
        fclose(output);
        /* One final newline is dropped, as TAFC PB201214 does
           (tests/tafc/execute-capturing.b). */
        size_t length = jbc_size(captured);
        if (length && (unsigned char)captured[length - 1] == 254) {
            char *trimmed = allocate(length - 1);
            memcpy(trimmed, captured, length - 1);
            captured = finish_bytes(trimmed, length - 1);
        }
    }
    int status;
    pid_t waited;
    do { waited = waitpid(child, &status, 0); } while (waited == -1 && errno == EINTR);
    if (waited == -1) error = "cannot wait for command";
    if (errors) {
        if (!error && fseek(errors, 0, SEEK_SET)) error = "cannot rewind command error file";
        if (!error) error = read_command_output(errors, &messages);
        fclose(errors);
    }
    if (passdata_path) unlink(passdata_path);
    unlink(passlist_path);
    if (!error) {
        /* A jbcc child leaves its default list to the caller; another
           command leaves the caller's list as it was. */
        const char *keys = read_whole_file(rtnlist_path);
        size_t bytes = jbc_size(keys);
        if (bytes && *keys == 'L') {
            char *list = allocate(bytes - 1);
            memcpy(list, keys + 1, bytes - 1);
            set_array_list(&select_lists[0], finish_bytes(list, bytes - 1), bytes > 1);
        }
        /* TAFC PB201214 gives the RTNLIST variable '' (tests/tafc/
           execute-passlist.b). */
        if (return_list && return_list != &select_lists[0]) assign_value(return_list, "");
    }
    unlink(rtnlist_path);
    if (rtndata_path) {
        if (!error) assign_value(rtndata, read_whole_file(rtndata_path));
        unlink(rtndata_path);
    }
    if (error) numeric_error(file, line, column, error);
    last_command_code = command_exit_code(status);
    if (capture) assign_value(capture, captured);
    if (returning) {
        const char *value = jbc_system_return_code();
        if (jbc_size(messages)) value = jbc_concat(value, jbc_concat("\376", messages));
        assign_value(returning, value);
    }
    count_userstat(&command_count);
}

/* CHAIN and ENTER run a command and do not return: the program ends with
   the command's exit status (guide, CHAIN and ENTER). The (I option, which
   passes COMMON to a jBC program, is dropped; separately built jbcc
   programs share no COMMON. */
void jbc_chain(const char *command, const char *file, int line, int column)
{
    size_t length = strlen(command);
    char *text = strcpy(allocate(length), command);
    char *option = strrchr(text, '(');
    if (option && (option[1] == 'I' || option[1] == 'i') && !option[2]) {
        while (option > text && option[-1] == ' ') --option;
        *option = '\0';
    }
    jbc_execute(text, NULL, NULL, NULL, NULL, NULL, NULL, file, line, column);
    fflush(stdout);
    jbc_terminate(last_command_code > 255 ? 255 : (int)last_command_code);
}
#endif

#ifdef JBC_SLEEP
static void pause_for(struct timespec delay, const char *failure, const char *file, int line, int column)
{
    /* What was printed shows before the pause, as TAFC PB201214 writes it. */
    fflush(stdout);
    while (delay.tv_sec || delay.tv_nsec) {
        struct timespec remaining;
        if (nanosleep(&delay, &remaining) == 0) break;
        if (errno != EINTR) numeric_error(file, line, column, failure);
        delay = remaining;
    }
}

void jbc_sleep(const char *duration, const char *file, int line, int column)
{
    struct decimal n;
    if (strchr(duration, ':'))
        numeric_error(file, line, column, "SLEEP until a clock time is unsupported");
    if (!parse_decimal(duration, &n) || n.sign < 0)
        numeric_error(file, line, column, "SLEEP requires a nonnegative duration in seconds");

    int64_t seconds = n.digits ? integer(duration, file, line, column) : 0;
    struct timespec delay = {(time_t)seconds, 0};
    if (delay.tv_sec != seconds)
        numeric_error(file, line, column, "SLEEP duration out of range");
    long place = 100000000L;
    for (size_t i = 0; i < n.places && place; ++i) {
        delay.tv_nsec += (n.fraction[i] - '0') * place;
        place /= 10;
    }
    pause_for(delay, "SLEEP failed", file, line, column);
}

void jbc_msleep(const char *duration, const char *file, int line, int column)
{
    struct decimal n;
    if (!parse_decimal(duration, &n) || n.sign < 0)
        numeric_error(file, line, column, "MSLEEP requires a nonnegative duration in milliseconds");
    int64_t milliseconds = n.digits ? integer(duration, file, line, column) : 0;
    struct timespec delay = {(time_t)(milliseconds / 1000), (long)(milliseconds % 1000) * 1000000L};
    if (delay.tv_sec != milliseconds / 1000)
        numeric_error(file, line, column, "MSLEEP duration out of range");
    pause_for(delay, "MSLEEP failed", file, line, column);
}

/* PAUSE and WAKE within one process: a WAKE for this process cancels the
   next PAUSE, as the guide describes; otherwise PAUSE waits for its
   timeout, or forever without one, since no other process can wake it. */
static int wake_pending;

void jbc_pause(const char *timeout, const char *file, int line, int column)
{
    if (wake_pending) {
        wake_pending = 0;
        return;
    }
    if (timeout) {
        jbc_sleep(timeout, file, line, column);
        return;
    }
    for (;;) pause_for((struct timespec){3600, 0}, "PAUSE failed", file, line, column);
}
#endif

void jbc_wake(const char *port)
{
    (void)port;
#ifdef JBC_SLEEP
    wake_pending = 1;
#endif
}

#ifdef JBC_TERMINAL
#ifdef __wasi__
/* The playground provides a finite byte stream in place of a terminal. */
static unsigned char *stream_held;
static size_t stream_held_length, stream_held_offset;

static int stream_input_byte(void)
{
    if (input_data) {
        int c = input_data->bytes[input_data->offset++];
        if (input_data->offset == input_data->length) drop_input_chunk();
        return c;
    }
    if (stream_held_offset < stream_held_length) return stream_held[stream_held_offset++];
    return fgetc(stdin);
}

#ifdef JBC_SESSION
/* SYSTEM(14) counts the bytes still to read. The stream is finite, so the
   rest of it is read and held for the INPUT statements that follow. */
static const char *pending_stdin_bytes(uintmax_t *bytes)
{
    size_t capacity = stream_held_length;
    int c;
    while ((c = fgetc(stdin)) != EOF) {
        if (stream_held_length == capacity) {
            if (capacity > SIZE_MAX / 2) return "pending input too long";
            capacity = capacity ? 2 * capacity : 128;
            unsigned char *grown = realloc(stream_held, capacity);
            if (!grown) return "out of memory";
            stream_held = grown;
        }
        stream_held[stream_held_length++] = (unsigned char)c;
    }
    if (ferror(stdin)) return "cannot query pending input bytes";
    *bytes = stream_held_length - stream_held_offset;
    return NULL;
}
#endif

int jbc_input(jbc_variable *out, const char *cursor, const char *limit_text, int suppress_newline, int discard_excess,
              const char *timeout_text, const char *file, int line, int column)
{
    (void)suppress_newline;
    int64_t limit = limit_text ? truncated(limit_text, file, line, column) : 0;
    if (limit < -1) numeric_error(file, line, column, "negative INPUT length");
    if (timeout_text) numeric_error(file, line, column, "timed INPUT is unavailable in the browser");
    if (limit == -1) {
        int ready = input_data != NULL || stream_held_offset < stream_held_length;
        if (!ready) {
            int c = fgetc(stdin);
            ready = c != EOF && ungetc(c, stdin) != EOF;
            if (ferror(stdin)) numeric_error(file, line, column, "cannot read input");
        }
        assign_value(out, ready ? "1" : "0");
        return ready;
    }
    if ((cursor && fputs(cursor, stdout) == EOF) ||
        fputs(jbc_input_prompt, stdout) == EOF || fflush(stdout))
        numeric_error(file, line, column, "cannot write input prompt");
    char *text = NULL;
    size_t length = 0, capacity = 0;
    while (discard_excess || !limit_text || length < (uint64_t)limit) {
        int c = stream_input_byte();
        /* Nothing left to read stops, as natively and in TAFC PB201214
           (tests/tafc/runtime-errors-input.b). */
        if (c == EOF && !length && !ferror(stdin)) {
            free(text);
            jbc_input_ended("INPUT", file, line, column);
        }
        if (c == EOF || c == '\n') break;
        if (discard_excess && length == (uint64_t)limit) continue;
        if (length == capacity) {
            if (capacity > SIZE_MAX / 2) { free(text); numeric_error(file, line, column, "input line too long"); }
            capacity = capacity ? 2 * capacity : 128;
            char *grown = realloc(text, capacity);
            if (!grown) { free(text); numeric_error(file, line, column, "out of memory"); }
            text = grown;
        }
        text[length++] = (char)c;
    }
    if (ferror(stdin)) { free(text); numeric_error(file, line, column, "cannot read input"); }
    char *value = allocate(length);
    if (length) memcpy(value, text, length);
    finish_bytes(value, length);
    free(text);
    assign_value(out, input_null_value(value, cursor));
    count_userstat(&input_count);
    return 1;
}
#else
#include <fcntl.h>
#include <signal.h>
#include <termios.h>
#include <sys/ioctl.h>
#include <sys/select.h>
#include <unistd.h>

/* Some input operations need each keystroke before the line is submitted. */
static struct termios input_saved;
static volatile sig_atomic_t input_modified;
static int input_echo = -1;
static const int input_signals[] = {SIGINT, SIGTERM, SIGHUP, SIGQUIT, SIGPIPE};

struct input_mode {
    struct sigaction saved[sizeof input_signals / sizeof *input_signals];
    size_t handlers;
};

static struct sigaction saved_interrupt;
static int break_key_disabled;

static void ignore_interrupt(int signal_number)
{
    (void)signal_number;
}

void jbc_break_key(int enabled, const char *file, int line, int column)
{
    if (enabled == !break_key_disabled) return;
    if (enabled) {
        if (sigaction(SIGINT, &saved_interrupt, NULL) < 0)
            numeric_error(file, line, column, "BREAK ON cannot restore the interrupt handler");
    } else {
        /* A caught signal resets on exec, so children keep their own SIGINT handling. */
        struct sigaction action = {0};
        action.sa_handler = ignore_interrupt;
        action.sa_flags = SA_RESTART;
        sigemptyset(&action.sa_mask);
        if (sigaction(SIGINT, &action, &saved_interrupt) < 0)
            numeric_error(file, line, column, "BREAK OFF cannot set the interrupt handler");
    }
    break_key_disabled = !enabled;
}

void jbc_echo(int enabled)
{
    input_echo = enabled;
}

void jbc_inputclear(const char *file, int line, int column)
{
    if (!isatty(STDIN_FILENO)) return;
    int result;
    do {
        result = tcflush(STDIN_FILENO, TCIFLUSH);
    } while (result < 0 && errno == EINTR);
    if (result < 0) numeric_error(file, line, column, "INPUTCLEAR cannot clear terminal input");
}

static void input_signal(int sig)
{
    if (input_modified) tcsetattr(STDIN_FILENO, TCSANOW, &input_saved);
    signal(sig, SIG_DFL);
    raise(sig);
}

static const char *set_input_mode(struct input_mode *state, struct termios *mode)
{
    struct sigaction action = {0};
    action.sa_handler = input_signal;
    sigemptyset(&action.sa_mask);
    for (; state->handlers < sizeof input_signals / sizeof *input_signals; ++state->handlers) {
        size_t i = state->handlers;
        int sig = input_signals[i];
        if (sigaction(sig, NULL, &state->saved[i]) ||
            (state->saved[i].sa_handler == SIG_DFL && sigaction(sig, &action, NULL)))
            return "cannot protect input terminal settings";
    }
    mode->c_lflag &= ~(ICANON | ECHO | ECHONL);
    mode->c_cc[VMIN] = 1;
    mode->c_cc[VTIME] = 0;
    input_modified = 1;
    return tcsetattr(STDIN_FILENO, TCSANOW, mode) ? "cannot set input terminal mode" : NULL;
}

static const char *restore_input_mode(struct input_mode *state, const char *error)
{
    if (input_modified && tcsetattr(STDIN_FILENO, TCSANOW, &input_saved))
        error = "cannot restore input terminal mode";
    input_modified = 0;
    while (state->handlers) {
        --state->handlers;
        sigaction(input_signals[state->handlers], &state->saved[state->handlers], NULL);
    }
    return error;
}

static ssize_t read_input_byte(unsigned char *c)
{
    if (!input_data) return read(STDIN_FILENO, c, 1);
    *c = input_data->bytes[input_data->offset++];
    if (input_data->offset == input_data->length) drop_input_chunk();
    return 1;
}

static const char *pending_stdin_bytes(int *bytes)
{
    *bytes = 0;
    struct input_mode state = {0};
    const char *error = NULL;
    if (isatty(STDIN_FILENO)) {
        if (tcgetattr(STDIN_FILENO, &input_saved))
            return "cannot read input terminal settings";
        if (input_saved.c_lflag & ICANON) {
            /* A canonical terminal can hide pending bytes until Enter. */
            struct termios mode = input_saved;
            error = set_input_mode(&state, &mode);
        }
    }
    if (!error) {
        int result;
        do {
            result = ioctl(STDIN_FILENO, FIONREAD, bytes);
        } while (result < 0 && errno == EINTR);
        if (result < 0) {
            /* Devices such as /dev/null have no input queue to inspect. */
            if (errno != ENODEV && errno != ENOTTY && errno != EOPNOTSUPP)
                error = "cannot query pending input bytes";
            *bytes = 0;
        }
    }
    return restore_input_mode(&state, error);
}

static int input_available(const char *file, int line, int column)
{
    if (fflush(stdout)) numeric_error(file, line, column, "cannot flush output before input poll");
    if (input_data) return 1;

    int bytes;
    const char *error = pending_stdin_bytes(&bytes);
    if (error) numeric_error(file, line, column, error);
    return bytes > 0;
}

/* IN var {FOR tenths}: the code of the next byte read from standard input,
   not from the DATA queue, as TAFC PB201214 reads it (x is 120). With FOR,
   it waits that many tenths of a second and returns 0, leaving var as it
   was, when nothing arrives. Without FOR, end of input is an error. */
int jbc_in(jbc_variable *out, const char *timeout, const char *file, int line, int column)
{
    if (fflush(stdout)) numeric_error(file, line, column, "cannot flush output before IN");
    struct input_mode state = {0};
    const char *error = NULL;
    int ended = 0;
    if (isatty(STDIN_FILENO)) {
        if (tcgetattr(STDIN_FILENO, &input_saved))
            numeric_error(file, line, column, "cannot read input terminal settings");
        struct termios mode = input_saved;
        mode.c_lflag &= ~(ICANON | ECHO | IEXTEN);
        mode.c_iflag &= ~(ICRNL | INLCR | IGNCR | ISTRIP);
        mode.c_cc[VMIN] = 1;
        mode.c_cc[VTIME] = 0;
        error = set_input_mode(&state, &mode);
    }
    int ready = 1;
    if (!error && timeout) {
        struct decimal n;
        if (!parse_decimal(timeout, &n) || n.sign < 0)
            error = "IN FOR requires a nonnegative number of tenths of a second";
        else {
            int64_t tenths = n.digits ? integer(timeout, file, line, column) : 0;
            struct timespec interval = {(time_t)(tenths / 10), (long)(tenths % 10) * 100000000L};
            fd_set readable;
            do {
                FD_ZERO(&readable);
                FD_SET(STDIN_FILENO, &readable);
                ready = pselect(STDIN_FILENO + 1, &readable, NULL, NULL, &interval, NULL);
            } while (ready < 0 && errno == EINTR);
            if (ready < 0) error = "cannot wait for input";
        }
    }
    unsigned char c = 0;
    ssize_t count = 0;
    if (!error && ready > 0) {
        do {
            count = read(STDIN_FILENO, &c, 1);
        } while (count < 0 && errno == EINTR);
        if (count < 0) error = "cannot read IN input";
        else if (!count && !timeout) ended = 1;
    }
    error = restore_input_mode(&state, error);
    if (error) numeric_error(file, line, column, error);
    if (ended) jbc_input_ended("IN", file, line, column);
    if (count <= 0) return 0;
    assign_value(out, size_value(c));
    return 1;
}

const char *jbc_keyin(const char *file, int line, int column)
{
    if (fflush(stdout)) numeric_error(file, line, column, "cannot flush output before KEYIN");
    struct input_mode state = {0};
    const char *error = NULL;
    if (!input_data && isatty(STDIN_FILENO)) {
        if (tcgetattr(STDIN_FILENO, &input_saved))
            numeric_error(file, line, column, "cannot read input terminal settings");
        struct termios mode = input_saved;
        mode.c_lflag &= ~IEXTEN;
        mode.c_iflag &= ~(ICRNL | INLCR | IGNCR | ISTRIP);
        error = set_input_mode(&state, &mode);
    }

    unsigned char c;
    ssize_t count = 0;
    if (!error) {
        do {
            count = read_input_byte(&c);
        } while (count < 0 && errno == EINTR);
        if (count < 0) error = "cannot read KEYIN input";
    }
    error = restore_input_mode(&state, error);
    if (error) numeric_error(file, line, column, error);
    if (!count) return "";
    /* Byte 0 is a key like any other, as in TAFC (tests/tafc/nul-input.b). */
    char *value = allocate(1);
    value[0] = (char)c;
    return finish_bytes(value, 1);
}

int jbc_input(jbc_variable *out, const char *cursor, const char *limit_text, int suppress_newline, int discard_excess,
              const char *timeout_text, const char *file, int line, int column)
{
    struct input_mode state = {0};
    int echo_fd = -1, edit = 0;
    const char *error = NULL;
    char *text = NULL;
    size_t length = 0, capacity = 0;

    int64_t limit = limit_text ? truncated(limit_text, file, line, column) : 0;
    if (limit < -1) numeric_error(file, line, column, "negative INPUT length");
    int64_t ticks = timeout_text ? truncated(timeout_text, file, line, column) : 0;
    if (ticks < 0) numeric_error(file, line, column, "negative INPUT timeout");
    if (limit == -1) {
        int ready = input_available(file, line, column);
        assign_value(out, ready ? "1" : "0");
        return ready;
    }
    struct timespec interval = {(time_t)(ticks / 10), (long)(ticks % 10) * 100000000L};
    if (interval.tv_sec != ticks / 10) numeric_error(file, line, column, "INPUT timeout too large");
    int echo_chars = 0, ended_line = 0, timed_out = 0, end_of_input = 0;
    if (!input_data && (input_echo >= 0 || jbc_hushed || suppress_newline || limit_text || timeout_text) &&
        isatty(STDIN_FILENO)) {
        if (tcgetattr(STDIN_FILENO, &input_saved) != 0)
            numeric_error(file, line, column, "cannot read input terminal settings");
        if (input_echo >= 0 || limit_text || timeout_text || (input_saved.c_lflag & (ECHO | ECHONL))) {
            int enabled = input_echo >= 0 ? input_echo : (input_saved.c_lflag & ECHO) != 0;
            echo_chars = !jbc_hushed && enabled;
            if (echo_chars || (!jbc_hushed && input_echo != 0 && !suppress_newline &&
                               (input_saved.c_lflag & ECHONL))) {
                const char *tty = ttyname(STDIN_FILENO);
                if (!tty || (echo_fd = open(tty, O_WRONLY | O_NOCTTY)) < 0)
                    numeric_error(file, line, column, "cannot echo terminal input");
            }
            struct termios mode = input_saved;
            edit = (mode.c_lflag & ICANON) != 0;
            error = set_input_mode(&state, &mode);
        }
    }
    /* TAFC PB201214 shows the prompt only when standard input is a terminal
       (tests/tafc/nul-input.b). */
    int prompt = isatty(STDIN_FILENO);
    /* The cursor too: INPUT @(5,5):X with piped input writes no cursor
       move (TAFC PB201214, tests/tafc/runtime-errors-input.b). */
    if (!error && ((prompt && cursor && fputs(cursor, stdout) == EOF) ||
                   (prompt && fputs(jbc_input_prompt, stdout) == EOF) || fflush(stdout)))
        error = "cannot write input prompt";
    while (!error && (discard_excess || !limit_text || length < (uint64_t)limit)) {
        if (!input_data && timeout_text) {
            fd_set readable;
            FD_ZERO(&readable);
            FD_SET(STDIN_FILENO, &readable);
            int ready = pselect(STDIN_FILENO + 1, &readable, NULL, NULL, &interval, NULL);
            if (ready < 0 && errno == EINTR) continue;
            if (ready < 0) { error = "cannot wait for input"; break; }
            if (!ready) { timed_out = 1; break; }
        }
        unsigned char c;
        ssize_t count = read_input_byte(&c);
        if (count < 0 && errno == EINTR) continue;
        if (count < 0) { error = "cannot read input"; break; }
        if (!count) {
            end_of_input = !length;
            break;
        }
        if (edit && c != _POSIX_VDISABLE && c == input_saved.c_cc[VEOF]) break;
        if (c == '\n') {
            ended_line = 1;
            break;
        }
        if (edit && c != _POSIX_VDISABLE && (c == input_saved.c_cc[VERASE] || c == input_saved.c_cc[VKILL])) {
            size_t keep = c == input_saved.c_cc[VKILL] || !length ? 0 : length - 1;
            while (length > keep) {
                --length;
                if (echo_chars && write(echo_fd, "\b \b", 3) != 3) error = "cannot echo terminal input";
            }
            continue;
        }
        if (discard_excess && length == (uint64_t)limit) {
            if (echo_chars && write(echo_fd, "\a", 1) != 1) error = "cannot ring INPUT bell";
            continue;
        }
        if (length == capacity) {
            if (capacity > SIZE_MAX / 2) { error = "input line too long"; break; }
            capacity = capacity ? 2 * capacity : 128;
            char *grown = realloc(text, capacity);
            if (!grown) { error = "out of memory"; break; }
            text = grown;
        }
        text[length++] = (char)c;
        if (echo_chars && write(echo_fd, &c, 1) != 1) error = "cannot echo terminal input";
    }
    if (!error && echo_fd >= 0 && !suppress_newline &&
        (ended_line || (!discard_excess && limit_text && length == (uint64_t)limit))) {
        if (write(echo_fd, "\n", 1) != 1) error = "cannot echo terminal newline";
    }
    error = restore_input_mode(&state, error);
    if (echo_fd >= 0) close(echo_fd);
    if (error) {
        free(text);
        numeric_error(file, line, column, error);
    }
    if (end_of_input) jbc_input_ended("INPUT", file, line, column);
    char *value = allocate(length);
    if (length) memcpy(value, text, length);
    finish_bytes(value, length);
    free(text);
    assign_value(out, input_null_value(value, cursor));
    if (!timed_out) count_userstat(&input_count);
    return !timed_out;
}
#endif

#ifdef JBC_SESSION
const char *jbc_system(const char *code, const char *file, int line, int column)
{
    if (!jbc_compare(code, "0", -1)) return size_value(last_system_error);
    if (!jbc_compare(code, "17", -1)) return jbc_system_return_code();
    /* 21 and 101 are the port too (tests/tafc/system-unknown-keys.b). */
    if (!jbc_compare(code, "18", -1) || !jbc_compare(code, "21", -1) || !jbc_compare(code, "101", -1))
        return jbc_port_number(file, line, column);
    if (!jbc_compare(code, "19", -1)) return jbc_login_name();
    if (!jbc_compare(code, "24", -1)) {
#ifdef __wasi__
        /* The playground's input is a byte stream, which echoes nothing. */
        return "0";
#else
        if (jbc_hushed) return "0";
        if (input_echo >= 0) return input_echo ? "1" : "0";
        struct termios mode;
        return !tcgetattr(STDIN_FILENO, &mode) && (mode.c_lflag & ECHO) ? "1" : "0";
#endif
    }
    /* 1036: blocked record locks and a second count, 0 here, as TAFC
       PB201214 gives 0^0 (tests/tafc/system-clock-t24.b). */
    if (!jbc_compare(code, "1036", -1)) return jbc_concat(size_value(blocked_record_locks), "\3760");
    /* Keys whose TAFC PB201214 values are fixed or come from the process
       (tests/tafc/system-keys.b): no printer (1), the terminal's width and
       depth (2, 3: COLUMNS and LINES, else 80 and 24), its type (7),
       milliseconds since midnight (12), the C locale's language, decimal
       places, thousands and decimal separators and currency (35 to 39), the
       program name (40) and the platform (1017). */
    if (!jbc_compare(code, "1", -1)) return "0";
    if (!jbc_compare(code, "2", -1) || !jbc_compare(code, "3", -1)) {
        const char *size = getenv(!jbc_compare(code, "2", -1) ? "COLUMNS" : "LINES");
        struct decimal n;
        if (size && parse_decimal(size, &n) && n.sign > 0 && !n.places) return size;
        return !jbc_compare(code, "2", -1) ? "80" : "24";
    }
    if (!jbc_compare(code, "7", -1)) {
        const char *term = getenv("TERM");
        return term ? term : "";
    }
    if (!jbc_compare(code, "12", -1)) {
        struct timespec now;
        if (clock_gettime(CLOCK_REALTIME, &now)) numeric_error(file, line, column, "SYSTEM(12) cannot read the clock");
        time_t seconds = now.tv_sec;
        struct tm local;
        if (!localtime_r(&seconds, &local)) numeric_error(file, line, column, "SYSTEM(12) cannot read the clock");
        uintmax_t ms = ((uintmax_t)local.tm_hour * 3600 + (uintmax_t)local.tm_min * 60 + (uintmax_t)local.tm_sec) * 1000
                     + (uintmax_t)(now.tv_nsec / 1000000);
        return size_value(ms);
    }
    if (!jbc_compare(code, "35", -1)) return "C";
    if (!jbc_compare(code, "36", -1)) return "0";
    if (!jbc_compare(code, "37", -1)) return ",";
    if (!jbc_compare(code, "38", -1)) return ".";
    if (!jbc_compare(code, "39", -1)) return "$";
    if (!jbc_compare(code, "40", -1)) {
        const char *name = command_argc ? command_argv[0] : "";
        const char *slash = strrchr(name, '/');
        return slash ? slash + 1 : name;
    }
    if (!jbc_compare(code, "1017", -1)) return "UNIX";
    const char *assigned = assigned_system_key(code);
    if (assigned) return assigned;
    /* Keys T24 reads, with TAFC PB201214's values where jbcc has no
       counterpart (tests/tafc/system-keys.b): 11 the default select list's
       count, 1021 the release (T24 tests [1,4] for TAFJ and looks for
       TEMENOS), 1019 the host, and zeros or empty strings for the
       transaction (47), port (43), phantom (25), UTF-8 (1025), call stack
       (1029), after-image (1039) and platform (91 is 0 for UNIX) keys. */
    if (!jbc_compare(code, "11", -1)) return jbc_selected();
    if (!jbc_compare(code, "1021", -1))
        return "201214.0\3760.0\376\376jbcc, compatible with TEMENOS TAFC PB201214";
    /* 41: the release alone, as TAFC PB201214 gives it. */
    if (!jbc_compare(code, "41", -1)) return "201214.0";
    if (!jbc_compare(code, "1019", -1)) {
#ifdef __wasi__
        return "";
#else
        struct utsname host;
        if (uname(&host)) return "";
        return jbc_concat(jbc_concat(host.sysname, " "), jbc_concat(jbc_concat(host.nodename, " "), host.release));
#endif
    }
    /* 1013: TAFC's four memory figures, which jbcc does not keep. */
    if (!jbc_compare(code, "1013", -1)) return "0\3760\3760\3760";
    static const char *const empties[] = {"15", "49", "50", "1008", "1009", "1015", "1020",
                                          "1027", "1029", "1039", "2090"};
    for (size_t i = 0; i < sizeof empties / sizeof *empties; ++i)
        if (!jbc_compare(code, empties[i], -1)) return "";
    if (!jbc_compare(code, "44", -1)) return "99";
    /* 26: the INPUT prompt (TAFC PB201214, tests/tafc/data-stack.b). */
    if (!jbc_compare(code, "26", -1)) return jbc_input_prompt;
    if (jbc_compare(code, "14", -1)) {
        /* The numbers TAFC PB201214 answers from its own process, terminal
           and installation, which jbcc has no counterpart for, are refused.
           Any other number, and anything that is not one, is 0 there and
           never an error (tests/tafc/system-unknown-keys.b); the numbers
           are those JLibESYSTEM_BBI tests for (TAFC-DEEP-DIVE.md). */
        static const char *const refused[] = {
            "4", "6", "52", "100", "1000", "1001", "1002", "1003", "1004", "1005", "1007",
            "1010", "1011", "1012", "1016", "1018", "1023", "1024", "1026", "1028", "1030",
            "1031", "1032", "1033", "1034", "1037", "1038", "1040", "1041",
        };
        for (size_t i = 0; i < sizeof refused / sizeof *refused; ++i)
            if (!jbc_compare(code, refused[i], -1))
                numeric_error(file, line, column, jbc_concat("unsupported SYSTEM key ", code));
        return "0";
    }
    fflush(stdout);
#ifdef __wasi__
    uintmax_t pending;
    const char *error = pending_stdin_bytes(&pending);
    if (error) numeric_error(file, line, column, error);
#else
    int bytes;
    const char *error = pending_stdin_bytes(&bytes);
    if (error) numeric_error(file, line, column, error);

    uintmax_t pending = bytes > 0 ? (unsigned)bytes : 0;
#endif
    for (const struct input_chunk *chunk = input_data; chunk; chunk = chunk->next)
        pending += chunk->length - chunk->offset;
    return pending ? size_value(pending) : "0";
}
#endif

/* A cursor coordinate as TAFC PB201214 reads it: the low 32 bits of the
   whole number, signed, and 0 for a number past the 64-bit range. So
   @(4294967301,0) is column 5, @(4294967295,0) the code -1 and
   @(9223372036854775807,0) column 0
   (tests/tafc/snippet-sweep-functions.b). */
static int32_t cursor_coordinate(const char *value, const char *file, int line, int column)
{
    struct decimal n;
    if (parse_decimal(trim_blanks(value), &n) && n.digits > 18) {
        double number = strtod(trim_blanks(value), NULL);
        if (!(number >= -9223372036854775808.0 && number < 9223372036854775808.0)) return 0;
        return (int32_t)(uint32_t)(uint64_t)(int64_t)number;
    }
    return (int32_t)(uint32_t)(uint64_t)truncated(value, file, line, column);
}

const char *jbc_cursor(const char *col, const char *row, const char *file, int line, int column)
{
    int32_t x = cursor_coordinate(col, file, line, column);
    int32_t y = row ? cursor_coordinate(row, file, line, column) : -1;
    /* One-argument codes as TAFC PB201214 writes them for TERM=vt100
       (tests/tafc/at-minus-codes.b). A code the terminal does not define
       is an empty string; @(n) moves to column n of the current line.
       A negative coordinate gives the one-argument code: @(0,-3) is @(0)
       and @(-2,1) is @(-2) (tests/tafc/cursor-negative.b). */
    if (x < 0 || y < 0) {
        static const char *const codes[] = {
            "", "\033[H\033[J", "\033[H", "\033[J", "\033[K", "\033[5m", "\033[m\017",
            "", "\033[m\017", "\b", "\033[A", "", "", "\033[7m", "\033[m\017", "\033[4m",
            "\033[m\017", "\033[5i", "\033[4i", "\033[C", "\n",
        };
        int64_t code = x;
        if (code == -128) return "\033[m\017";
        if (code < 0) return -code < (int64_t)(sizeof codes / sizeof *codes) ? codes[-code] : "";
        if (!code) return "\r";
        char *out = allocate(24);
        snprintf(out, 25, "\r\033[%" PRId64 "C", code);
        return out;
    }
    /* One past the largest 32-bit number wraps: @(2147483647,0) is column
       -2147483648. */
    size_t capacity = sizeof("\033[;H") + 2 * 11;
    char *out = allocate(capacity - 1);
    snprintf(out, capacity, "\033[%" PRId32 ";%" PRId32 "H", (int32_t)((uint32_t)y + 1),
             (int32_t)((uint32_t)x + 1));
    return out;
}
#endif

#ifdef JBC_REPORT
#include <sys/ioctl.h>
#include <unistd.h>


struct report_banner {
    char *text;
    const char *file;
    int line, column;
};

struct report {
    FILE *out;
    struct report_banner heading, footing;
    int64_t page;
    unsigned rows, lines, footing_lines;
    int heading_no_pause, footing_no_pause, partial_line, held_newline;
};

static struct report screen, printers[128];
int jbc_print_channel = JBC_SCREEN;

static int printer_number(const char *unit, const char *file, int line, int column)
{
    struct decimal n;
    if (!parse_decimal(unit, &n) || n.places || n.sign < 0 || n.digits > 3)
        numeric_error(file, line, column, "print unit must be an integer from 0 to 127");
    int number = (int)integer(unit, file, line, column);
    if (number > 127) numeric_error(file, line, column, "print unit must be an integer from 0 to 127");
    return number;
}

int jbc_report_channel(const char *unit, const char *file, int line, int column)
{
    if (!unit) return jbc_print_channel;
    int n = printer_number(unit, file, line, column);
    return n == 0 ? jbc_print_channel : n;
}

static unsigned report_rows(FILE *out)
{
    struct winsize size;
    return out == stdout && !ioctl(STDOUT_FILENO, TIOCGWINSZ, &size) && size.ws_row
        ? size.ws_row : 24;
}

const char *jbc_lptrhigh(void)
{
    unsigned rows = jbc_print_channel == JBC_SCREEN
        ? report_rows(stdout) : printers[jbc_print_channel].rows;
    return size_value(rows);
}

static struct report *open_report(int channel, const char *file, int line, int column)
{
    struct report *r = channel == JBC_SCREEN ? &screen : &printers[channel];
    if (r->out) return r;
    r->page = 1;
    r->rows = 24;
    if (channel == JBC_SCREEN) {
        r->out = stdout;
        r->rows = report_rows(r->out);
        return r;
    }
    const char *dir = getenv("JBCC_PRINT_DIR");
    if (!dir || !*dir) numeric_error(file, line, column, "printer output requires JBCC_PRINT_DIR");
    char suffix[32];
    snprintf(suffix, sizeof suffix, "/unit-%d-XXXXXX", channel);
    size_t length = strlen(dir);
    if (length > SIZE_MAX - sizeof suffix) fail("print directory path is too long");
    char *path = allocate(length + strlen(suffix));
    strcpy(path, dir);
    strcpy(path + length, suffix);
    int fd = mkstemp(path);
    if (fd < 0) numeric_error(file, line, column, "cannot create print job in JBCC_PRINT_DIR");
    r->out = fdopen(fd, "w");
    if (!r->out) {
        close(fd);
        unlink(path);
        numeric_error(file, line, column, "cannot open print job");
    }
    setbuf(r->out, NULL);
    return r;
}


static int report_footer(struct report *r);

void jbc_printer(enum printer_mode mode, const char *unit, const char *file, int line, int column)
{
    int n = unit ? printer_number(unit, file, line, column) :
        (jbc_print_channel == JBC_SCREEN ? 0 : jbc_print_channel);
    struct report *r = &printers[n];
    if (mode == JBC_PRINTER_ON) {
        open_report(n, file, line, column);
        jbc_print_channel = n;
    } else if (mode == JBC_PRINTER_OFF) {
        if (!unit || n == jbc_print_channel) jbc_print_channel = JBC_SCREEN;
    } else {
        if (mode == JBC_PRINTER_CLOSE) {
            if (n == jbc_print_channel) jbc_print_channel = JBC_SCREEN;
            if (r->out) report_footer(r);
            if (r->out && fclose(r->out)) numeric_error(file, line, column, "cannot close print job");
            r->out = NULL;
        }
        free(r->heading.text);
        free(r->footing.text);
        FILE *out = r->out;
        *r = (struct report){.out = out, .page = 1, .rows = 24};
    }
}

/* TAFC PB201214 holds back the newline that ends the last row of a paged
   screen, and drops it when a page break follows (tests/tafc/heading-only.b). */
static void report_char(struct report *r, int ch)
{
    if (r->held_newline) {
        fputc('\n', r->out);
        r->held_newline = 0;
    }
    if (ch == '\n' && r->out == stdout && (r->heading.text || r->footing.text) && r->lines + 1 >= r->rows)
        r->held_newline = 1;
    else if (r->out) fputc(ch, r->out);
    r->partial_line = ch != '\n';
    if (ch == '\n' && r->lines < UINT_MAX) ++r->lines;
}

/* TAFC PB201214 ends a heading with a newline, also after 'L' or when it
   writes nothing, and a footing without one: the next page starts on its
   last line (tests/tafc/heading-pages.b). final_newline is 0 for none, 1
   to end an unfinished line, 2 for always. Print jobs, which TAFC spools,
   keep ending each banner's unfinished line. */
static int render_banner(struct report *r, const struct report_banner *banner, const char *kind,
                         int final_newline)
{
    const char *p = banner->text;
    if (!p) return 0;
    if ((unsigned char)*p == 254) ++p;
    int pending_line = 0;
    int no_pause = 0;
    while (*p) {
        /* Only single quotes hold options: "P" is text (TAFC PB201214,
           tests/tafc/heading-quotes.b). */
        if (*p == '\'') {
            char quote = *p++;
            if (*p == quote) {
                report_char(r, *p++);
                pending_line = 1;
                continue;
            }
            while (*p && *p != quote) {
                switch (*p++) {
                case 'N': no_pause = 1; break;
                case 'L': report_char(r, '\n'); pending_line = 0; break;
                case 'P': {
                    /* TAFC PB201214: 'P' right-justifies the page number in
                       four columns, 'PN' left-justifies it, 'PP' takes two
                       (tests/tafc/heading-pages.b). */
                    int two = *p == 'P';
                    if (two) ++p;
                    int left = !two && *p == 'N';
                    if (left) ++p;
                    if (r->out) fprintf(r->out, two ? "%2" PRId64 : left ? "%-4" PRId64 : "%4" PRId64, r->page);
                    pending_line = 1;
                    break;
                }
                case 'D': {
                    if (r->out) {
                        const char *date = jbc_date(banner->file, banner->line, banner->column);
                        fputs(jbc_oconv(date, "D", banner->file, banner->line, banner->column), r->out);
                    }
                    pending_line = 1;
                    break;
                }
                case 'T':
                    if (r->out) fputs(jbc_timedate(banner->file, banner->line, banner->column), r->out);
                    pending_line = 1;
                    break;
                default:
                    goto invalid_option;
                }
            }
            if (!*p)
                numeric_error(banner->file, banner->line, banner->column,
                              jbc_concat("unterminated ", jbc_concat(kind, " option")));
            ++p;
        } else if (*p == '^') {
            if (*++p == '^') ++p;
            if (r->out) fprintf(r->out, "%4" PRId64, r->page);
            pending_line = 1;
        } else {
            int ch = (unsigned char)*p++;
            if (ch == ']') ch = '\n';
            if (ch == '\\') goto invalid_option;
            report_char(r, ch);
            pending_line = ch != '\n';
        }
    }
    if ((pending_line && final_newline) || final_newline == 2) report_char(r, '\n');
    return no_pause;

invalid_option:
    numeric_error(banner->file, banner->line, banner->column,
                  jbc_concat("unsupported ", jbc_concat(kind, " option")));
    return 0;
}

/* A page on the screen starts by clearing it, as @(-1) does; a printer
   page starts with a form feed. */
static void report_new_page(struct report *r)
{
    if (r->out == stdout) fputs("\033[H\033[J", r->out);
    else fputc('\f', r->out);
}

static unsigned report_body_limit(const struct report *r)
{
    return r->rows > r->footing_lines ? r->rows - r->footing_lines : 1;
}

static void report_title(struct report *r)
{
    if (!r->heading.text) return;
    r->heading_no_pause = render_banner(r, &r->heading, "HEADING", r->out == stdout ? 2 : 1);
    /* Leave room for one body line even if the title fills the screen. */
    unsigned limit = report_body_limit(r);
    if (r->lines >= limit) r->lines = limit - 1;
}

static int report_footer(struct report *r)
{
    if (!r->footing_lines || (!r->lines && !r->partial_line)) return 0;
    if (r->partial_line) report_char(r, '\n');
    unsigned limit = report_body_limit(r);
    while (r->lines < limit) report_char(r, '\n');
    render_banner(r, &r->footing, "FOOTING", r->out == stdout ? 0 : 1);
    if (ferror(r->out))
        numeric_error(r->footing.file, r->footing.line, r->footing.column, "report write failed");
    return 1;
}

static void report_fill(struct report *r)
{
    if (!r->lines && !r->partial_line) return;
    if (r->partial_line) report_char(r, '\n');
    while (r->lines < report_body_limit(r)) report_char(r, '\n');
}

static void finish_reports(void)
{
    /* TAFC PB201214 ends a paged screen with its footing and a cleared page
       (tests/tafc/heading-pages.b). */
    if (screen.out && report_footer(&screen)) {
        report_new_page(&screen);
    } else if (screen.footing.text && !screen.lines && !screen.partial_line) {
        /* A program that printed nothing still ends with its footing, at
           the top, and a cleared page (TAFC PB201214, tests/tafc/
           footing-only.b). */
        if (!screen.out) screen.out = stdout;
        render_banner(&screen, &screen.footing, "FOOTING", 0);
        report_new_page(&screen);
    } else if (screen.held_newline) {
        fputc('\n', stdout);
    }
    free(screen.heading.text);
    free(screen.footing.text);
    for (size_t i = 0; i < sizeof printers / sizeof printers[0]; ++i) {
        if (printers[i].out) report_footer(&printers[i]);
        free(printers[i].heading.text);
        free(printers[i].footing.text);
    }
}

static void report_break(struct report *r, int64_t next_page, int fill)
{
    /* With no footing, TAFC PB201214 fills the screen page before a new
       heading's page, though not before PAGE (tests/tafc/heading-pages.b). */
    if (!report_footer(r) && fill && r->out == stdout) report_fill(r);
    if (r->out == stdout && (r->heading.text || r->footing.text) &&
        !r->heading_no_pause && !r->footing_no_pause && isatty(STDIN_FILENO) && isatty(STDOUT_FILENO)) {
        fflush(stdout);
        char ch;
        for (;;) {
            ssize_t count = read(STDIN_FILENO, &ch, 1);
            if (count < 0 && errno == EINTR) continue;
            if (count <= 0 || ch == '\n') break;
        }
    }
    r->held_newline = 0;
    report_new_page(r);
    r->lines = 0;
    r->partial_line = 0;
    r->page = next_page;
    report_title(r);
}

static int64_t next_report_page(const struct report *r)
{
    if (r->page == INT64_MAX) fail("page number overflow");
    return r->page + 1;
}

void jbc_page(const char *unit, const char *number, const char *file, int line, int column)
{
    struct report *r = open_report(jbc_report_channel(unit, file, line, column), file, line, column);
    int64_t next_page;
    if (number) {
        /* A fraction truncates, as TAFC PB201214 takes PAGE 2.5. */
        next_page = index_value(number);
    } else next_page = next_report_page(r);
    report_break(r, next_page, 0);
    if (ferror(r->out)) numeric_error(file, line, column, "report write failed");
}

void jbc_heading(const char *unit, const char *heading, int no_eject, const char *file, int line, int column)
{
    struct report *r = open_report(jbc_report_channel(unit, file, line, column), file, line, column);
    /* HEADING '' ends the heading without a new page, and the next heading
       starts again at page 1 (TAFC PB201214, tests/tafc/heading-pages.b). */
    if (!*heading) {
        free(r->heading.text);
        r->heading.text = NULL;
        r->page = 1;
        return;
    }
    int first = !r->heading.text;
    char *copy = record_copy(heading);
    free(r->heading.text);
    r->heading = (struct report_banner){copy, file, line, column};
    r->rows = report_rows(r->out);
    if (first && !r->footing.text) {
        r->lines = 0;
        r->partial_line = 0;
    }
    if ((unsigned char)*heading == 254) return;
    if (first) {
        if (r->out == stdout) {
            report_new_page(r);
            r->lines = 0;
            r->partial_line = 0;
            r->held_newline = 0;
        }
        report_title(r);
    } else {
        /* HEADINGN starts a new page as HEADING does in TAFC PB201214
           (tests/tafc/heading-pages.b); a heading led by a field mark does not. */
        (void)no_eject;
        report_break(r, next_report_page(r), 1);
    }
    if (ferror(r->out)) numeric_error(file, line, column, "report write failed");
}

void jbc_footing(const char *unit, const char *footing, const char *file, int line, int column)
{
    struct report *r = open_report(jbc_report_channel(unit, file, line, column), file, line, column);
    char *copy = *footing ? record_copy(footing) : NULL;
    free(r->footing.text);
    r->footing = (struct report_banner){copy, file, line, column};
    r->rows = report_rows(r->out);
    /* Count template lines without writing or evaluating date and time options. */
    struct report measure = {0};
    r->footing_no_pause = render_banner(&measure, &r->footing, "FOOTING", 1);
    r->footing_lines = measure.lines;
}

void jbc_output(int channel, const char *text, const char *file, int line, int column)
{
    struct report *r = open_report(channel, file, line, column);
    size_t length = jbc_size(text);
    if (channel == JBC_SCREEN && jbc_print_channel != JBC_SCREEN) {
        fwrite(text, 1, length, r->out);
    } else {
        for (const char *end = text + length; text < end;) {
            if ((r->heading.text || r->footing.text) && r->lines >= report_body_limit(r))
                report_break(r, next_report_page(r), 0);
            report_char(r, (unsigned char)*text++);
        }
    }
    if (ferror(r->out)) numeric_error(file, line, column, "report write failed");
}
#endif

/* OUT writes one byte, the integer part of its argument modulo 256, with
   no newline; a nonnumeric argument warns and writes byte 0, as in TAFC
   PB201214 (tests/tafc/out-statement.b). */
/* PRINTERR id:@FM:arguments prints a jBASE error message as TAFC PB201214
   does: " ** Error [ id ] ** " and the message text with the arguments.
   jbcc knows the messages its own runtime raises; for others it prints
   TAFC's "Error message ... not found" line. */
void jbc_printerr(const char *value, const char *file, int line, int column)
{
    (void)file, (void)line, (void)column;
    /* TAFC PB201214 prints nothing for an empty id (tests/tafc/data-stack.b). */
    if (!*value) return;
    const char *fields = value, *id = take_field(&fields, 254);
    const char *argument = fields ? take_field(&fields, 254) : "";
    const char *text = known_error_text(id, argument);
    const char *out = text ? text : jbc_concat(jbc_concat("!!! Error message ", id), " not found !!!\n");
    jbc_output(JBC_SCREEN, out, file, line, column);
}

void jbc_out(const char *value, const char *file, int line, int column)
{
    struct decimal n;
    unsigned code = 0;
    if (!parse_decimal(value, &n))
        fprintf(stderr, "%s:%d:%d: warning: Non-numeric value -- ZERO USED\n", file, line, column);
    else {
        for (size_t i = 0; i < n.digits; ++i) code = (code * 10 + (unsigned)(n.whole[i] - '0')) % 256;
        if (n.sign < 0) code = (256 - code) % 256;
    }
    if (code) {
        char text[2] = {(char)code, '\0'};
        jbc_output(JBC_SCREEN, text, file, line, column);
    } else {
        fputc(0, stdout);
    }
}

#ifdef JBC_SEQUENTIAL
#include <fcntl.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <termios.h>
#include <unistd.h>

enum sequential_buffering { SEQ_PRISTINE, SEQ_USED, SEQ_UNBUFFERED };

/* The immutable token is shared by scalar aliases. Only its address identifies
   the handle. A pending handle remembers a missing file until the first write. */
struct sequential_file {
    struct sequential_file *next;
    const char *token;
    FILE *stream;
    enum sequential_buffering buffering;
    enum sequential_access access;
    unsigned depth;
    /* IOCTL commands 62 and 60: the most bytes READSEQ takes at once, and
       whether lines have no end mark (JBC.h: SEQ_CHANGE_RECORDSIZE and
       SEQ_NO_DELIMITER). */
    size_t record_size;
    int no_delimiter;
};
static struct sequential_file *sequential_files;
unsigned seq_depth;

/* Whether this process already has the file behind fd open as a sequential
   file. Its own lock then does not block it: TAFC PB201214 lets a program
   OSOPEN or OPENSEQ a file it already has open (tests/tafc/
   osread-line-feeds.b). Another process's lock still does. */
static int open_in_this_process(int fd)
{
    struct stat target, other;
    if (fstat(fd, &target) < 0) return 0;
    for (struct sequential_file *s = sequential_files; s; s = s->next)
        if (s->stream && fstat(fileno(s->stream), &other) == 0 &&
            other.st_dev == target.st_dev && other.st_ino == target.st_ino)
            return 1;
    return 0;
}

/* A sequential statement given a variable that holds no sequential file:
   ON ERROR, or NOT_FILE_VAR without one (TAFC PB201214, tests/tafc/
   runtime-errors.b). A unit test keeps the old 128. */
static int no_sequential(void)
{
#ifdef JBC_UTF
    return file_result(128);
#else
    last_file_status = -1;
    return 32768;
#endif
}

static struct sequential_file **sequential_slot(const char *token)
{
    struct sequential_file **slot = &sequential_files;
    while (*slot && (*slot)->token != token) slot = &(*slot)->next;
    return slot;
}

static FILE *sequential_stream(struct sequential_file *file)
{
    if (file->buffering == SEQ_PRISTINE) file->buffering = SEQ_USED;
    return file->stream;
}

static int release_sequential(const char *token)
{
    struct sequential_file **slot = sequential_slot(token), *file = *slot;
    if (!file) return 0;
    *slot = file->next;
    int result = file->stream ? fclose(file->stream) : 0;
    free(file);
    return result;
}

/* Returning routines transfer handles in result, reference arguments and
   persistent storage to their caller. Local-only handles release their lock. */
void jbc_leave_sequential(const char ***roots)
{
    struct sequential_file *file = sequential_files;
    while (file && file->depth == seq_depth) {
        struct sequential_file *next = file->next;
        const char ***root = roots;
        while (*root && **root != file->token) ++root;
        if (*root || held_in_storage(file->token, NULL)) --file->depth;
        else release_sequential(file->token);
        file = next;
    }
    --seq_depth;
}

/* SETTING is left alone when the statement succeeds (TAFC PB201214,
   tests/tafc/sequential-status.b). */
void jbc_seq_setting(jbc_variable *out, int status)
{
    if (!status || seq_setting == -2) return;
    assign_value(out, file_status_value(seq_setting == -1 ? status : seq_setting));
}

static const char *os_search_path(const char *path, int error)
{
    if (file_error(error) != 128 || strchr(path, '/') || !*path) return NULL;
    return getenv("JEDIFILEPATH");
}

static const char *next_os_path(const char *path, const char **directories)
{
    while (*directories && **directories) {
        const char *dir = take_field(directories, ':');
        if (*dir) return jbc_concat(jbc_concat(dir, "/"), path);
    }
    return NULL;
}

static int open_os_file(const char **name, int flags)
{
    const char *path = *name;
    int fd = open(path, flags);
    if (fd >= 0) return fd;
    int error = errno;
    const char *directories = os_search_path(path, error);
    const char *candidate;
    while ((candidate = next_os_path(path, &directories))) {
        fd = open(candidate, flags);
        if (fd >= 0) {
            *name = candidate;
            return fd;
        }
        error = errno;
        if (file_error(error) != 128) break;
    }
    errno = error;
    return -1;
}

static int open_sequential(const char **path, enum sequential_access access, int create,
                           int append, int search_path, FILE **out)
{
    int flags = access == SEQ_READ_ONLY ? O_RDONLY : access == SEQ_WRITE_ONLY ? O_WRONLY : O_RDWR;
    const char *mode = access == SEQ_READ_ONLY ? "rb" : access == SEQ_WRITE_ONLY ? "wb" : "r+b";
    if (create) flags |= O_CREAT | O_EXCL;
    flags |= O_NONBLOCK | O_NOCTTY | O_CLOEXEC;
    int fd = search_path ? open_os_file(path, flags) : open(*path, flags, 0666);
    if (fd < 0) return file_error(errno);
    struct stat st;
    int status = 0;
    if (fstat(fd, &st) < 0) status = 32768;
    else if (S_ISREG(st.st_mode)) {
        if (flock(fd, (access == SEQ_READ_ONLY ? LOCK_SH : LOCK_EX) | LOCK_NB) < 0)
            status = errno != EWOULDBLOCK ? file_error(errno)
                   : open_in_this_process(fd) ? 0 : JBC_LOCKED;
    } else if (search_path || !S_ISCHR(st.st_mode) || !isatty(fd)) status = 32768;
    if (!status && append && lseek(fd, 0, SEEK_END) < 0) status = file_error(errno);
    if (!status && !(*out = fdopen(fd, mode))) status = file_error(errno);
    if (status) close(fd);
    return status;
}

int jbc_openseq(const char *path, const char *name, int existing, int append,
                enum sequential_access access, int search_path, jbc_variable *out)
{
    if (name) path = jbc_concat(jbc_concat(path, "/"), name);
    FILE *stream = NULL;
    int status = open_sequential(&path, access, 0, append, search_path, &stream);
    assign_value(out, "");
    if (status && (status != 128 || existing || access == SEQ_READ_ONLY)) {
        /* A missing file takes ELSE with 128 in SETTING and STATUS() 0. A
           directory takes ON ERROR with the system's EBADF in STATUS()
           (TAFC PB201214, tests/tafc/sequential-arms.b). */
        struct stat info;
        file_result(status);
        if (status == 128) return seq_failed(status, status, 0);
        return !stat(path, &info) && S_ISDIR(info.st_mode) ? seq_failed(status, status, EBADF)
                                                           : status;
    }
    struct sequential_file *file = malloc(sizeof *file);
    if (!file) fail("out of memory");
    file->token = strcpy(allocate(strlen(path)), path);
    file->depth = seq_depth;
    file->access = access;
    file->stream = stream;
    file->buffering = SEQ_PRISTINE;
    file->record_size = 1024;
    file->no_delimiter = 0;
    file->next = sequential_files;
    sequential_files = file;
    sequential_opened = 1;
    assign_value(out, file->token);
    file_result(status);
    return status ? seq_failed(status, status, 0) : 0;
}

static const speed_t tty_rates[] = {B50, B75, B110, B134, B150, B200, B300, B600,
                                    B1200, B1800, B2400, B4800, B9600, B19200, B38400};
static const tcflag_t tty_data_sizes[] = {CS5, CS6, CS7, CS8};

static const char *tty_baud_code(speed_t speed)
{
    for (size_t i = 0; i < sizeof tty_rates / sizeof *tty_rates; ++i)
        if (tty_rates[i] == speed) return size_value(i + 1);
    return "";
}

int jbc_ttyget(const char *token, jbc_variable *out)
{
    const struct sequential_file *file = *sequential_slot(token);
    assign_value(out, "");
    if (!file || !file->stream) return file_result(128);

    struct termios mode;
    if (tcgetattr(fileno(file->stream), &mode) < 0) return file_result(file_error(errno));
    tcflag_t control = mode.c_cflag;
    tcflag_t local = mode.c_lflag;
    tcflag_t input = mode.c_iflag;
    int bits = 5;
    while (bits < 8 && (control & CSIZE) != tty_data_sizes[bits - 5]) ++bits;
    int canonical = (local & ICANON) != 0;
    int minimum = canonical ? 0 : mode.c_cc[VMIN];
    int timeout_ms = canonical ? 0 : mode.c_cc[VTIME] * 100;
    int parity = !(control & PARENB) ? 0 : (control & PARODD) ? 2 : 1;
    int break_key = (input & IGNBRK) ? 0 : (input & BRKINT) ? 1 : 2;
    const char *baud = tty_baud_code(cfgetospeed(&mode));

    /* Populate the supported values in fields 1, 7, 10 and 11. */
    char settings[128];
    snprintf(settings, sizeof settings,
             "%d\375%d\375%d\376\376\376\376\376\376%d"
             "\376\376\376\375%s\375%d\375%d\375%d\376%d\375\375%d",
             !canonical, minimum, timeout_ms, (local & ECHO) != 0,
             baud, bits, (control & CSTOPB) ? 2 : 1, parity,
             (local & ISIG) != 0, break_key);
    assign_value(out, strcpy(allocate(strlen(settings)), settings));
    return file_result(0);
}

enum tty_setting {
    TTY_UNSUPPORTED, TTY_MODE, TTY_MINIMUM, TTY_TIME, TTY_ECHO, TTY_BAUD,
    TTY_DATA, TTY_STOP, TTY_PARITY, TTY_SIGNALS, TTY_BREAK, TTY_SETTING_COUNT
};

static int parse_tty_settings(const char *text, int settings[TTY_SETTING_COUNT])
{
    /* Rows are attribute positions and columns are value positions. */
    static const enum tty_setting slots[11][5] = {
        [0] = {TTY_MODE, TTY_MINIMUM, TTY_TIME},
        [6] = {TTY_ECHO},
        [9] = {TTY_UNSUPPORTED, TTY_BAUD, TTY_DATA, TTY_STOP, TTY_PARITY},
        [10] = {TTY_SIGNALS, TTY_UNSUPPORTED, TTY_BREAK}
    };
    static const int maxima[TTY_SETTING_COUNT] = {
        [TTY_MODE] = 1, [TTY_MINIMUM] = 255, [TTY_TIME] = 25500, [TTY_ECHO] = 1,
        [TTY_BAUD] = sizeof tty_rates / sizeof *tty_rates, [TTY_DATA] = 8,
        [TTY_STOP] = 2, [TTY_PARITY] = 2, [TTY_SIGNALS] = 1, [TTY_BREAK] = 2
    };
    for (int i = 0; i < TTY_SETTING_COUNT; ++i) settings[i] = -1;

    size_t field = 0, value = 0;
    int found = 0;
    while (*text) {
        const char *end = text + strcspn(text, "\376\375");
        if (end != text) {
            if (field >= sizeof slots / sizeof *slots ||
                value >= sizeof *slots / sizeof **slots) return 0;
            enum tty_setting slot = slots[field][value];
            if (slot == TTY_UNSUPPORTED) return 0;
            int n = 0;
            while (text < end) {
                if (*text < '0' || *text > '9') return 0;
                n = n * 10 + (*text++ - '0');
                if (n > maxima[slot]) return 0;
            }
            settings[slot] = n;
            found = 1;
        }
        if (!*end) break;
        if ((unsigned char)*end == 254) {
            ++field;
            value = 0;
        } else ++value;
        text = end + 1;
    }
    return found;
}

static void tty_set_flag(tcflag_t *flags, tcflag_t mask, int enabled)
{
    if (enabled) *flags |= mask;
    else *flags &= ~mask;
}

int jbc_ttyset(const char *token, const char *text)
{
    const struct sequential_file *file = *sequential_slot(token);
    if (!file || !file->stream) return file_result(128);
    int fd = fileno(file->stream);
    struct termios before;
    if (tcgetattr(fd, &before) < 0) return file_result(file_error(errno));

    int s[TTY_SETTING_COUNT];
    if (!parse_tty_settings(text, s) || s[TTY_BAUD] == 0 ||
        (s[TTY_DATA] >= 0 && s[TTY_DATA] < 5) || s[TTY_STOP] == 0 ||
        (s[TTY_TIME] >= 0 && s[TTY_TIME] % 100)) return file_result(32768);

    struct termios next = before;
    if (s[TTY_MODE] >= 0) tty_set_flag(&next.c_lflag, ICANON, s[TTY_MODE] == 0);
    int canonical = (next.c_lflag & ICANON) != 0;
    if (canonical && (s[TTY_MINIMUM] > 0 || s[TTY_TIME] > 0)) return file_result(32768);
    if (!canonical && s[TTY_MINIMUM] >= 0) next.c_cc[VMIN] = (cc_t)s[TTY_MINIMUM];
    if (!canonical && s[TTY_TIME] >= 0) next.c_cc[VTIME] = (cc_t)(s[TTY_TIME] / 100);
    if (s[TTY_ECHO] >= 0) tty_set_flag(&next.c_lflag, ECHO, s[TTY_ECHO]);
    if (s[TTY_SIGNALS] >= 0) tty_set_flag(&next.c_lflag, ISIG, s[TTY_SIGNALS]);
    if (s[TTY_BREAK] >= 0) {
        tty_set_flag(&next.c_iflag, IGNBRK, s[TTY_BREAK] == 0);
        tty_set_flag(&next.c_iflag, BRKINT, s[TTY_BREAK] == 1);
    }
    if (s[TTY_DATA] >= 0) next.c_cflag = (next.c_cflag & ~CSIZE) | tty_data_sizes[s[TTY_DATA] - 5];
    if (s[TTY_STOP] >= 0) tty_set_flag(&next.c_cflag, CSTOPB, s[TTY_STOP] == 2);
    if (s[TTY_PARITY] >= 0) {
        tty_set_flag(&next.c_cflag, PARENB, s[TTY_PARITY] != 0);
        tty_set_flag(&next.c_cflag, PARODD, s[TTY_PARITY] == 2);
    }
    if (s[TTY_BAUD] > 0) {
        speed_t rate = tty_rates[s[TTY_BAUD] - 1];
        if (cfsetispeed(&next, rate) || cfsetospeed(&next, rate)) return file_result(file_error(errno));
    }

    if (tcsetattr(fd, TCSANOW, &next) < 0) return file_result(file_error(errno));
    /* POSIX allows success even when the driver applies only some settings. */
    struct termios actual;
    tcflag_t control_mask = CSIZE | CSTOPB | PARENB;
    if (next.c_cflag & PARENB) control_mask |= PARODD;
    if (tcgetattr(fd, &actual) < 0 ||
        ((next.c_cflag ^ actual.c_cflag) & control_mask) ||
        ((next.c_lflag ^ actual.c_lflag) & (ICANON | ECHO | ISIG)) ||
        ((next.c_iflag ^ actual.c_iflag) & (IGNBRK | BRKINT)) ||
        (!canonical && (next.c_cc[VMIN] != actual.c_cc[VMIN] ||
                        next.c_cc[VTIME] != actual.c_cc[VTIME])) ||
        (s[TTY_BAUD] > 0 && (cfgetispeed(&next) != cfgetispeed(&actual) ||
                            cfgetospeed(&next) != cfgetospeed(&actual)))) {
        (void)tcsetattr(fd, TCSANOW, &before);
        return file_result(32768);
    }
    return file_result(0);
}

int jbc_osread(const char *path, jbc_variable *out)
{
    assign_value(out, "");
    int fd = open_os_file(&path, O_RDONLY | O_NONBLOCK | O_NOCTTY | O_CLOEXEC);
    if (fd < 0) return jbc_os_open_failed(errno);

    struct stat st;
    int status = 0;
    const size_t limit = SIZE_MAX - sizeof(struct jbc_buffer) - 1;
    size_t length = 0, capacity = 0;
    char *contents = NULL;
    if (fstat(fd, &st) < 0) status = file_error(errno);
    else if (!S_ISREG(st.st_mode)) status = 32768;
    while (!status) {
        char block[4096];
        ssize_t count = read(fd, block, sizeof block);
        if (count < 0 && errno == EINTR) continue;
        if (count < 0) {
            status = file_error(errno);
            break;
        }
        if (!count) break;
        size_t added = (size_t)count;
        if (added > limit - length) {
            status = 32768;
            break;
        }
        size_t needed = length + added;
        if (needed > capacity) {
            size_t grown = needed <= limit / 2 ? 2 * needed : needed;
            char *larger = realloc(contents, grown);
            if (!larger) {
                status = 32768;
                break;
            }
            contents = larger;
            capacity = grown;
        }
        memcpy(contents + length, block, added);
        length = needed;
    }
    if (close(fd) && !status) status = file_error(errno);

    if (!status && length) {
        if (contents[length - 1] == '\n') --length;
        char *value = allocate(length);
        /* Line feeds become field marks, as TAFC PB201214 reads a file
           (tests/tafc/osread-line-feeds.b); carriage returns stay. */
        for (size_t i = 0; i < length; ++i)
            value[i] = contents[i] == '\n' ? (char)254 : contents[i];
        assign_value(out, finish_bytes(value, length));
    }
    free(contents);
    return file_result(status);
}

int jbc_readseq(const char *token, jbc_variable *out)
{
    struct sequential_file *file = *sequential_slot(token);
    if (!file || !file->stream) {
        assign_value(out, "");
        return no_sequential();
    }
    if (file->access == SEQ_WRITE_ONLY) {
        assign_value(out, "");
        return file_result(24576);
    }
    FILE *in = sequential_stream(file);
    /* READSEQ takes up to the record size, 1024 bytes unless IOCTL command
       62 changed it, and stops after a line end before that; what is left
       of a longer line is the next read. Without delimiters (command 60)
       a line end is data. TAFC PB201214, tests/tafc/sequential-record-size.b. */
    char *record = allocate(file->record_size);
    size_t length = 0, taken = 0;
    int ch = 0, cut = 0;
    /* The line ends at byte 0, as TAFC PB201214 reads it (tests/tafc/nul-io.b). */
    while (taken < file->record_size && (ch = fgetc(in)) != EOF) {
        if (ch == '\n' && !file->no_delimiter) break;
        ++taken;
        if (ch == 0 && !file->no_delimiter) cut = 1;
        if (!cut) record[length++] = (char)ch;
    }
    if (ferror(in)) {
        assign_value(out, "");
        return file_result(32768);
    }
    /* At the end the variable keeps its value, SETTING is 32768 and
       STATUS() 1 (TAFC PB201214, tests/tafc/sequential-status.b). */
    if (ch == EOF && !taken) return file_result(128), seq_failed(128, 32768, 1);
    finish_bytes(record, length);
    assign_value(out, record);
    return file_result(0);
}

static int parse_byte_offset(const char *value, off_t *position)
{
    struct decimal n;
    if (!parse_decimal(value, &n) || n.sign < 0 || n.places) return 0;
    errno = 0;
    intmax_t number = strtoimax(value, NULL, 10);
    *position = (off_t)number;
    return !errno && (intmax_t)*position == number;
}

static int read_sequential_block(FILE *in, uintmax_t requested, int os_block, jbc_variable *out)
{
    if (!requested) return 0;
    off_t position = ftello(in);
    struct stat info;
    if (position < 0 || fstat(fileno(in), &info)) return file_error(errno);
    if (position >= info.st_size) {
        if (os_block) assign_value(out, "");
        return os_block ? 0 : 128;
    }
    /* Bound allocation by the bytes left in an open regular file. */
    uintmax_t remaining = (uintmax_t)(info.st_size - position);
    size_t amount = (size_t)(remaining < requested ? remaining : requested);
    if (amount >= SIZE_MAX - sizeof(struct jbc_buffer)) return 32768;
    char *value = allocate(amount);
    size_t length = fread(value, 1, amount, in);
    if (ferror(in)) return file_error(errno);
    if (os_block) {
        for (size_t i = 0; i < length; ++i)
            if (!value[i]) value[i] = (char)128;
    }
    /* READBLK takes THEN with the bytes that are left when they are fewer
       than it asked for (TAFC PB201214, tests/tafc/sequential-status.b). */
    assign_value(out, finish_bytes(value, length));
    return 0;
}

int jbc_readblk(const char *token, const char *size, jbc_variable *out,
                const char *source, int line, int column)
{
    if (!*token || !*size)
        numeric_error(source, line, column, "READBLK requires nonempty handle and block size");
    struct decimal n;
    if (!parse_decimal(size, &n) || n.sign <= 0 || n.places)
        numeric_error(source, line, column, "READBLK requires a positive integer block size");
    errno = 0;
    uintmax_t requested = strtoumax(size, NULL, 10);
    if (errno || requested > SIZE_MAX)
        numeric_error(source, line, column, "READBLK block size out of range");

    struct sequential_file *file = *sequential_slot(token);
    if (!file || !file->stream) {
        assign_value(out, "");
        return no_sequential();
    }
    if (file->access == SEQ_WRITE_ONLY) {
        assign_value(out, "");
        return file_result(24576);
    }
    FILE *in = sequential_stream(file);
    int status = file_result(read_sequential_block(in, requested, 0, out));
    /* At the end the variable keeps its value, as READSEQ's does. */
    return status == 128 ? seq_failed(128, 32768, 1) : status;
}

int jbc_osbread(const char *token, const char *offset, const char *size, jbc_variable *out)
{
    assign_value(out, "");
    struct sequential_file *file = *sequential_slot(token);
    if (!file || !file->stream) return file_result(128);
    if (file->access == SEQ_WRITE_ONLY) return file_result(24576);

    struct decimal n;
    if (!parse_decimal(size, &n) || n.sign < 0 || n.places) return file_result(32768);
    errno = 0;
    uintmax_t requested = strtoumax(size, NULL, 10);
    if (errno || requested > SIZE_MAX) return file_result(32768);

    off_t position = 0;
    if (offset && !parse_byte_offset(offset, &position)) return file_result(32768);
    FILE *in = sequential_stream(file);
    if (offset && fseeko(in, position, SEEK_SET)) return file_result(file_error(errno));
    clearerr(in);
    return file_result(read_sequential_block(in, requested, 1, out));
}

static int writable_sequential(struct sequential_file *file)
{
    if (!file) return 128;
    if (file->access == SEQ_READ_ONLY) return 24576;
    if (file->stream) return 0;
    return open_sequential(&file->token, file->access, 1, 0, 0, &file->stream);
}

/* OSBWRITE writes byte 128 as byte 0. OSWRITE writes every byte as it is
   and ends the file with a newline: one is added to text that does not end
   with it, in place of a field mark the text ends with (TAFC PB201214,
   tests/tafc/os-file-status.b). */
static int write_os_bytes(FILE *out, const char *value, int whole_file)
{
    size_t remaining = jbc_size(value);
    int ending = 0;
    if (whole_file && remaining && value[remaining - 1] != '\n') {
        ending = 1;
        if ((unsigned char)value[remaining - 1] == 254) --remaining;
    }
    while (remaining) {
        unsigned char bytes[4096];
        size_t length = remaining < sizeof bytes ? remaining : sizeof bytes;
        for (size_t i = 0; i < length; ++i) {
            unsigned char byte = (unsigned char)value[i];
            bytes[i] = byte == 128 && !whole_file ? 0 : byte;
        }
        if (fwrite(bytes, 1, length, out) != length) return file_error(errno);
        value += length;
        remaining -= length;
    }
    if (ending && fputc('\n', out) == EOF) return file_error(errno);
    return fflush(out) ? file_error(errno) : 0;
}

int jbc_osbwrite(const char *token, const char *offset, const char *value, int nodelay)
{
    struct sequential_file *file = *sequential_slot(token);
    if (!file || !file->stream) return file_result(128);
    if (file->access == SEQ_READ_ONLY) return file_result(24576);

    off_t position = 0;
    if (offset && !parse_byte_offset(offset, &position)) return file_result(32768);
    FILE *out = sequential_stream(file);
    /* Positioning also synchronizes stdio after a buffered read. */
    if (fseeko(out, position, offset ? SEEK_SET : SEEK_CUR)) return file_result(file_error(errno));
    clearerr(out);
    int status = write_os_bytes(out, value, 0);
    if (!status && nodelay && fsync(fileno(out))) status = file_error(errno);
    return file_result(status);
}

int jbc_oswrite(const char *path, const char *value, int append)
{
    int flags = O_WRONLY | O_NONBLOCK | O_NOCTTY | O_CLOEXEC;
    if (append) flags |= O_APPEND;
    int fd = open_os_file(&path, flags);
    if (fd < 0 && file_error(errno) == 128) fd = open(path, flags | O_CREAT, 0666);
    if (fd < 0) return jbc_os_open_failed(errno);

    struct stat info;
    int status = 0;
    FILE *out = NULL;
    if (fstat(fd, &info) < 0) status = file_error(errno);
    else if (!S_ISREG(info.st_mode)) status = 32768;
    else if (flock(fd, LOCK_EX | LOCK_NB) < 0 && (errno != EWOULDBLOCK || !open_in_this_process(fd)))
        status = errno == EWOULDBLOCK ? JBC_LOCKED : file_error(errno);
    else if (!(out = fdopen(fd, append ? "ab" : "wb"))) status = file_error(errno);
    if (!out) {
        close(fd);
        return file_result(status);
    }

    if (!append && ftruncate(fd, 0)) status = file_error(errno);
    if (!status) status = write_os_bytes(out, value, 1);
    if (fclose(out) && !status) status = file_error(errno);
    return file_result(status);
}

/* The error of an unlink that failed. A directory is EISDIR, the error
   Linux gives and STATUS() has in TAFC PB201214; other systems say EPERM. */
static int unlink_error(const char *path, int error)
{
    struct stat info;
    return error == EPERM && !lstat(path, &info) && S_ISDIR(info.st_mode) ? EISDIR : error;
}

int jbc_osdelete(const char *path)
{
    if (unlink(path) == 0) return file_result(0);

    int missing = errno, error = unlink_error(path, missing);
    const char *directories = os_search_path(path, missing);
    const char *candidate;
    while ((candidate = next_os_path(path, &directories))) {
        if (unlink(candidate) == 0) return file_result(0);
        error = unlink_error(candidate, errno);
        if (file_error(error) != 128) break;
    }
    /* 128 for SETTING when the file is missing, and the system's error
       number in STATUS() (TAFC PB201214, tests/tafc/sequential-status.b). */
    int status = file_result(file_error(error));
    return seq_failed(status, status, error);
}

/* DELETESEQ removes the file named by a directory and an item, or by a path. */
int jbc_deleteseq(const char *path, const char *name)
{
    if (name) path = jbc_concat(jbc_concat(path, "/"), name);
    if (unlink(path) == 0) return file_result(0);
    /* STATUS() is the system's error number, 2 for a missing file (TAFC
       PB201214, tests/tafc/sequential-status.b). */
    int error = unlink_error(path, errno), status = file_result(file_error(error));
    return seq_failed(status, status, error);
}

int jbc_createseq(const char *token, const char *source, int line, int column)
{
    (void)source, (void)line, (void)column;
    /* TAFC PB201214 (tests/tafc/sequential-status.b): a variable that holds
       no handle, and a handle that is open already, take ELSE with STATUS()
       0 and SETTING left alone; a second pending handle on a file that was
       created meanwhile opens it and takes THEN. */
    struct sequential_file *file = *token ? *sequential_slot(token) : NULL;
    if (!file || file->stream) return file_result(0), seq_failed(32768, -2, 0);
    int status = writable_sequential(file);
    if (status == 32768 && file->access != SEQ_READ_ONLY)
        status = open_sequential(&file->token, file->access, 0, 0, 0, &file->stream);
    return file_result(status);
}

int jbc_seek(const char *token, const char *offset, const char *origin,
             const char *source, int line, int column)
{
    if (!*token || !*offset || !*origin)
        numeric_error(source, line, column, "SEEK requires nonempty handle, offset and origin");
    struct sequential_file *file = *sequential_slot(token);
    if (!file || !file->stream) return no_sequential();
    struct decimal n;
    if (!parse_decimal(origin, &n) || n.places || n.sign < 0 || n.digits > 1)
        return file_result(32768);
    int relative = n.digits ? *n.whole - '0' : 0;
    if (relative > 2 || !parse_decimal(offset, &n)) return file_result(32768);
    /* TAFC PB201214 takes THEN for every numeric offset
       (tests/tafc/seek-offsets.b): a fraction is cut off, a position before
       the start leaves the file where it is, and one too large to hold is
       the end of the file. */
    intmax_t delta = strtoimax(offset, NULL, 10);

    FILE *stream = sequential_stream(file);
    off_t base = 0;
    if (relative == 1) {
        base = ftello(stream);
        if (base < 0) return file_result(file_error(errno));
    } else if (relative == 2) {
        struct stat st;
        if (fstat(fileno(stream), &st)) return file_result(file_error(errno));
        base = st.st_size;
    }
    /* A SEEK that works leaves STATUS() as it was. */
    if (delta < -(intmax_t)base) return keep_file_status(0);
    /* A position past what the file system counts is the end of the file. */
    int past = delta > INTMAX_MAX - base;
    intmax_t position = past ? 0 : base + delta;
    off_t target = (off_t)position;
    int failed = past || target != position ? fseeko(stream, 0, SEEK_END)
                                            : fseeko(stream, target, SEEK_SET);
    return failed ? file_result(file_error(errno)) : keep_file_status(0);
}

int jbc_flushseq(const char *token, const char *source, int line, int column)
{
    (void)source, (void)line, (void)column;
    struct sequential_file *file = *sequential_slot(token);
    if (!file || !file->stream) return no_sequential();
    return file_result(fflush(sequential_stream(file)) ? file_error(errno) : 0);
}

void jbc_timeout(const char *token, const char *seconds, const char *source, int line, int column)
{
    const struct sequential_file *file = *sequential_slot(token);
    if (!file)
        tafc_runtime_error("NOT_FILE_VAR", "Variable is not an opened file descriptor", NULL, source,
                           line, column);
    if (!file->stream)
        numeric_error(source, line, column, "TIMEOUT requires an open sequential handle");

    struct decimal duration;
    if (!parse_decimal(seconds, &duration) || duration.sign < 0)
        numeric_error(source, line, column, "TIMEOUT requires nonnegative decimal seconds");
    if (isatty(fileno(file->stream)))
        numeric_error(source, line, column, "TIMEOUT is unavailable on terminal handles");

    /* Regular files return data or EOF without waiting for incoming bytes. */
}

int jbc_nobuf(const char *token)
{
    struct sequential_file *file = *sequential_slot(token);
    /* A pending handle holds no file (NOT_FILE_VAR), and an open one takes
       THEN whether it was used or not, with STATUS() as it was (TAFC
       PB201214, tests/tafc/sequential-status.b, runtime-errors-sequential.b). */
    if (!file || !file->stream) return no_sequential();
    /* C only permits changing the buffering before using the stream. */
    if (file->buffering == SEQ_PRISTINE && !setvbuf(file->stream, NULL, _IONBF, 0))
        file->buffering = SEQ_UNBUFFERED;
    return keep_file_status(0);
}

int jbc_weofseq(const char *token)
{
    struct sequential_file *file = *sequential_slot(token);
    /* A pending handle, from an OPENSEQ that took ELSE, holds no file until
       a write makes it (TAFC PB201214, tests/tafc/runtime-errors*.b). */
    if (!file || !file->stream) return no_sequential();
    /* On a READONLY handle it does nothing and takes THEN (TAFC PB201214,
       tests/tafc/sequential-status.b). */
    if (file->access == SEQ_READ_ONLY) return file_result(0);
    int status = writable_sequential(file);
    if (status) return file_result(status);
    FILE *out = sequential_stream(file);
    /* Discard prefetched input so a later READSEQ sees the new EOF. */
    off_t position = ftello(out);
    if (position < 0 || fflush(out) || ftruncate(fileno(out), position) ||
        fseeko(out, position, SEEK_SET)) return file_result(file_error(errno));
    return file_result(0);
}

static int write_sequential(const char *token, const char *value, int append, int flush, int newline)
{
    struct sequential_file *file = *sequential_slot(token);
    if (!file) return -1;
    /* WRITEBLK does not make the file of a pending handle (TAFC PB201214,
       tests/tafc/writeblk-pending.b). */
    if (!newline && !file->stream) return -1;
    int pending = !file->stream;
    int status = writable_sequential(file);
    /* A pending handle whose file cannot be made holds no file (TAFC
       PB201214, tests/tafc/runtime-errors*.b). */
    if (status && pending && status != 24576) return -1;
    if (status) return status;
    FILE *out = sequential_stream(file);
    /* Positioning synchronizes stdio after a buffered read. */
    size_t length = jbc_size(value);
    /* After IOCTL command 60 a line gets no end mark. */
    if (file->no_delimiter) newline = 0;
    if (fseeko(out, 0, append ? SEEK_END : SEEK_CUR) ||
        fwrite(value, 1, length, out) != length || (newline && fputc('\n', out) == EOF) ||
        fflush(out))
        return file_error(errno);
    if (flush && fsync(fileno(out))) return file_error(errno);
    return 0;
}

int jbc_writeseq(const char *token, const char *value, int append, int flush)
{
    int status = write_sequential(token, value, append, flush, 1);
    if (status == -1) return no_sequential();
    file_result(status);
    /* A write to a READONLY handle takes ELSE, with ON ERROR there or not,
       and leaves the system's EACCES in STATUS() (TAFC PB201214,
       tests/tafc/sequential-status.b, sequential-arms.b). */
    return status == 24576 ? seq_failed(128, status, EACCES) : status;
}

int jbc_writeblk(const char *token, const char *value, const char *source, int line, int column)
{
    if (!*token || !jbc_size(value))
        numeric_error(source, line, column, "WRITEBLK requires nonempty handle and data");
    int status = write_sequential(token, value, 0, 0, 0);
    if (status == -1) return no_sequential();
    /* WRITEBLK leaves STATUS() as it was, on a READONLY handle too. */
    return status && status != 24576 ? file_result(status) : keep_file_status(status);
}

int jbc_closeseq(jbc_variable *slot)
{
    const struct sequential_file *pending = *sequential_slot(slot->value);
#ifdef JBC_UTF
    /* In a unit test, closing a file the target never opened, or one its
       OPENSEQ did not find, does nothing. */
    if (!pending) return 1;
    if (!pending->stream) {
        release_sequential(slot->value);
        return 1;
    }
#endif
    if (!pending) return !no_sequential();
    if (!pending->stream) {
        release_sequential(slot->value);
        return !no_sequential();
    }
    int status = release_sequential(slot->value);
    assign_value(slot, "");
    return file_succeeded(status ? 32768 : 0);
}
#endif

/* STATUS attributes use their one-based jBC positions. */
enum { STATUS_ATTRIBUTES = 31 };

#if defined(JBC_SEQUENTIAL) || defined(JBC_DISK_FILES)
static int status_timestamp(jbc_variable *attrs, time_t stamp)
{
    struct tm t;
    if (!localtime_r(&stamp, &t) || t.tm_year < 1 - 1900 || t.tm_year > 9999 - 1900)
        return 32768;
    attrs[0].value = size_value(t.tm_hour * 3600 + t.tm_min * 60 + t.tm_sec);
    attrs[1].value = internal_date(t.tm_year + 1900, t.tm_yday + 1);
    return 0;
}
#endif

#ifdef JBC_DISK_FILES
/* STATUS of a file on disk, as TAFC PB201214 gives it (observed
   2026-12-03): 30 attributes and an empty one after them. 5 to 18 come
   from the file system, with the whole mode in octal; 20 and 27 are the
   path the file was found by, `./name` in the working directory; 21 is the
   type; 22 the modulo, or the internal and the external modulos of a JR
   file; 23 the frame size in units of 4096; 30 the owner's name. The
   others are 0. FILEINFO gives the same without the empty last one. */
static const char *disk_status(struct hashed_file *h, int empty_last)
{
    enum { COUNT = 31 };
    jbc_variable attrs[COUNT + 1] = {{0}};
    struct stat st;
    if (fstat(h->fd, &st)) return NULL;
    for (int i = 1; i < COUNT; ++i) attrs[i].value = "0";
    attrs[COUNT].value = "";
    char *mode = allocate(12);
    snprintf(mode, 12, "%o", (unsigned)st.st_mode);
    attrs[5].value = mode;
    attrs[6].value = size_value((uintmax_t)st.st_size);
    attrs[7].value = size_value(st.st_nlink);
    attrs[8].value = size_value(st.st_uid);
    attrs[9].value = size_value(st.st_gid);
    attrs[10].value = size_value(st.st_ino);
    attrs[11].value = size_value((uintmax_t)st.st_dev);
    if (status_timestamp(attrs + 13, st.st_atime) || status_timestamp(attrs + 15, st.st_mtime)
        || status_timestamp(attrs + 17, st.st_ctime))
        return NULL;
    attrs[20].value = attrs[27].value = h->found ? jbc_concat(h->found, "") : h->path;
    attrs[21].value = hashed_type(h);
    if (h->type == 'R') {
        const char *modulos = "";
        for (int i = 0; i < h->internals; ++i)
            modulos = jbc_concat(jbc_concat(modulos, i ? "," : ""), size_value(h->internal[i]));
        for (int i = 0; i < h->externals; ++i)
            modulos = jbc_concat(jbc_concat(modulos, i ? "," : " "), size_value(h->external[i]));
        /* FILEINFO gives the first internal modulo alone (observed
           2026-12-03, tests/hashed/status.b). */
        attrs[22].value = empty_last ? modulos : size_value(h->internal[0]);
        attrs[23].value = "1";
    } else if (h->type != 'U') {
        attrs[22].value = size_value(h->groups);
        attrs[23].value = size_value(h->frame_size / HASHED_PAGE);
    }
    struct passwd *owner = getpwuid(st.st_uid);
    if (owner) attrs[30].value = jbc_concat(owner->pw_name, "");
    const char *out = "";
    for (int i = 1; i <= COUNT - !empty_last; ++i)
        out = jbc_concat(jbc_concat(out, i > 1 ? "\376" : ""), attrs[i].value);
    return out;
}
#endif

#ifdef JBC_SEQUENTIAL

static const char *sequential_path(const char *path)
{
    if (*path == '/') return path;
    const char *cwd = working_directory();
    if (!cwd) return NULL;
    const char *separator = strcmp(cwd, "/") ? "/" : "";
    return jbc_concat(jbc_concat(cwd, separator), path);
}

static int sequential_status(const char *handle, jbc_variable *attrs)
{
    struct sequential_file *file = *sequential_slot(handle);
    if (!file || !file->stream) return 128;
    FILE *stream = sequential_stream(file);
    struct stat st;
    if (fstat(fileno(stream), &st)) return file_error(errno);
    off_t pos = ftello(stream);
    if (pos < 0) return file_error(errno);

    attrs[1].value = size_value((uintmax_t)pos);
    attrs[2].value = feof(stream) ? "1" : "0";
    attrs[3].value = ferror(stream) ? "1" : "0";
    attrs[4].value = size_value(pos < st.st_size ? (uintmax_t)(st.st_size - pos) : 0);
    char *mode = allocate(4);
    snprintf(mode, 5, "%o", (unsigned)st.st_mode & 07777);
    attrs[5].value = mode;
    attrs[6].value = size_value((uintmax_t)st.st_size);
    attrs[7].value = size_value(st.st_nlink);
    attrs[8].value = size_value(st.st_uid);
    attrs[9].value = size_value(st.st_gid);
    attrs[10].value = size_value(st.st_ino);
    attrs[11].value = size_value(st.st_dev);
    attrs[12].value = size_value(st.st_rdev);
    if (status_timestamp(attrs + 13, st.st_atime) ||
        status_timestamp(attrs + 15, st.st_mtime) ||
        status_timestamp(attrs + 17, st.st_ctime)) return 32768;
    attrs[19].value = "0";
    attrs[20].value = sequential_path(file->token);
    if (!attrs[20].value) return file_error(errno);
    attrs[21].value = "SEQ";
    /* No modulo or separation: 0, as TAFC PB201214 gives a sequential file. */
    attrs[22].value = attrs[23].value = "0";
    return 0;
}
#endif

/* The STATUS statement's fields of an open file, for it and for FILEINFO.
   Fields 24 to 26, 28 and 29 are 0, 27 is the path of field 20, 30 the
   user and 31 empty, as TAFC PB201214 gives them (tests/tafc/
   status-fields.b). */
static int status_fields(const char *handle, jbc_variable *attrs)
{
    for (int i = 1; i <= STATUS_ATTRIBUTES; ++i) attrs[i].value = "";
    struct memory_file *file = file_for(handle);
    int status = 128;
    if (file) {
        size_t bytes = 0;
        for (struct memory_record *r = file->records; r; r = r->next) bytes += strlen(r->value);
        attrs[6].value = size_value(bytes);
        attrs[20].value = file->name;
        attrs[21].value = "MEMORY";
#ifdef JBC_DISK_FILES
        if (file->disk) {
            attrs[6].value = size_value(hashed_size(file->disk));
            attrs[21].value = hashed_type(file->disk);
        }
#endif
        status = 0;
    }
#ifdef JBC_SEQUENTIAL
    else status = sequential_status(handle, attrs);
#endif
    if (status) return status;
    attrs[24].value = attrs[25].value = attrs[26].value = "0";
    attrs[27].value = attrs[20].value;
    attrs[28].value = attrs[29].value = "0";
#ifdef JBC_SESSION
    attrs[30].value = jbc_login_name();
#endif
    return 0;
}

int jbc_file_status(const char *handle, jbc_variable *out, jbc_variable *setting,
                    const char *source, int line, int column)
{
#ifndef JBC_UTF
    /* In a unit test, STATUS of a file the target never opened (its OPF
       stubbed) takes ELSE, as other reads of one do. */
    if (!*handle)
        tafc_runtime_error("NOT_FILE_VAR", "Variable is not an opened file descriptor", NULL, source,
                           line, column);
#endif
    jbc_variable attrs[STATUS_ATTRIBUTES + 1] = {{0}};
    int status = status_fields(handle, attrs);
#ifndef JBC_UTF
    /* A handle that holds neither kind of open file, a pending one among
       them, stops (TAFC PB201214, tests/tafc/runtime-errors*.b). */
    if (status == 128)
        tafc_runtime_error("NOT_FILE_VAR", "Variable is not an opened file descriptor", NULL, source,
                           line, column);
#endif
    const int bounds[] = {STATUS_ATTRIBUTES};
    const char *value = status ? "" : matbuild(attrs, 1, bounds, NULL, NULL, "\376", "STATUS", 0,
                                                   source, line, column);
#ifdef JBC_DISK_FILES
    /* SETTING stays as it was. */
    struct memory_file *file = file_for(handle);
    if (file && file->disk) {
        value = disk_status(file->disk, 1);
        assign_value(out, value ? value : "");
        return file_succeeded(value ? 0 : 32768);
    }
#endif
    assign_value(out, value);
    if (setting) assign_value(setting, size_value((size_t)status));
    return file_succeeded(status);
}

const char *jbc_jbasecoredump(const char *suffix, const char *mode, const char *file, int line, int column)
{
    (void)suffix;
    (void)mode;
    numeric_error(file, line, column, "JBASECOREDUMP requires an application snapshot backend");
    return "";
}

const char *jbc_validate_product_license(const char *product, const char *file, int line,
                                         int column)
{
    (void)product;
    numeric_error(file, line, column, "VALIDATE_PRODUCT_LICENSE requires a licensing backend");
    return "";
}

/* DATELOCALETOGREGORIAN and DATEGREGORIANTOLOCALE(date, format, calendar,
   format, locale) convert between calendars in R19. Neither the guide nor
   the PB201214 headers define them; they parse and report when reached. */
const char *jbc_datelocaletogregorian(const char *date, const char *from, const char *calendar,
                                      const char *to, const char *locale,
                                      const char *file, int line, int column)
{
    (void)date; (void)from; (void)calendar; (void)to; (void)locale;
    numeric_error(file, line, column, "DATELOCALETOGREGORIAN requires a calendar backend");
    return "";
}

const char *jbc_dategregoriantolocale(const char *date, const char *from, const char *calendar,
                                      const char *to, const char *locale,
                                      const char *file, int line, int column)
{
    (void)date; (void)from; (void)calendar; (void)to; (void)locale;
    numeric_error(file, line, column, "DATEGREGORIANTOLOCALE requires a calendar backend");
    return "";
}

/* Base64 as TAFC PB201214 writes it (tests/tafc/crypt-base64.b): the
   standard alphabet with = padding and no line breaks. */
static const char *base64_encode(const char *value)
{
    static const char alphabet[] =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    size_t length = jbc_size(value);
    if (length > (SIZE_MAX - sizeof(struct jbc_buffer) - 1) / 4 * 3 - 2)
        fail("value is too large");
    char *out = allocate((length + 2) / 3 * 4), *write = out;
    const unsigned char *in = (const unsigned char *)value;
    for (size_t i = 0; i < length; i += 3) {
        unsigned long bits = (unsigned long)in[i] << 16;
        if (i + 1 < length) bits |= (unsigned long)in[i + 1] << 8;
        if (i + 2 < length) bits |= in[i + 2];
        *write++ = alphabet[bits >> 18 & 63];
        *write++ = alphabet[bits >> 12 & 63];
        *write++ = i + 1 < length ? alphabet[bits >> 6 & 63] : '=';
        *write++ = i + 2 < length ? alphabet[bits & 63] : '=';
    }
    return finish_bytes(out, (size_t)(write - out));
}

/* Decoding skips every byte outside the alphabet, = included, and reads
   the rest as one stream of 6-bit groups, as TAFC does: 'YQ==YQ==' is
   61 06 10 and leftover bits are dropped. The result can hold byte 0. */
static const char *base64_decode(const char *value)
{
    size_t length = jbc_size(value), used = 0;
    char *out = allocate(length / 4 * 3 + 2);
    unsigned long bits = 0;
    int count = 0;
    for (size_t i = 0; i < length; ++i) {
        unsigned char c = (unsigned char)value[i];
        int digit = c >= 'A' && c <= 'Z' ? c - 'A' : c >= 'a' && c <= 'z' ? c - 'a' + 26
                  : c >= '0' && c <= '9' ? c - '0' + 52 : c == '+' ? 62 : c == '/' ? 63 : -1;
        if (digit < 0) continue;
        bits = (bits << 6 | (unsigned long)digit) & 0xFFFFFF;
        count += 6;
        if (count >= 8) {
            count -= 8;
            out[used++] = (char)(bits >> count & 255);
        }
    }
    return finish_bytes(out, used);
}

/* ROT13 rotates ASCII letters. XOR11 XORs byte i (from 0) with the first
   key byte modulo 11 plus i, modulo 32, as TAFC PB201214 does; it is its
   own inverse. */
static const char *crypt_bytes(const char *value, const char *key, int64_t method)
{
    size_t length = jbc_size(value);
    unsigned seed = jbc_size(key) ? (unsigned char)*key % 11u : 0;
    char *out = allocate(length);
    for (size_t i = 0; i < length; ++i) {
        unsigned char byte = (unsigned char)value[i];
        if (method == 2) byte ^= (unsigned char)((seed + i) % 32);
        else if (byte >= 'A' && byte <= 'Z') byte = 'A' + (byte - 'A' + 13) % 26;
        else if (byte >= 'a' && byte <= 'z') byte = 'a' + (byte - 'a' + 13) % 26;
        out[i] = (char)byte;
    }
    return finish_bytes(out, length);
}

/* SHA-256 (FIPS 180-4) of the value's bytes: the 32-byte digest. */
static const char *sha256_digest(const char *value)
{
    static const uint32_t k[64] = {
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    };
    uint32_t h[8] = {0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                     0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};
    size_t length = jbc_size(value);
    size_t total = (length + 9 + 63) / 64 * 64;
    unsigned char *data = calloc(total, 1);
    if (!data) fail("out of memory");
    memcpy(data, value, length);
    data[length] = 0x80;
    uint64_t bits = (uint64_t)length * 8;
    for (int i = 0; i < 8; ++i) data[total - 1 - i] = (unsigned char)(bits >> (8 * i));
#define ROTR(x, n) ((x) >> (n) | (x) << (32 - (n)))
    for (size_t block = 0; block < total; block += 64) {
        uint32_t w[64];
        for (int i = 0; i < 16; ++i)
            w[i] = (uint32_t)data[block + 4 * i] << 24 | (uint32_t)data[block + 4 * i + 1] << 16
                 | (uint32_t)data[block + 4 * i + 2] << 8 | data[block + 4 * i + 3];
        for (int i = 16; i < 64; ++i) {
            uint32_t s0 = ROTR(w[i - 15], 7) ^ ROTR(w[i - 15], 18) ^ (w[i - 15] >> 3);
            uint32_t s1 = ROTR(w[i - 2], 17) ^ ROTR(w[i - 2], 19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16] + s0 + w[i - 7] + s1;
        }
        uint32_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
        for (int i = 0; i < 64; ++i) {
            uint32_t t1 = hh + (ROTR(e, 6) ^ ROTR(e, 11) ^ ROTR(e, 25)) + ((e & f) ^ (~e & g)) + k[i] + w[i];
            uint32_t t2 = (ROTR(a, 2) ^ ROTR(a, 13) ^ ROTR(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
            hh = g; g = f; f = e; e = d + t1; d = c; c = b; b = a; a = t1 + t2;
        }
        h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
    }
#undef ROTR
    free(data);
    char *out = allocate(32);
    for (int i = 0; i < 32; ++i) out[i] = (char)(h[i / 4] >> (24 - 8 * (i % 4)));
    return finish_bytes(out, 32);
}

/* JBASE_CRYPT_ROT13 (1), XOR11 (2), BASE64 (4) and JBASE_SECUREHASH_SHA256
   (32) from PB201214's JBC.h.
   The BASE64 mask bit (0x40000000) adds Base64 after ENCRYPT's method and
   removes it before DECRYPT's. */
const char *jbc_crypt(const char *value, const char *key, const char *method, int decrypt,
                      const char *file, int line, int column)
{
    enum { ROT13 = 1, XOR11 = 2, BASE64 = 4, SHA256 = 32 };
    const int64_t base64_mask = 0x40000000;
    int64_t code = truncated(method, file, line, column);
    int masked = code >= 0 && (code & base64_mask);
    int64_t algorithm = masked ? code & ~base64_mask : code;
    if (algorithm != ROT13 && algorithm != XOR11 && algorithm != BASE64
        && (algorithm != SHA256 || decrypt))
        numeric_error(file, line, column, decrypt ? "DECRYPT requires a backend for this method"
                                                  : "ENCRYPT requires a backend for this method");
    /* JBASE_SECUREHASH_SHA256 (32) hashes, ignoring the key, as TAFC
       PB201214 does (tests/tafc/encrypt-sha256.b). */
    if (algorithm == SHA256) {
        value = sha256_digest(value);
        return masked ? base64_encode(value) : value;
    }
    if (decrypt && masked) value = base64_decode(value);
    if (algorithm == BASE64) value = decrypt ? base64_decode(value) : base64_encode(value);
    else value = crypt_bytes(value, key, algorithm);
    if (!decrypt && masked) value = base64_encode(value);
    return value;
}

/* UTF.method(arguments): the T24 unit-test framework that *.tut tests
   drive (TUT.md). UTF has no reference implementation, so what each method
   does is inferred from how the tests use it. A UTF argument is a scalar
   by reference, or a whole matrix (scalar NULL); by_value marks an
   expression, whose temporary the call copies before keeping it. */
#ifdef JBC_UTF
#include <setjmp.h>

/* Generated beside the routines: runs the named target with the
   parameters and returns 1, or 0 when no routine of the program has that
   name, or -1 when the parameters do not fit its arguments. Missing
   trailing parameters are passed empty (inferred). */
int jbc_utf_call_target(const char *name, int count, const jbc_utf_argument *params,
                        const char **result);

/* A stub for a routine the target calls (UTF.addStub). Each
   addStubParam describes the next parameter: the value the call must
   pass, or any() or matches(pattern), and the value it returns there, or
   same(). A stub answers once unless setRepeatable; a call takes the first
   stub of its name that matches and is not used up (inferred). */
struct utf_change {
    jbc_variable *variable; /* addStubCommonChange */
    char *accessor;         /* addStubPropertyChange: the set accessor */
    char *value;
    char *file;             /* addStubWriteDone: the record it writes */
    char *key;
    jbc_matrix matrix;      /* addStubCommonChange on a COMMON matrix */
};

struct utf_stub {
    char *name;
    char **expected, **returned;
    int count, invocations, repeatable;
    char *result; /* setStubReturnValue */
    struct utf_change *changes;
    int change_count;
    struct utf_change *conditions; /* addStubPropertyCondition: get accessors,
                                      addStubCommonCondition: variables */
    int condition_count;
    int stopping; /* setStopping: the call ends the target's run */
};

/* The test's state. Text is copied with malloc, outside the collector. */
static struct {
    char *target;
    jbc_utf_argument *params;
    int count, capacity;
    int runs, assertions, failures;
    char *failure;     /* the first failing check */
    char *unsupported; /* the first UTF method jbcc can't run yet */
    struct utf_stub *stubs;
    int stub_count, ignore_missing;
    struct utf_calls { char *name; int count; } *calls; /* by routine name */
    int call_count;
    jmp_buf stop; /* where a stopping stub ends the run */
    int running;
    char *exception; /* TF.ErrorHandling's T24Exception */
} utf;

/* any(), same() and matches(pattern) as values: ESC and a tag. */
#define UTF_MARK "\033UTF."
static const char utf_any[] = UTF_MARK "any";
static const char utf_same[] = UTF_MARK "same";
static const char utf_matches[] = UTF_MARK "matches:";
static const char utf_contains[] = UTF_MARK "contains:";
static const char utf_greater[] = UTF_MARK "greaterThan:";
static const char utf_less[] = UTF_MARK "lessThan:";
static const char utf_starts[] = UTF_MARK "startsWith:";
static const char utf_ends[] = UTF_MARK "endsWith:";

static char *utf_copy(const char *text)
{
    char *copy = malloc(strlen(text) + 1);
    if (!copy) fail("out of memory");
    return strcpy(copy, text);
}

static const char *utf_value(const jbc_utf_argument *argument)
{
    if (!argument->scalar) return "";
    return argument->scalar->value ? argument->scalar->value : "";
}

/* A name such as Etext or R.NEW: a letter, then letters, digits and dots. */
static int utf_property_name(const char *name)
{
    if (!ascii_alpha((unsigned char)*name)) return 0;
    for (const char *c = name; *c; ++c)
        if (!ascii_alpha((unsigned char)*c) && !ascii_digit((unsigned char)*c) && *c != '.') return 0;
    return 1;
}

/* What a stub sees of the target's argument: a MAT argument reads as its
   elements joined with field marks, unassigned ones as '' and without
   trailing empties, so a stub expecting '' matches an empty matrix
   (inferred: tests give '' for EB.READ.PARAMETER's MAT parameter). A
   matrix the test passes to a UTF method still reads as ''. */
static const char *utf_actual(const jbc_utf_argument *argument)
{
    if (argument->scalar) return utf_value(argument);
    const jbc_matrix *m = &argument->matrix;
    if (!m->values || !m->rank) return "";
    const char *joined = "";
    size_t kept = 0;
    for (size_t i = 1; i < m->count; ++i)
        if (m->values[i].value && *m->values[i].value) kept = i;
    for (size_t i = 1; i <= kept; ++i) {
        const char *element = m->values[i].value ? m->values[i].value : "";
        joined = i == 1 ? element : jbc_concat(jbc_concat(joined, "\376"), element);
    }
    return joined;
}

/* A scalar the test passes for a MAT argument of the target: a matrix of
   its fields, which the scalar takes back, joined, after the run
   (inferred: tests give a record or '' there, and the routines read the
   elements as its fields). It has at least 1000 elements, as the
   routine's DIM keeps the matrix it is given. */
jbc_matrix jbc_utf_scalar_matrix(jbc_variable *scalar)
{
    const char *text = scalar->value ? scalar->value : "";
    int bound = 1;
    for (const char *c = text; *c; ++c) bound += *c == '\376';
    if (bound < 1000) bound = 1000;
    struct jbc_slots *s = jbc_matrix_storage(NULL, NULL, 1, &bound, NULL, "", 0, 0);
    jbc_matparse(s->values, 1, s->bounds, NULL, NULL, text, "\376", NULL, "", 0, 0);
    return (jbc_matrix){s->values, s->bounds, s->rank, s->count};
}

void jbc_utf_scalar_back(jbc_variable *scalar, jbc_matrix matrix)
{
    jbc_utf_argument argument = {NULL, matrix, 0};
    assign_value(scalar, utf_actual(&argument));
    jbc_release(matrix.values);
}

/* Values of by_value parameters stay alive while UTF holds them. */
static int utf_holds(const char *value)
{
    for (int i = 0; i < utf.count; ++i)
        if (utf.params[i].by_value && utf.params[i].scalar->value == value) return 1;
    return 0;
}

/* A test can give addParam or addStubCommonChange a local matrix and
   dimension it afterwards, as R19's AC.GET.LOCKED.AMOUNT_1 does; the DIM
   moves the elements, and what the test kept follows them. */
static void utf_matrix_moved(const jbc_variable *from, const struct jbc_slots *to)
{
    jbc_matrix moved = {(jbc_variable *)to->values, to->bounds, to->rank, to->count};
    for (int i = 0; i < utf.count; ++i)
        if (!utf.params[i].scalar && utf.params[i].matrix.values == from)
            utf.params[i].matrix = moved;
    for (int i = 0; i < utf.stub_count; ++i)
        for (int j = 0; j < utf.stubs[i].change_count; ++j)
            if (utf.stubs[i].changes[j].matrix.values == from)
                utf.stubs[i].changes[j].matrix = moved;
}

static void utf_release(jbc_utf_argument *argument)
{
    if (argument->by_value) free(argument->scalar);
}

static jbc_utf_argument utf_keep(const jbc_utf_argument *argument)
{
    jbc_utf_argument kept = *argument;
    if (kept.by_value) {
        kept.scalar = malloc(sizeof *kept.scalar);
        if (!kept.scalar) fail("out of memory");
        *kept.scalar = *argument->scalar;
    }
    return kept;
}

static void utf_add(const jbc_utf_argument *argument)
{
    if (utf.count == utf.capacity) {
        utf.capacity = utf.capacity ? 2 * utf.capacity : 8;
        utf.params = realloc(utf.params, (size_t)utf.capacity * sizeof *utf.params);
        if (!utf.params) fail("out of memory");
    }
    utf.params[utf.count++] = utf_keep(argument);
}

static void utf_unsupported(const char *method)
{
    if (!utf.unsupported) {
        char text[64];
        snprintf(text, sizeof text, "UTF.%.40s", method);
        utf.unsupported = utf_copy(text);
    }
}

/* A shown value, cut to fit size (60 bytes in a failure), with marks as
   ^ ] \ as in the debugger. */
static void utf_show(char *out, size_t size, const char *value)
{
    size_t length = jbc_size(value), n = 0;
    out[n++] = '"';
    for (size_t i = 0; i < length && n + 5 < size; ++i) {
        unsigned char byte = (unsigned char)value[i];
        if (n + 12 >= size) {
            memcpy(out + n, "...", 3);
            n += 3;
            break;
        }
        out[n++] = byte == 254 ? '^' : byte == 253 ? ']' : byte == 252 ? '\\'
                   : byte < 32 || byte == 127 ? '?' : (char)byte;
    }
    out[n++] = '"';
    out[n] = '\0';
}

static void utf_check(int holds, const char *check, const char *actual, const char *expected,
                      const char *note, const char *file, int line, int column)
{
    ++utf.assertions;
    if (holds) return;
    ++utf.failures;
    if (utf.failure) return;
    char shown_actual[80], shown_expected[80], text[512];
    /* Long values are shown from a little before where they first differ. */
    size_t from = 0;
    if (expected) {
        size_t n = jbc_size(actual), m = jbc_size(expected), at = 0;
        while (at < n && at < m && actual[at] == expected[at]) ++at;
        if (at > 40 && (n > 60 || m > 60)) from = at - 20;
    }
    if (from) {
        char *a = shown_actual, *e = shown_expected;
        snprintf(a, 24, "@%zu:", from);
        snprintf(e, 24, "@%zu:", from);
    }
    utf_show(shown_actual + (from ? strlen(shown_actual) : 0),
             sizeof shown_actual - (from ? strlen(shown_actual) : 0), actual + from);
    if (expected) {
        utf_show(shown_expected + (from ? strlen(shown_expected) : 0),
                 sizeof shown_expected - (from ? strlen(shown_expected) : 0), expected + from);
        snprintf(text, sizeof text, "%s:%d:%d: UTF.%s(%s, %s)%s%.100s", file, line, column,
                 check, shown_actual, shown_expected, *note ? ": " : "", note);
    } else {
        snprintf(text, sizeof text, "%s:%d:%d: UTF.%s(%s)%s%.100s", file, line, column, check,
                 shown_actual, *note ? ": " : "", note);
    }
    utf.failure = utf_copy(text);
}

static int utf_lower(int c)
{
    return c >= 'A' && c <= 'Z' ? c - 'A' + 'a' : c;
}

/* Stub names match a call whatever their case: tests name a component
   method AA.Framework.GetX, and component calls name it in lower case. */
static int jbc_strcasecmp(const char *a, const char *b)
{
    for (; *a && utf_lower((unsigned char)*a) == utf_lower((unsigned char)*b); ++a, ++b) {}
    return utf_lower((unsigned char)*a) - utf_lower((unsigned char)*b);
}

static int jbc_strncasecmp(const char *a, const char *b, size_t n)
{
    for (; n && *a && utf_lower((unsigned char)*a) == utf_lower((unsigned char)*b); ++a, ++b, --n) {}
    return n ? utf_lower((unsigned char)*a) - utf_lower((unsigned char)*b) : 0;
}

static int utf_marked(const char *value, const char *mark)
{
    return !strncmp(value, mark, strlen(mark));
}

static void utf_fail(const char *text)
{
    ++utf.failures;
    if (!utf.failure) utf.failure = utf_copy(text);
}

/* The stub a handle from addStub names, or NULL. */
static struct utf_stub *utf_find_stub(const char *handle)
{
    char *end;
    long n = strtol(handle, &end, 10);
    return *handle && !*end && n >= 1 && n <= utf.stub_count ? &utf.stubs[n - 1] : NULL;
}

static int jbc_strcasecmp(const char *a, const char *b);

/* Calls to a routine the program doesn't define, stubbed or not:
   getNbInvocation also takes a routine name. */
static int *utf_calls_to(const char *name)
{
    for (int i = 0; i < utf.call_count; ++i)
        if (!jbc_strcasecmp(utf.calls[i].name, name)) return &utf.calls[i].count;
    utf.calls = realloc(utf.calls, (size_t)(utf.call_count + 1) * sizeof *utf.calls);
    if (!utf.calls) fail("out of memory");
    utf.calls[utf.call_count] = (struct utf_calls){utf_copy(name), 0};
    return &utf.calls[utf.call_count++].count;
}

static void utf_append(char ***list, int count, const char *value)
{
    *list = realloc(*list, (size_t)(count + 1) * sizeof **list);
    if (!*list) fail("out of memory");
    (*list)[count] = utf_copy(value);
}

/* Whether actual is the value a stub expects: any(), a matcher such as
   matches(pattern), or an equal value. */
static const char *utf_file(const char *name);

static int utf_value_matches(const char *actual, const char *expected)
{
    if (!strcmp(expected, utf_any)) return 1;
    if (utf_marked(expected, utf_matches))
        return jbc_truth(jbc_matches(actual, expected + strlen(utf_matches)));
    if (utf_marked(expected, utf_contains)) {
        const char *part = expected + strlen(utf_contains);
        return find_bytes(actual, jbc_size(actual), part, strlen(part)) != NULL;
    }
    if (utf_marked(expected, utf_greater))
        return jbc_compare(actual, expected + strlen(utf_greater), jbc_precision) > 0;
    if (utf_marked(expected, utf_starts)) {
        const char *part = expected + strlen(utf_starts);
        return !strncmp(actual, part, strlen(part));
    }
    if (utf_marked(expected, utf_ends)) {
        const char *part = expected + strlen(utf_ends);
        size_t n = strlen(actual), m = strlen(part);
        return m <= n && !strcmp(actual + n - m, part);
    }
    if (utf_marked(expected, utf_less))
        return jbc_compare(actual, expected + strlen(utf_less), jbc_precision) < 0;
    if (jbc_compare(actual, expected, jbc_precision) == 0) return 1;
    /* An opened file's variable holds the in-memory file's name, without
       the F. that the test names it by (inferred: tests expect OPF's
       'F.ACCOUNT$HIS' where TAFJ's file variable reads as its name). */
    return file_for(actual) && !strcmp(utf_file(expected), actual);
}

/* Set while no stub matches a call exactly: then an expected '' takes a
   record (see jbc_utf_stub). */
static int utf_relax_empty;

static int utf_stub_matches(const struct utf_stub *stub, int count, const jbc_utf_argument *args)
{
    for (int i = 0; i < stub->count && i < count; ++i)
        if (strcmp(stub->expected[i], utf_any)
            && !(utf_relax_empty && !*stub->expected[i] && strchr(utf_actual(&args[i]), '\376'))
            && !utf_value_matches(utf_actual(&args[i]), stub->expected[i]))
            return 0;
    return 1;
}

int jbc_utf_call_target(const char *name, int count, const jbc_utf_argument *params,
                        const char **result);

static void utf_write(const char *file, const char *key, const char *value);

/* A matrix-backed property, such as EB.SystemTables RNew, is changed or
   read whole through its setDynArrayTo or getDynArrayFrom accessor; a
   scalar property has only set and get. accessor is "<component>.set<name>"
   or ".get<name>", casefolded. Returns 1 when an accessor ran. */
static int utf_property_call(const char *accessor, int count, const jbc_utf_argument *args,
                             const char **result)
{
    const char *dot = strrchr(accessor, '.');
    if (dot && (!strncmp(dot + 1, "set", 3) || !strncmp(dot + 1, "get", 3))) {
        const char *whole = dot[1] == 's' ? "setdynarrayto" : "getdynarrayfrom";
        size_t head = (size_t)(dot + 1 - accessor);
        char *name = malloc(strlen(accessor) + strlen(whole));
        if (!name) fail("out of memory");
        memcpy(name, accessor, head);
        strcpy(name + head, whole);
        strcat(name, dot + 4);
        int ran = jbc_utf_call_target(name, count, args, result) == 1;
        free(name);
        if (ran) return 1;
    }
    return jbc_utf_call_target(accessor, count, args, result) == 1;
}

/* addStubPropertyCondition: the stub answers only while each property
   has its value, read with the component's get accessor. */
static int utf_conditions_hold(const struct utf_stub *stub)
{
    for (int i = 0; i < stub->condition_count; ++i) {
        const struct utf_change *condition = &stub->conditions[i];
        const char *value = "";
        if (condition->variable) {
            value = condition->variable->value ? condition->variable->value : "";
        } else if (!utf_property_call(condition->accessor, 0, NULL, &value)) {
            return 0;
        }
        /* A condition takes a matcher, as addStubCommonCondition(STUB,
           COMI, matches(...)) does. */
        if (!utf_value_matches(value, condition->value)) return 0;
    }
    return 1;
}

static int utf_data_access(const char *name, int count, jbc_utf_argument *args,
                           const char **result);
static int utf_tf_list(const char *name, int count, jbc_utf_argument *args, const char **result);
const char *jbc_utf_routine_name(const char *method);

/* How much a stub constrains its call: the parameters it expects a value
   or a matcher for, and its conditions. Among the stubs that match, the
   most specific answers, and of those the newest (TUT.md). */
static int utf_specificity(const struct utf_stub *stub)
{
    int score = stub->condition_count;
    for (int i = 0; i < stub->count; ++i)
        if (strcmp(stub->expected[i], utf_any)) ++score;
    return score;
}

/* A DEFC C function, such as T24's Logger, answers from its stubs; one
   the test doesn't stub is part of the runtime and does nothing
   (inferred: tests that don't stub Logger pass under TAFJ). */
const char *jbc_utf_stub(const char *name, int count, jbc_utf_argument *args);

const char *jbc_utf_c_function(const char *name, int count, jbc_utf_argument *args)
{
    for (int i = 0; i < utf.stub_count; ++i)
        if (!jbc_strcasecmp(utf.stubs[i].name, name)) return jbc_utf_stub(name, count, args);
    ++*utf_calls_to(name);
    return "";
}

/* Called by the generated body of each routine the program doesn't
   define: answers from the stubs, then from the test's records for the
   data-access routines, or fails the test. */
static int utf_found_record; /* whether the last read of the records found one */

static int utf_contains_ci(const char *text, const char *part)
{
    size_t n = strlen(part);
    for (; *text; ++text)
        if (!jbc_strncasecmp(text, part, n)) return 1;
    return 0;
}

const char *jbc_utf_stub(const char *name, int count, jbc_utf_argument *args)
{
    struct utf_stub *found = NULL;
    /* A stub may name the component method, as the call does, or the
       routine that implements it, as EB.DataAccess.Opf is OPF. */
    const char *routine = jbc_utf_routine_name(name);
    ++*utf_calls_to(name);
    if (routine) ++*utf_calls_to(routine);
    /* The most specific matching stub answers, and of equally specific
       ones the newest: a test defines a general stub and a case one in
       either order (tests/programs/testcase/stubbed.tut; TUT.md). */
    int best = -1;
    for (int pass = 0; pass < 2 && !found; ++pass) {
        /* When no stub matches exactly, a second pass lets a parameter the
           stub expects as '' take a record (inferred: R19 tests give ''
           for the record parameters they don't check, as LI's limit
           records; on every 8th test this gains 9 and loses none, where
           taking '' as any() in the first pass loses 19). */
        utf_relax_empty = pass;
        for (int i = utf.stub_count - 1; i >= 0; --i) {
            struct utf_stub *stub = &utf.stubs[i];
            if ((!jbc_strcasecmp(stub->name, name) || (routine && !jbc_strcasecmp(stub->name, routine))) &&
                (stub->repeatable || !stub->invocations) &&
                utf_stub_matches(stub, count, args) && utf_conditions_hold(stub)) {
                int score = utf_specificity(stub);
                if (score > best) {
                    best = score;
                    found = stub;
                }
            }
        }
        utf_relax_empty = 0;
    }
    if (getenv("JBCC_UTF_TRACE")) {
        /* Each call, its arguments and the stub that answers. */
        char shown[1024];
        fprintf(stderr, "UTF trace: %s(", name);
        for (int i = 0; i < count; ++i) {
            utf_show(shown, sizeof shown, utf_actual(&args[i]));
            fprintf(stderr, "%s%s", i ? ", " : "", shown);
        }
        fprintf(stderr, ") -> %s\n", found ? "stub" : "no stub");
        /* Why the other stubs of the name didn't answer. */
        for (int i = 0; i < utf.stub_count; ++i) {
            struct utf_stub *stub = &utf.stubs[i];
            if (stub == found || (jbc_strcasecmp(stub->name, name) &&
                                  (!routine || jbc_strcasecmp(stub->name, routine))))
                continue;
            int at = 0;
            while (at < stub->count && at < count && utf_stub_matches(stub, at + 1, args)) ++at;
            if (!stub->repeatable && stub->invocations)
                fprintf(stderr, "UTF trace:   stub %d is used up\n", i + 1);
            else if (at < stub->count && at < count) {
                utf_show(shown, sizeof shown, stub->expected[at]);
                fprintf(stderr, "UTF trace:   stub %d expects parameter %d %s\n", i + 1, at + 1,
                        shown);
            } else if (!utf_conditions_hold(stub))
                fprintf(stderr, "UTF trace:   stub %d: its condition doesn't hold\n", i + 1);
        }
    }
    const char *answer = "";
    if (!found && utf_data_access(name, count, args, &answer)) return answer;
    if (!found && utf_tf_list(name, count, args, &answer)) return answer;
    if (!found) {
        /* A call that a used-up stub would match does nothing, as with
           ignoreMissingStubs (inferred: T24 routines call
           EB.ErrorProcessing.StoreEndError again after a test's single
           stub of it has answered, and those tests pass under TAFJ). */
        for (int i = 0; i < utf.stub_count; ++i) {
            struct utf_stub *stub = &utf.stubs[i];
            if ((!jbc_strcasecmp(stub->name, name) || (routine && !jbc_strcasecmp(stub->name, routine))) &&
                !stub->repeatable && stub->invocations &&
                utf_stub_matches(stub, count, args) && utf_conditions_hold(stub))
                return "";
        }
    }
    if (!found) {
        if (!utf.ignore_missing) {
            char text[400], shown[80];
            int n = snprintf(text, sizeof text, "the target called %.100s(", name);
            for (int i = 0; i < count && i < 3; ++i) {
                utf_show(shown, sizeof shown, utf_actual(&args[i]));
                n += snprintf(text + n, sizeof text - (size_t)n, "%s%s", i ? ", " : "", shown);
            }
            snprintf(text + n, sizeof text - (size_t)n, "%s), which no stub matches",
                     count > 3 ? ", ..." : "");
            utf_fail(text);
        }
        return "";
    }
    ++found->invocations;
    /* A stub of a data-access read, with no return value of its own,
       answers from the test's records when they hold the record, and
       what the stub sets explicitly overrides them (inferred: R19 tests
       stub AC.AccountOpening.Account.Read to check the call and expect the
       record they set; on every 8th test this gains 13 and loses none). */
    const char *from_records = NULL;
    if (!found->result
        && (utf_contains_ci(name, "read") || !jbc_strcasecmp(name, "opf")
            || !jbc_strcasecmp(name, "eb.dataaccess.opf"))) {
        const char *answer2 = "";
        const char *saved[16];
        int kept = count < 16 ? count : 16;
        for (int i = 0; i < kept; ++i) saved[i] = args[i].scalar ? args[i].scalar->value : NULL;
        utf_found_record = 0;
        if (count <= 16 && utf_data_access(name, count, args, &answer2)) {
            if (utf_found_record) {
                from_records = answer2;
            } else {
                /* No such record: the stub alone answers. */
                for (int i = 0; i < kept; ++i)
                    if (args[i].scalar) args[i].scalar->value = saved[i];
            }
        }
    }
    for (int i = 0; i < found->count && i < count; ++i)
        /* same(), or any() as the returned value, leaves the argument. */
        if (strcmp(found->returned[i], utf_same) && strcmp(found->returned[i], utf_any)) {
            if (args[i].scalar)
                assign_value(args[i].scalar, copy_value(found->returned[i]));
            else if (args[i].matrix.values && args[i].matrix.rank)
                jbc_matparse(args[i].matrix.values, args[i].matrix.rank, args[i].matrix.bounds,
                             NULL, NULL, found->returned[i], "\376", NULL, "", 0, 0);
        }
    for (int i = 0; i < found->change_count; ++i) {
        struct utf_change *change = &found->changes[i];
        if (change->file) {
            utf_write(change->file, change->key, change->value);
        } else if (change->matrix.rank) {
            /* A matrix takes the value's fields, as MATPARSE does. */
            jbc_variable setting = {"", 0, 0};
            jbc_matparse(change->matrix.values, change->matrix.rank, change->matrix.bounds, NULL,
                         NULL, copy_value(change->value), "\376", &setting, "UTF", 0, 0);
        } else if (change->variable) {
            assign_value(change->variable, copy_value(change->value));
        } else {
            jbc_variable value = {copy_value(change->value), 0, 0};
            jbc_utf_argument argument = {&value, {0}, 0};
            const char *ignored = "";
            if (!utf_property_call(change->accessor, 1, &argument, &ignored)) {
                char text[200];
                snprintf(text, sizeof text, "no property accessor %.100s", change->accessor);
                utf_fail(text);
            }
        }
    }
    if (found->stopping && utf.running) longjmp(utf.stop, 1);
    if (from_records) return from_records;
    return found->result ? copy_value(found->result) : "";
}

/* A file as setRecord and the data-access routines name it, without its
   company prefix: F.ACCOUNT and FBNK.ACCOUNT are ACCOUNT. */
static const char *utf_file(const char *name)
{
    const char *dot = strchr(name, '.');
    if (name[0] == 'F' && dot && dot - name <= 4) {
        for (const char *c = name + 1; c < dot; ++c)
            if (!((*c >= 'A' && *c <= 'Z') || (*c >= '0' && *c <= '9'))) return name;
        return dot + 1;
    }
    return name;
}

/* The test's records are jbcc's in-memory files, created on demand and
   named without the company prefix, so the target's OPEN, READ and WRITE
   statements see them as F.READ and setRecord do. */
static struct memory_file *utf_memory_file(const char *name)
{
    name = utf_file(name);
    struct memory_file *f = find_memory_file("", name);
    if (!f) {
        jbc_create_memory_file("", utf_copy(name));
        f = find_memory_file("", name);
    }
    return f;
}

static const char *utf_lookup(const char *file, const char *key)
{
    struct memory_record *r = *record_link(utf_memory_file(file), key);
    return r ? r->value : NULL;
}

static void utf_write(const char *file, const char *key, const char *value)
{
    jbc_write_record(utf_memory_file(file)->name, key, value, NULL, 0);
}

static void utf_delete(const char *file, const char *key)
{
    jbc_delete_record(utf_memory_file(file)->name, key, NULL);
}

/* Reads a record into a variable and sets the error variable, as F.READ
   does: '' when found, else RECORD NOT FOUND (inferred). */
static const char *utf_read(const char *file, const char *key, jbc_variable *into,
                            jbc_variable *error)
{
    const char *found = utf_lookup(file, key);
    utf_found_record = found != NULL;
    const char *value = found ? copy_value(found) : "";
    if (into) assign_value(into, value);
    if (error) assign_value(error, found ? "" : "RECORD NOT FOUND");
    return value;
}

const char *jbc_utf_table_file(const char *table);

/* The T24 data-access routines over the test's records, for a call that
   no stub answers: F.READ and the like, and a component table's
   operations, such as AC.AccountOpening.Account.Read(id, error). Returns
   1 when name is one of them. */
/* TF.ErrorHandling (below), and TF.List: a list of items separated by item marks (@IM, byte 255),
   which TAFJ implements itself; R19's TF.LIST.* routines are empty
   placeholders. add appends, insert puts an item before a position, set
   replaces one, padding with empty items, remove deletes one and returns
   it, get reads one and size counts them (inferred from
   TEST.TF.LIST.GET.SIZE_01). */
static int utf_tf_list(const char *name, int count, jbc_utf_argument *args, const char **result)
{
    if (!jbc_strncasecmp(name, "tf.errorhandling.", 17)) {
        /* TF.ErrorHandling keeps one exception, its private T24Exception
           property: setException sets code, name and description as its
           fields (SET.EXCEPTION joins them with item marks; tests read
           them as exception<1>), getException reads it and consumeException
           reads and clears it, as the definition says (R19 lacks
           CONSUME.EXCEPTION, and the property has no insert). */
        const char *method = name + 17;
        for (int i = 0; i < count; ++i)
            if (!args[i].scalar) return 0;
        if (!jbc_strcasecmp(method, "setexception") && count == 3) {
            const char *joined = jbc_concat(jbc_concat(jbc_concat(utf_value(&args[0]), "\376"),
                                                       jbc_concat(utf_value(&args[1]), "\376")),
                                            utf_value(&args[2]));
            free(utf.exception);
            utf.exception = utf_copy(joined);
        } else if (!jbc_strcasecmp(method, "sett24exception") && count == 1) {
            free(utf.exception);
            utf.exception = utf_copy(utf_value(&args[0]));
            for (char *c = utf.exception; *c; ++c)
                if ((unsigned char)*c == 255) *c = (char)254;
        } else if ((!jbc_strcasecmp(method, "getexception") || !jbc_strcasecmp(method, "gett24exception")) && !count) {
            *result = utf.exception ? utf.exception : "";
            return 1;
        } else if (!jbc_strcasecmp(method, "consumeexception") && !count) {
            *result = copy_value(utf.exception ? utf.exception : "");
            free(utf.exception);
            utf.exception = NULL;
            return 1;
        } else {
            return 0;
        }
        *result = "";
        return 1;
    }
    if (jbc_strncasecmp(name, "tf.list.", 8) || count < 1 || !args[0].scalar) return 0;
    const char *method = name + 8;
    static const struct { const char *name; int count; } methods[] = {
        {"add", 2}, {"insert", 3}, {"set", 3}, {"remove", 2}, {"get", 2}, {"size", 1},
    };
    int known = 0;
    for (size_t i = 0; i < sizeof methods / sizeof methods[0]; ++i)
        if (!jbc_strcasecmp(method, methods[i].name) && count == methods[i].count) known = 1;
    if (!known) return 0;
    const char *list = utf_value(&args[0]);
    size_t items = *list ? 1 : 0;
    for (const char *c = list; *c; ++c) items += (unsigned char)*c == 255;
    int64_t index = count > 1 ? index_value(utf_value(&args[1])) : 0;
    const char *value = count > 1 ? utf_value(&args[count - 1]) : "";
    if (!jbc_strcasecmp(method, "size")) {
        *result = size_value(items);
        return 1;
    }
    /* The bounds of item k (1-based) of the list, or of the end. */
    const char *begin = list, *end = list + strlen(list);
    if (index >= 1 && (size_t)index <= items) {
        for (int64_t k = 1; k < index; ++k) begin = strchr(begin, (char)255) + 1;
        const char *next = strchr(begin, (char)255);
        end = next ? next : list + strlen(list);
    }
    size_t head = (size_t)(begin - list);
    if (!jbc_strcasecmp(method, "get") || !jbc_strcasecmp(method, "remove")) {
        if (index < 1 || (size_t)index > items) {
            *result = "";
            return 1;
        }
        char *item = allocate((size_t)(end - begin));
        memcpy(item, begin, (size_t)(end - begin));
        *result = finish_bytes(item, (size_t)(end - begin));
        if (!jbc_strcasecmp(method, "remove")) {
            /* Drop the item with the mark before it, or after it for the first. */
            size_t from = head ? head - 1 : head, to = (size_t)(end - list);
            if (!head && *end) ++to;
            char *rest = allocate(strlen(list) - (to - from));
            memcpy(rest, list, from);
            strcpy(rest + from, list + to);
            assign_value(args[0].scalar, rest);
        }
        return 1;
    }
    *result = "";
    if (!jbc_strcasecmp(method, "add")) index = (int64_t)items + 1;
    if (index < 1) index = 1;
    int replace = !jbc_strcasecmp(method, "set") && (size_t)index <= items;
    if ((size_t)index > items) {
        /* Pad with empty items up to the position, then append. */
        size_t pad = (size_t)index - items - (items ? 0 : 1);
        char *grown = allocate(strlen(list) + pad + strlen(value));
        strcpy(grown, list);
        memset(grown + strlen(list), 255, pad);
        strcpy(grown + strlen(list) + pad, value);
        assign_value(args[0].scalar, grown);
        return 1;
    }
    const char *mark = replace ? "" : "\377";
    size_t tail_from = replace ? (size_t)(end - list) : head;
    char *out = allocate(strlen(list) + strlen(value) + 1);
    memcpy(out, list, head);
    strcpy(out + head, value);
    strcat(out, mark);
    strcat(out, list + tail_from);
    assign_value(args[0].scalar, out);
    return 1;
}

static int utf_data_access(const char *name, int count, jbc_utf_argument *args,
                           const char **result)
{
    static const struct {
        const char *name;
        int count, file, key, record, error; /* positions, or -1 */
    } routines[] = {
        {"f.read", 5, 0, 1, 2, 4},          {"eb.dataaccess.fread", 5, 0, 1, 2, 4},
        {"f.readu", 6, 0, 1, 2, 4},         {"eb.dataaccess.freadu", 6, 0, 1, 2, 4},
        {"cache.read", 4, 0, 1, 2, 3},      {"eb.dataaccess.cacheread", 4, 0, 1, 2, 3},
        {"f.write", 3, 0, 1, 2, -1},        {"eb.dataaccess.fwrite", 3, 0, 1, 2, -1},
        {"f.delete", 2, 0, 1, -1, -1},      {"eb.dataaccess.fdelete", 2, 0, 1, -1, -1},
        {"opf", 2, 0, -1, -1, -1},          {"eb.dataaccess.opf", 2, 0, -1, -1, -1},
        {"f.release", 3, 0, 1, -1, -1},     {"eb.dataaccess.frelease", 3, 0, 1, -1, -1},
    };
    /* F.MATREAD(file, id, MAT record, size, file variable, error) reads
       the record into the matrix, as F.READ does into a variable. */
    if ((!jbc_strcasecmp(name, "f.matread") || !jbc_strcasecmp(name, "eb.dataaccess.fmatread"))
        && count == 6 && args[0].scalar && args[1].scalar && !args[2].scalar && args[5].scalar
        && args[2].matrix.values && args[2].matrix.rank) {
        const char *found = utf_lookup(utf_value(&args[0]), utf_value(&args[1]));
        utf_found_record = found != NULL;
        jbc_matrix *m = &args[2].matrix;
        jbc_matrix_fill(m->values, m->count, "");
        if (found) jbc_matparse(m->values, m->rank, m->bounds, NULL, NULL, found, "\376", NULL, "", 0, 0);
        assign_value(args[5].scalar, found ? "" : "RECORD NOT FOUND");
        (void)result;
        return 1;
    }
    for (size_t i = 0; i < sizeof routines / sizeof routines[0]; ++i) {
        if (jbc_strcasecmp(name, routines[i].name) || count != routines[i].count) continue;
        for (int j = 0; j < count; ++j)
            if (!args[j].scalar) return 0;
        const char *file = utf_value(&args[routines[i].file]);
        if (routines[i].key < 0) {
            /* OPF(name, handle): a handle the READ statements take. */
            assign_value(args[1].scalar, utf_memory_file(file)->name);
            return 1;
        }
        const char *key = utf_value(&args[routines[i].key]);
        if (strstr(routines[i].name, "release"))
            ; /* Releases a lock; the test's files hold none. */
        else if (strstr(routines[i].name, "write"))
            utf_write(file, key, utf_value(&args[routines[i].record]));
        else if (strstr(routines[i].name, "delete"))
            utf_delete(file, key);
        else
            utf_read(file, key, args[routines[i].record].scalar,
                     args[routines[i].error].scalar);
        return 1;
    }
    /* <component>.<table>.<operation> */
    const char *dot = strrchr(name, '.');
    if (!dot || dot - name >= 200) return 0;
    char table[200];
    memcpy(table, name, (size_t)(dot - name));
    table[dot - name] = '\0';
    for (char *c = table; *c; ++c) *c = (char)utf_lower((unsigned char)*c);
    const char *operation = dot + 1;
    const char *bound = jbc_utf_table_file(table);
    if (!bound && !jbc_strncasecmp(operation, "table", 5) && operation[5]) {
        /* <component>.table<Name>(id, error) reads the component's table
           Name, as AC.AccountOpening.tableAccount. */
        char named[200];
        int length = snprintf(named, sizeof named, "%s.%s", table, operation + 5);
        if (length > 0 && (size_t)length < sizeof named) {
            for (char *c = named; *c; ++c) *c = (char)utf_lower((unsigned char)*c);
            bound = jbc_utf_table_file(named);
        }
        if (bound) operation = "read";
    }
    if (!bound) return 0;
    char file[240];
    const char *suffix = "";
    size_t length = strlen(operation);
    if (length > 3 && !jbc_strcasecmp(operation + length - 3, "nau")) suffix = "$NAU";
    if (length > 3 && !jbc_strcasecmp(operation + length - 3, "his")) suffix = "$HIS";
    /* As F.<file>, so that utf_file drops only the F. and not a part of
       the name that looks like a company prefix, as FILE. of FILE.CONTROL. */
    snprintf(file, sizeof file, "F.%s%s", bound, suffix);
    for (int j = 0; j < count; ++j)
        if (!args[j].scalar) return 0;
    if (!jbc_strcasecmp(operation, "read") || !jbc_strcasecmp(operation, "cacheread") ||
        !jbc_strncasecmp(operation, "readnau", 7) || !jbc_strncasecmp(operation, "readhis", 7) ||
        !jbc_strncasecmp(operation, "readu", 5)) {
        if (count < 2) return 0;
        *result = utf_read(file, utf_value(&args[0]), NULL, args[1].scalar);
        return 1;
    }
    if (!jbc_strncasecmp(operation, "write", 5) && count == 2) {
        utf_write(file, utf_value(&args[0]), utf_value(&args[1]));
        return 1;
    }
    if (!jbc_strncasecmp(operation, "delete", 6) && count == 1) {
        utf_delete(file, utf_value(&args[0]));
        return 1;
    }
    return 0;
}

static void utf_add_change(struct utf_stub *stub, struct utf_change change)
{
    stub->changes = realloc(stub->changes, (size_t)(stub->change_count + 1) * sizeof *stub->changes);
    if (!stub->changes) fail("out of memory");
    stub->changes[stub->change_count++] = change;
}

static const char *utf_run(int count, jbc_utf_argument *args, const char *file, int line,
                           int column)
{
    (void)count;
    (void)args;
    const char *result = "";
    ++utf.runs;
    char text[256];
    if (!utf.target) {
        snprintf(text, sizeof text, "%s:%d:%d: UTF.runTest without UTF.setTarget", file, line,
                 column);
    } else {
        /* A stopping stub ends the run here, as a T24 routine that stops
           processing (setStopping). */
        int ran = 1;
        utf.running = 1;
        if (!setjmp(utf.stop)) ran = jbc_utf_call_target(utf.target, utf.count, utf.params, &result);
        else result = "";
        utf.running = 0;
        if (ran == 1) return result;
        snprintf(text, sizeof text, "%s:%d:%d: target '%.100s' %s", file, line, column,
                 utf.target,
                 ran ? "takes other arguments than the test's parameters"
                     : "is not a routine of the program");
    }
    utf_fail(text);
    return "";
}

static int utf_is(const char *method, const char *name)
{
    return !strcmp(method, name);
}

static void utf_clear_stubs(void)
{
    for (int i = 0; i < utf.stub_count; ++i) {
        struct utf_stub *stub = &utf.stubs[i];
        for (int j = 0; j < stub->count; ++j) {
            free(stub->expected[j]);
            free(stub->returned[j]);
        }
        for (int j = 0; j < stub->change_count; ++j) {
            free(stub->changes[j].accessor);
            free(stub->changes[j].value);
            free(stub->changes[j].file);
            free(stub->changes[j].key);
        }
        for (int j = 0; j < stub->condition_count; ++j) {
            free(stub->conditions[j].accessor);
            free(stub->conditions[j].value);
        }
        free(stub->conditions);
        free(stub->expected);
        free(stub->returned);
        free(stub->changes);
        free(stub->result);
        free(stub->name);
    }
    free(utf.stubs);
    utf.stubs = NULL;
    utf.stub_count = 0;
    for (int i = 0; i < utf.call_count; ++i) free(utf.calls[i].name);
    free(utf.calls);
    utf.calls = NULL;
    utf.call_count = 0;
}

const char *jbc_utf(const char *method, int count, jbc_utf_argument *args, const char *file,
                    int line, int column)
{
    const char *a = count > 0 ? utf_value(&args[0]) : "";
    const char *b = count > 1 ? utf_value(&args[1]) : "";
    if (utf_is(method, "setTarget")) {
        free(utf.target);
        utf.target = utf_copy(a);
    } else if (utf_is(method, "addParam") && count == 1) {
        utf_add(&args[0]);
    } else if (utf_is(method, "setParam") && count == 2) {
        /* Sets the parameter at a position (1 is the first), adding empty
           ones before it as needed (inferred). */
        int64_t position = truncated(a, file, line, column);
        if (position < 1 || position > 1000)
            numeric_error(file, line, column, "UTF.setParam position out of range");
        while (utf.count < position) {
            jbc_variable empty = {"", 0, 0};
            utf_add(&(jbc_utf_argument){&empty, {0}, 1});
        }
        utf_release(&utf.params[position - 1]);
        utf.params[position - 1] = utf_keep(&args[1]);
    } else if (utf_is(method, "reset")) {
        /* Clears the parameters, stubs, call counts and records; the target
           stays (inferred: tests define their stubs and records again after
           each reset; on the 5,961 tests with more than one run, clearing
           the records passes 133 more and keeping what setRecord seeded
           passes 22). */
        for (int i = 0; i < utf.count; ++i) utf_release(&utf.params[i]);
        utf.count = 0;
        utf_clear_stubs();
        free(utf.exception);
        utf.exception = NULL;
        for (struct memory_file *f = files; f; f = f->next) {
            clear_records(f);
            release_locks(f, NULL, 1);
        }
    } else if (utf_is(method, "runTest")) {
        return utf_run(count, args, file, line, column);
    } else if (utf_is(method, "setTestNumber") || utf_is(method, "setDescription")) {
        /* Labels only. */
    } else if ((utf_is(method, "assertEquals") || utf_is(method, "assertNotEquals")) &&
               count >= 2) {
        int equal = jbc_compare(a, b, jbc_precision) == 0;
        utf_check(equal == utf_is(method, "assertEquals"), method, a, b,
                  count > 2 ? utf_value(&args[2]) : "", file, line, column);
    } else if ((utf_is(method, "assertTrue") || utf_is(method, "assertFalse")) && count >= 1) {
        utf_check(jbc_truth(a) == utf_is(method, "assertTrue"), method, a, NULL,
                  count > 1 ? b : "", file, line, column);
    } else if ((utf_is(method, "assertContains") || utf_is(method, "assertStartsWith") ||
                utf_is(method, "assertEndsWith")) && count >= 2) {
        size_t n = jbc_size(a), m = jbc_size(b);
        int holds = utf_is(method, "assertContains") ? find_bytes(a, n, b, m) != NULL
                    : m > n                          ? 0
                    : utf_is(method, "assertStartsWith") ? !memcmp(a, b, m)
                                                         : !memcmp(a + n - m, b, m);
        utf_check(holds, method, a, b, count > 2 ? utf_value(&args[2]) : "", file, line,
                  column);
    } else if (utf_is(method, "assertMatches") && count >= 2) {
        utf_check(jbc_truth(jbc_matches(a, b)), method, a, b,
                  count > 2 ? utf_value(&args[2]) : "", file, line, column);
    } else if (utf_is(method, "assertGreaterThan") && count >= 2) {
        utf_check(jbc_compare(a, b, jbc_precision) > 0, method, a, b,
                  count > 2 ? utf_value(&args[2]) : "", file, line, column);
    } else if (utf_is(method, "assertLessThan") && count >= 2) {
        utf_check(jbc_compare(a, b, jbc_precision) < 0, method, a, b,
                  count > 2 ? utf_value(&args[2]) : "", file, line, column);
    } else if (utf_is(method, "any") && count == 0) {
        return utf_any;
    } else if (utf_is(method, "same") && count == 0) {
        return utf_same;
    } else if ((utf_is(method, "matches") || utf_is(method, "contains") ||
                utf_is(method, "greaterThan") || utf_is(method, "lessThan") ||
                utf_is(method, "startsWith") || utf_is(method, "endsWith")) && count == 1) {
        /* A matcher for addStubParam: the mark, then its operand. */
        const char *mark = utf_is(method, "matches")    ? utf_matches
                           : utf_is(method, "contains") ? utf_contains
                           : utf_is(method, "greaterThan") ? utf_greater
                           : utf_is(method, "startsWith")  ? utf_starts
                           : utf_is(method, "endsWith")    ? utf_ends
                                                           : utf_less;
        size_t n = strlen(mark), m = strlen(a);
        char *out = allocate(n + m);
        memcpy(out, mark, n);
        memcpy(out + n, a, m + 1);
        return out;
    } else if (utf_is(method, "addStub") && count == 1) {
        utf.stubs = realloc(utf.stubs, (size_t)(utf.stub_count + 1) * sizeof *utf.stubs);
        if (!utf.stubs) fail("out of memory");
        utf.stubs[utf.stub_count] = (struct utf_stub){.name = utf_copy(a)};
        char handle[16];
        snprintf(handle, sizeof handle, "%d", ++utf.stub_count);
        return copy_value(handle);
    } else if (utf_is(method, "addStubParam") && count == 3) {
        struct utf_stub *stub = utf_find_stub(a);
        if (stub) {
            utf_append(&stub->expected, stub->count, b);
            utf_append(&stub->returned, stub->count, utf_value(&args[2]));
            ++stub->count;
        }
    } else if (utf_is(method, "setRepeatable") && count == 1) {
        /* Tests pass unassigned handles, as setRepeatable(stub) after
           STUB = addStub(...): ignored (inferred). */
        struct utf_stub *stub = utf_find_stub(a);
        if (stub) stub->repeatable = 1;
    } else if (utf_is(method, "getNbInvocation") && count == 1) {
        struct utf_stub *stub = utf_find_stub(a);
        char text[16];
        snprintf(text, sizeof text, "%d", stub ? stub->invocations : *utf_calls_to(a));
        return copy_value(text);
    } else if (utf_is(method, "setStubReturnValue") && count == 2) {
        struct utf_stub *stub = utf_find_stub(a);
        if (stub) {
            free(stub->result);
            stub->result = utf_copy(b);
        }
    } else if (utf_is(method, "addStubCommonChange") && count == 3 &&
               (args[1].scalar ? !args[1].by_value : args[1].matrix.rank > 0)) {
        /* (stub, VAR, value): a COMMON variable, or a COMMON matrix such as
           R.NEW, which takes the value's fields. */
        if (utf_find_stub(a))
            utf_add_change(utf_find_stub(a),
                           (struct utf_change){args[1].scalar, NULL, utf_copy(utf_value(&args[2])),
                                               NULL, NULL, args[1].matrix});
    } else if (utf_is(method, "addStubCommonChange") && count == 3 && !utf_property_name(b)) {
        /* A value that names no variable, as a setter's result,
           UTF.any() or a field of a record: nothing to change. */
    } else if (utf_is(method, "addStubCommonChange") && count == 3) {
        /* (stub, "Name", value): a COMMON variable named as a property of
           EB.SystemTables, as "Etext", "R.NEW" or "MESSAGE" (inferred):
           the words of the name joined and capitalised, RNew. */
        struct utf_stub *stub = utf_find_stub(a);
        if (stub) {
            char *accessor = malloc(strlen(b) + 32);
            if (!accessor) fail("out of memory");
            char *w = accessor + sprintf(accessor, "eb.systemtables.set");
            for (const char *c = b; *c; ++c)
                if (*c != '.') *w++ = (char)utf_lower((unsigned char)*c);
            *w = '\0';
            utf_add_change(stub, (struct utf_change){NULL, accessor,
                                                     utf_copy(utf_value(&args[2])), NULL, NULL,
                                                     {0}});
        }
    } else if (utf_is(method, "addStubCacheChange") && count == 4) {
        /* (stub, cache, key, value): StaticCache_F.NAME holds the records
           CACHE.READ returns, which UTF keeps as F.NAME's records; the
           FileOpen and FileType caches hold handles jbcc does not need. */
        struct utf_stub *stub = utf_find_stub(a);
        const char *cache = b;
        if (!strncmp(cache, "StaticCache_", 12)) cache += 12;
        if (stub && strcmp(cache, "FileOpen") && strcmp(cache, "FileType"))
            utf_add_change(stub, (struct utf_change){NULL, NULL, utf_copy(utf_value(&args[3])),
                                                     utf_copy(cache),
                                                     utf_copy(utf_value(&args[2])), {0}});
    } else if (utf_is(method, "setFilePointer") && count == 2 && args[0].scalar) {
        /* (VAR, "F.NAME"): the variable is a handle to that file's records,
           as if the target's caller had opened it. */
        assign_value(args[0].scalar, utf_memory_file(b)->name);
    } else if (utf_is(method, "lockRecord") && count == 1) {
        /* The test's files hold no locks to take. */
    } else if ((utf_is(method, "addStubPropertyCondition") ||
                utf_is(method, "addStubPropertyChange")) && count == 4) {
        /* (stub, component, property, value): the component's get or set
           accessor, as the generated accessor names it. */
        int condition = utf_is(method, "addStubPropertyCondition");
        const char *property = utf_value(&args[2]);
        char *accessor = malloc(strlen(b) + strlen(property) + 6);
        if (!accessor) fail("out of memory");
        sprintf(accessor, "%s.%s%s", b, condition ? "get" : "set", property);
        for (char *c = accessor; *c; ++c) *c = (char)utf_lower((unsigned char)*c);
        struct utf_stub *stub = utf_find_stub(a);
        struct utf_change change = {NULL, accessor, utf_copy(utf_value(&args[3])), NULL, NULL,
                                     {0}};
        if (!stub) {
            free(accessor);
            free(change.value);
        } else if (condition) {
            stub->conditions = realloc(stub->conditions, (size_t)(stub->condition_count + 1) *
                                                             sizeof *stub->conditions);
            if (!stub->conditions) fail("out of memory");
            stub->conditions[stub->condition_count++] = change;
        } else {
            utf_add_change(stub, change);
        }
    } else if (utf_is(method, "addStubWriteDone") && count == 4) {
        /* (stub, file, key, record): the stub writes the record when it
           answers (inferred). */
        struct utf_stub *stub = utf_find_stub(a);
        if (stub)
            utf_add_change(stub, (struct utf_change){NULL, NULL, utf_copy(utf_value(&args[3])),
                                                     utf_copy(b), utf_copy(utf_value(&args[2])), {0}});
    } else if (utf_is(method, "addStubCommonCondition") && count == 3 && args[1].scalar &&
               !args[1].by_value) {
        struct utf_stub *stub = utf_find_stub(a);
        if (stub) {
            stub->conditions = realloc(stub->conditions, (size_t)(stub->condition_count + 1) *
                                                             sizeof *stub->conditions);
            if (!stub->conditions) fail("out of memory");
            stub->conditions[stub->condition_count++] =
                (struct utf_change){args[1].scalar, NULL, utf_copy(utf_value(&args[2])), NULL, NULL,
                                    {0}};
        }
    } else if (utf_is(method, "setStopping") && count == 1) {
        struct utf_stub *stub = utf_find_stub(a);
        if (stub) stub->stopping = 1;
    } else if (utf_is(method, "setTime") && count == 3) {
        /* (hours, minutes, seconds): what TIME() returns. */
        int64_t h = truncated(a, file, line, column), m = truncated(b, file, line, column);
        int64_t sec = truncated(utf_value(&args[2]), file, line, column);
        if (h < 0 || h > 23 || m < 0 || m > 59 || sec < 0 || sec > 59)
            numeric_error(file, line, column, "UTF.setTime needs valid hours, minutes and seconds");
        snprintf(jbc_fixed_time, sizeof jbc_fixed_time, "%d", (int)(h * 3600 + m * 60 + sec));
    } else if (utf_is(method, "setDate") && count == 3) {
        /* (day, month, year): what DATE() returns. */
        int64_t day = truncated(a, file, line, column), month = truncated(b, file, line, column);
        int64_t year = truncated(utf_value(&args[2]), file, line, column);
        if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 ||
            day > month_length((int)year, (int)month))
            numeric_error(file, line, column, "UTF.setDate needs a valid day, month and year");
        int day_of_year = (int)day;
        for (int m = 1; m < month; ++m) day_of_year += month_length((int)year, m);
        snprintf(jbc_fixed_date, sizeof jbc_fixed_date, "%s",
                 internal_date((int)year, day_of_year));
    } else if (utf_is(method, "addEasyQAStub") && count == 5 && !args[2].scalar &&
               !args[3].scalar) {
        /* (name, parameters, MAT in, MAT out, error): a repeatable stub from
           a recorded call. In the matrices '*' is any() and same(). */
        utf.stubs = realloc(utf.stubs, (size_t)(utf.stub_count + 1) * sizeof *utf.stubs);
        if (!utf.stubs) fail("out of memory");
        struct utf_stub *stub = &utf.stubs[utf.stub_count];
        *stub = (struct utf_stub){.name = utf_copy(a), .repeatable = 1};
        int64_t n = truncated(b, file, line, column);
        for (int64_t i = 0; i < n; ++i) {
            const char *in = "*", *out = "*";
            if (args[2].matrix.rank == 1 && (size_t)i < args[2].matrix.count - 1) {
                const char *v = args[2].matrix.values[i + 1].value;
                in = v ? v : "";
            }
            if (args[3].matrix.rank == 1 && (size_t)i < args[3].matrix.count - 1) {
                const char *v = args[3].matrix.values[i + 1].value;
                out = v ? v : "";
            }
            utf_append(&stub->expected, stub->count, strcmp(in, "*") ? in : utf_any);
            utf_append(&stub->returned, stub->count, strcmp(out, "*") ? out : utf_same);
            ++stub->count;
        }
        if (args[4].scalar && !args[4].by_value) assign_value(args[4].scalar, "");
        char handle[16];
        snprintf(handle, sizeof handle, "%d", ++utf.stub_count);
        return copy_value(handle);
    } else if (utf_is(method, "setEASYQAMode") && count == 0) {
        /* Marks a test converted from EASYQA recordings; no effect found
           (inferred). */
    } else if (utf_is(method, "ignoreMissingStubs") && count == 0) {
        utf.ignore_missing = 1;
    } else if (utf_is(method, "setRecord") && count >= 3) {
        utf_write(a, b, utf_value(&args[2]));
    } else if (utf_is(method, "getRecord") && count == 2) {
        const char *record = utf_lookup(a, b);
        return record ? copy_value(record) : "";
    } else {
        /* Records and the rest come in later steps of TUT.md. */
        utf_unsupported(method);
    }
    return "";
}

/* The outcome, as the last line on stderr, which tools/run_tuts.py reads,
   and the exit status: 0 passed, 3 failed, 4 unsupported, 5 not run. */
static int utf_report(void)
{
    int status;
    if (utf.unsupported) {
        fprintf(stderr, "UTF: unsupported %s\n", utf.unsupported);
        status = 4;
    } else if (utf.failures) {
        fprintf(stderr, "UTF: failed %d, first at %s\n", utf.failures, utf.failure);
        status = 3;
    } else if (!utf.runs) {
        fprintf(stderr, "UTF: not run\n");
        status = 5;
    } else {
        fprintf(stderr, "UTF: passed %d checks in %d runs\n", utf.assertions, utf.runs);
        status = 0;
    }
    fflush(stderr);
    for (int i = 0; i < utf.count; ++i) utf_release(&utf.params[i]);
    utf_clear_stubs();
    jbc_fixed_date[0] = '\0';
    jbc_fixed_time[0] = '\0';
    free(utf.params);
    free(utf.target);
    free(utf.failure);
    free(utf.unsupported);
    memset(&utf, 0, sizeof utf);
    return status;
}
#endif

const char *jbc_itype(const char *descriptor, const char *file, int line, int column)
{
    (void)descriptor;
    numeric_error(file, line, column, "ITYPE requires a compiled dictionary backend");
    return "";
}

#if defined(JBC_XML) && !defined(__wasi__)
/* DYNTOXML, XMLTODYN and XMLTOXML as TAFC PB201214 gives them
   (tests/tafc/xml-transforms.b). TAFC transforms with Xalan; jbcc loads
   libxml2 and libxslt when a program first transforms, so that programs
   link without them, and stops as before when they are missing. libxml2
   is taken through libxslt where the loader allows, so that both are the
   pair the system built together whatever libxml2 is called there:
   libxml2.so.2 up to 2.13, libxml2.so.16 from 2.14 (Ubuntu 26.04). */
static struct {
    int tried;
    void *(*read)(const char *, int, const char *, const char *, int);
    void (*free_doc)(void *);
    void *(*parse_style)(void *);
    void *(*apply)(void *, void *, const char **);
    int (*save)(unsigned char **, int *, void *, void *);
    void (*free_style)(void *);
    void (**xml_free)(void *);
} xslt;

static void xslt_quiet(void *context, const char *message, ...)
{
    (void)context;
    (void)message;
}

static int xslt_load(void)
{
    if (xslt.tried) return xslt.read != NULL;
    xslt.tried = 1;
    static const char *xml_names[] = {"libxml2.so.2", "libxml2.so.16", "libxml2.2.dylib",
                                      "/usr/lib/libxml2.2.dylib"};
    static const char *xslt_names[] = {"libxslt.so.1", "libxslt.1.dylib", "/usr/lib/libxslt.1.dylib"};
    void *xml = NULL, *xsl = NULL;
    for (size_t i = 0; !xsl && i < sizeof xslt_names / sizeof *xslt_names; ++i)
        xsl = dlopen(xslt_names[i], RTLD_NOW | RTLD_GLOBAL);
    if (!xsl) return 0;
    /* dlsym on a handle also searches what it depends on. */
    if (dlsym(xsl, "xmlReadMemory")) xml = xsl;
    for (size_t i = 0; !xml && i < sizeof xml_names / sizeof *xml_names; ++i)
        xml = dlopen(xml_names[i], RTLD_NOW | RTLD_GLOBAL);
    if (!xml) return 0;
    /* POSIX: a function pointer converts through a void * from dlsym. */
#define XSLT_SYMBOL(handle, field, name) \
    *(void **)(&xslt.field) = dlsym(handle, name)
    XSLT_SYMBOL(xml, read, "xmlReadMemory");
    XSLT_SYMBOL(xml, free_doc, "xmlFreeDoc");
    XSLT_SYMBOL(xsl, parse_style, "xsltParseStylesheetDoc");
    XSLT_SYMBOL(xsl, apply, "xsltApplyStylesheet");
    XSLT_SYMBOL(xsl, save, "xsltSaveResultToString");
    XSLT_SYMBOL(xsl, free_style, "xsltFreeStylesheet");
    xslt.xml_free = (void (**)(void *))dlsym(xml, "xmlFree");
    void (*xml_errors)(void *, void (*)(void *, const char *, ...));
    void (*xsl_errors)(void *, void (*)(void *, const char *, ...));
    *(void **)(&xml_errors) = dlsym(xml, "xmlSetGenericErrorFunc");
    *(void **)(&xsl_errors) = dlsym(xsl, "xsltSetGenericErrorFunc");
#undef XSLT_SYMBOL
    if (!xslt.read || !xslt.free_doc || !xslt.parse_style || !xslt.apply || !xslt.save
        || !xslt.free_style || !xslt.xml_free || !xml_errors || !xsl_errors) {
        xslt.read = NULL;
        return 0;
    }
    xml_errors(NULL, xslt_quiet);
    xsl_errors(NULL, xslt_quiet);
    return 1;
}

static void *xml_document(const char *text)
{
    enum { NO_ERROR_REPORTS = 32, NO_WARNINGS = 64, NO_NETWORK = 2048 };
    size_t length = jbc_size(text);
    if (length > INT_MAX) return NULL;
    return xslt.read(text, (int)length, NULL, NULL, NO_ERROR_REPORTS | NO_WARNINGS | NO_NETWORK);
}

/* Applies stylesheet to the document text and gives the result as
   Xalan writes it: its declaration names UTF-8 and has no line break after
   it. NULL, with *error set, when either does not parse. */
static const char *xml_apply(const char *text, const char *stylesheet, const char **error)
{
    void *style_doc = *stylesheet ? xml_document(stylesheet) : NULL;
    void *style = style_doc ? xslt.parse_style(style_doc) : NULL;
    if (!style) {
        if (style_doc) xslt.free_doc(style_doc);
        *error = "Invalid XML StyleSheet";
        return NULL;
    }
    void *doc = xml_document(text);
    if (!doc) {
        xslt.free_style(style);
        *error = "Invalid XML document";
        return NULL;
    }
    void *result = xslt.apply(style, doc, NULL);
    unsigned char *out = NULL;
    int length = 0;
    const char *value = NULL;
    if (result && xslt.save(&out, &length, result, style) == 0) {
        const char *bytes = out ? (const char *)out : "";
        size_t n = out ? (size_t)length : 0;
        if (n >= 5 && !memcmp(bytes, "<?xml", 5)) {
            const char *end = memchr(bytes, '>', n);
            size_t skip = end ? (size_t)(end - bytes) + 1 : 0;
            if (skip < n && bytes[skip] == '\n') ++skip;
            static const char declaration[] = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>";
            char *joined = allocate(sizeof declaration - 1 + n - skip);
            memcpy(joined, declaration, sizeof declaration - 1);
            memcpy(joined + sizeof declaration - 1, bytes + skip, n - skip);
            n = sizeof declaration - 1 + n - skip;
            if (n && joined[n - 1] == '\n') --n;
            value = finish_bytes(joined, n);
        } else {
            char *copy = allocate(n);
            memcpy(copy, bytes, n);
            value = finish_bytes(copy, n);
        }
    } else {
        *error = "Invalid XML document";
    }
    if (out) (*xslt.xml_free)(out);
    if (result) xslt.free_doc(result);
    xslt.free_doc(doc);
    xslt.free_style(style);
    return value;
}

static const char *xml_escaped(const char *text, size_t length)
{
    const char *out = "";
    for (size_t i = 0; i < length;) {
        size_t run = i;
        while (run < length && !strchr("&<>\"'", text[run])) ++run;
        if (run > i) {
            char *part = allocate(run - i);
            memcpy(part, text + i, run - i);
            out = jbc_concat(out, finish_bytes(part, run - i));
        }
        if (run == length) break;
        switch (text[run]) {
        case '&': out = jbc_concat(out, "&amp;"); break;
        case '<': out = jbc_concat(out, "&lt;"); break;
        case '>': out = jbc_concat(out, "&gt;"); break;
        case '"': out = jbc_concat(out, "&quot;"); break;
        default: out = jbc_concat(out, "&apos;"); break;
        }
        i = run + 1;
    }
    return out;
}

/* DYNTOXML's own document: a data element for each subvalue that is not
   empty. An empty one is written only where it ends its group: a
   subvalue past the first before a value or field mark, a value past the
   first before a field mark, and whatever ends the array, as TAFC
   PB201214 writes them (tests/tafc/dyntoxml-empties.b). */
static const char *dynamic_to_xml(const char *array)
{
    const char *out = "<?xml version=\"1.0\" encoding =\"ASCII\"?><array>";
    size_t length = jbc_size(array);
    size_t field = 1, value = 1, subvalue = 1, start = 0;
    for (size_t i = 0; i <= length; ++i) {
        unsigned char c = i < length ? (unsigned char)array[i] : 0;
        if (i < length && c != 254 && c != 253 && c != 252) continue;
        int end = i == length ? 4 : c == 254 ? 3 : c == 253 ? 2 : 1;
        int depth = subvalue > 1 ? 1 : value > 1 ? 2 : 3;
        if (i > start || end > depth) {
            char head[96];
            snprintf(head, sizeof head, "<data attribute=\"%zu\" value=\"%zu\" subvalue=\"%zu\">",
                     field, value, subvalue);
            out = jbc_concat(jbc_concat(out, head), jbc_concat(xml_escaped(array + start, i - start), "</data>"));
        }
        if (c == 254) { ++field; value = subvalue = 1; }
        else if (c == 253) { ++value; subvalue = 1; }
        else if (c == 252) ++subvalue;
        start = i + 1;
    }
    return jbc_concat(out, "</array>");
}

/* Append count copies of a byte to a growing buffer; 0 when out of memory. */
static int xml_append(char **out, size_t *length, size_t *capacity, char byte, size_t count)
{
    if (*length + count + 1 > *capacity) {
        size_t grown = (*length + count + 1) * 2;
        char *larger = realloc(*out, grown);
        if (!larger) return 0;
        *out = larger;
        *capacity = grown;
    }
    memset(*out + *length, byte, count);
    *length += count;
    return 1;
}

/* XMLTODYN's document, read as TAFC PB201214 reads it: a scan of the text
   for what DYNTOXML writes, with no XML parser (tests/tafc/xmltodyn-strict.b).
   The text needs "<?xml" and a "<data"; each "<data" gives its position
   in exactly `attribute="n" value="n" subvalue="n"`, of which the later
   ones may be missing, and its text runs to the next "<". Marks are added
   for the step from the element before, so elements at one position join.
   A position before the last one, where TAFC runs out of memory, is
   malformed here. NULL with *error set when the text is not such a
   document. */
static const char *xml_to_dynamic(const char *xml, const char **error)
{
    static const struct { const char *name; char c; } entities[] = {
        {"&amp;", '&'}, {"&lt;", '<'}, {"&gt;", '>'}, {"&apos;", '\''}, {"&quot;", '"'},
    };
    const char *data = strstr(xml, "<data");
    if (!strstr(xml, "<?xml") || !data) {
        *error = "Invalid XML document";
        return NULL;
    }
    char *out = NULL;
    size_t length = 0, capacity = 0;
    int current[3] = {0, 0, 0}; /* attribute, value, subvalue, from 0 */
    static const char marks[3] = {(char)254, (char)253, (char)252};
    *error = "Malformed XML record";
    for (; data; data = strstr(data, "<data")) {
        int at[3] = {0, 0, 0};
        int given = sscanf(data, "<data attribute=\"%d\" value=\"%d\" subvalue=\"%d\">", &at[0], &at[1], &at[2]);
        const char *close = strchr(data + 3, '>'), *text = "", *end = text;
        if (!close) goto failed;
        if (close[-1] != '/') {
            text = close + 1;
            end = strchr(text, '<');
            if (!end) goto failed;
            data = end + 1;
        } else {
            data = close + 1;
        }
        /* TAFC decodes the text before it looks at the position. */
        for (const char *p = text; (p = memchr(p, '&', (size_t)(end - p))) != NULL; ++p) {
            size_t e = 0;
            while (e < sizeof entities / sizeof *entities && strncmp(p, entities[e].name, strlen(entities[e].name)))
                ++e;
            if (e == sizeof entities / sizeof *entities) {
                *error = "Invalid special character";
                goto failed;
            }
        }
        if (given < 1) goto failed;
        for (int level = 0; level < given; ++level) {
            int step = at[level] - 1 - current[level];
            if (!step) continue;
            if (step < 0 || !xml_append(&out, &length, &capacity, marks[level], (size_t)step)) goto failed;
            current[level] = at[level] - 1;
            for (int below = level + 1; below < 3; ++below) current[below] = 0;
        }
        for (const char *p = text; p < end;) {
            char c = *p;
            size_t used = 1;
            if (c == '&') {
                size_t e = 0;
                while (strncmp(p, entities[e].name, strlen(entities[e].name))) ++e;
                c = entities[e].c;
                used = strlen(entities[e].name);
            }
            if (!xml_append(&out, &length, &capacity, c, 1)) goto failed;
            p += used;
        }
    }
    {
        char *value = allocate(length);
        if (length) memcpy(value, out, length);
        free(out);
        return finish_bytes(value, length);
    }
failed:
    free(out);
    return NULL;
}
#endif

const char *jbc_xml_transform(const char *input, const char *stylesheet, jbc_variable *status,
                              const char *reason, const char *file, int line, int column)
{
#if defined(JBC_XML) && !defined(__wasi__)
    /* reason names the function: "DYNTOXML requires an XML backend". */
    if (xslt_load()) {
        const char *error = NULL, *value = NULL;
        if (!strncmp(reason, "DYNTOXML ", 9)) {
            const char *xml = dynamic_to_xml(input);
            value = *stylesheet ? xml_apply(xml, stylesheet, &error) : xml;
        } else if (!strncmp(reason, "XMLTODYN ", 9)) {
            const char *xml = *stylesheet ? xml_apply(input, stylesheet, &error) : input;
            if (xml) {
                value = xml_to_dynamic(xml, &error);
            }
        } else if (!strncmp(reason, "XMLTOXML ", 9)) {
            value = xml_apply(input, stylesheet, &error);
        } else {
            numeric_error(file, line, column, reason); /* DYNTOXMLEXT */
        }
        if (status) assign_value(status, value ? "0" : "-1");
        return value ? value : error;
    }
#else
    (void)input;
    (void)stylesheet;
    (void)status;
#endif
    numeric_error(file, line, column, reason);
    return "";
}

int jbc_readxml(const char *handle, const char *key, jbc_variable *out, jbc_variable *setting,
                const char *reason, const char *file, int line, int column)
{
    (void)handle;
    (void)key;
    (void)out;
    (void)setting;
    numeric_error(file, line, column, reason);
    return 0;
}

const char *jbc_indices(const char *handle, const char *index, const char *file, int line, int column)
{
    (void)handle;
    (void)index;
    numeric_error(file, line, column, "INDICES requires a secondary-index backend");
    return "";
}

static int open_file_info(const char *handle, const char **path)
{
    struct memory_file *memory = file_for(handle);
    const char *name;
    if (memory) {
        name = memory->name;
    } else {
#ifdef JBC_SEQUENTIAL
        struct sequential_file *sequential = *sequential_slot(handle);
        if (!sequential || !sequential->stream) return 128;
        name = path ? sequential_path(sequential->token) : NULL;
#else
        return 128;
#endif
    }
    if (!path) return 0;
    if (!name) return 32768;
    /* An exposed path is text and must have a different identity from the handle. */
    *path = strcpy(allocate(strlen(name)), name);
    return 0;
}

const char *jbc_fileinfo(const char *handle, const char *key, const char *source, int line, int column)
{
    if (!jbc_compare(key, "0", -1)) return open_file_info(handle, NULL) ? "0" : "1";
    /* Any other key gives the STATUS statement's fields, without the empty
       last one, as in TAFC PB201214 (tests/tafc/status-fields.b). */
#ifdef JBC_DISK_FILES
    struct memory_file *file = file_for(handle);
    if (file && file->disk) {
        const char *value = disk_status(file->disk, 0);
        return value ? value : "";
    }
#endif
    jbc_variable attrs[STATUS_ATTRIBUTES + 1] = {{0}};
    if (status_fields(handle, attrs)) {
#ifndef JBC_UTF
        /* A variable that holds no file stops, as the STATUS statement does. */
        tafc_runtime_error("NOT_FILE_VAR", "Variable is not an opened file descriptor", NULL, source,
                           line, column);
#endif
        return "";
    }
    const int bounds[] = {STATUS_ATTRIBUTES - 1};
    return matbuild(attrs, 1, bounds, NULL, NULL, "\376", "FILEINFO", 0, source, line, column);
}

const char *jbc_ioctl(const char *handle, const char *command, jbc_variable *output,
                      const char *source, int line, int column)
{
    (void)source, (void)line, (void)column;
    const char *path;
#ifdef JBC_SEQUENTIAL
    /* On an open sequential file, command 60 drops the line end mark and
       62 sets the bytes READSEQ takes at once; a size that is not a
       positive number changes nothing. Both give 1 (TAFC PB201214,
       tests/tafc/sequential-record-size.b). */
    int no_delimiter = !jbc_compare(command, "60", -1);
    if (no_delimiter || !jbc_compare(command, "62", -1)) {
        struct sequential_file *sequential = *sequential_slot(handle);
        if (sequential && sequential->stream) {
            if (no_delimiter) {
                sequential->no_delimiter = 1;
            } else {
                int64_t size = index_value(output->value ? output->value : "");
                if (size > 0) sequential->record_size = (size_t)size;
            }
            return "1";
        }
    }
#endif
    if (jbc_compare(command, "100", -1)) {
        /* A command jbcc has no backend for gives 0, as TAFC PB201214 gives
           it for one it does not know; a variable that holds no file reads
           as tape channel 0 there, with a warning (tests/tafc/os-files.b). */
        if (open_file_info(handle, &path))
            fputs(" ** Warning [ TAPE_NOATT ] **\nNo tape drive assigned for channel 0\n", stdout);
        return "0";
    }
    int status = open_file_info(handle, &path);
    if (status == 128 && handle && !jbc_compare(handle, "-1", -1))
        status = open_file_info(jbc_default_file.value, &path);
    if (status) return "0";
    assign_value(output, path);
    return "1";
}

/* Catalogue functions that the T24 corpora never call. Their behaviour
   follows the guide's descriptions and examples; README.md lists the
   choices that remain provisional. */

#ifdef JBC_MATH
static long double angle_operand(const char *s, const char *name, const char *file, int line, int column)
{
    struct decimal n;
    long double value = strtold(at_precision(s), NULL);
    if (!parse_decimal(s, &n) || !isfinite(value)) {
        char message[64];
        snprintf(message, sizeof message, "%s requires a numeric operand", name);
        numeric_error(file, line, column, message);
    }
    return value;
}

/* Round away the conversion's binary noise so that ASIN(-0.5) is -30. */
static const char *degrees_value(long double radians)
{
    long double degrees = roundl(radians * (180.0L / 3.14159265358979323846L) * 1e12L) / 1e12L;
    return format_decimal(degrees);
}

/* TAN takes degrees like SIN and COS; the inverse functions return them. */
const char *jbc_tan(const char *s, const char *file, int line, int column)
{
    long double value = tanl(radians(s, file, line, column));
    if (!isfinite(value)) numeric_error(file, line, column, "TAN result out of range");
    return format_decimal(value);
}

const char *jbc_asin(const char *s, const char *file, int line, int column)
{
    long double value = angle_operand(s, "ASIN", file, line, column);
    if (value < -1 || value > 1) return "0.0nan";
    return degrees_value(asinl(value));
}

const char *jbc_acos(const char *s, const char *file, int line, int column)
{
    long double value = angle_operand(s, "ACOS", file, line, column);
    if (value < -1 || value > 1) return "0.0nan";
    return degrees_value(acosl(value));
}

const char *jbc_atan(const char *s, const char *file, int line, int column)
{
    return degrees_value(atanl(angle_operand(s, "ATAN", file, line, column)));
}

/* '' and text are 0, as TAFC PB201214 gives FADD('', 1) as 1
   (tests/tafc/math-domains.b). */
static long double float_operand(const char *s, const char *name, const char *file, int line, int column)
{
    (void)name, (void)file, (void)line, (void)column;
    /* Read as written, not at the PRECISION: FSUB(10, 0.00004) is 9.99996. */
    struct decimal n;
    s = trim_blanks(s);
    return parse_decimal(s, &n) ? (long double)strtod(s, NULL) : 0;
}

/* The guide's FDIV and FMUL examples, 0.1428571429 and 14.48652932, both
   show ten significant digits and ignore PRECISION. */
static const char *significant_value(long double value, const char *name, const char *file, int line, int column)
{
    (void)name, (void)file, (void)line, (void)column;
    if (!isfinite(value)) return float_result(value);
    char scientific[64];
    snprintf(scientific, sizeof scientific, "%.9Le", value);
    int places = 9 - atoi(strchr(scientific, 'e') + 1);
    if (places < 0) places = 0;
    int length = snprintf(NULL, 0, "%.*Lf", places, value);
    char *out = allocate((size_t)length);
    snprintf(out, (size_t)length + 1, "%.*Lf", places, value);
    if (places) {
        while (out[length - 1] == '0') out[--length] = '\0';
        if (out[length - 1] == '.') out[--length] = '\0';
    }
    return strcmp(out, "-0") == 0 ? "0" : out;
}

/* FADD, FSUB, FMUL and FDIV return a raw double, which TAFC prints with
   ten significant digits, not at PRECISION: FSUB(10, 0.00004) is 9.99996
   at PRECISION 4 (TAFC PB201214, tests/snippets/element-functions.b). */
const char *jbc_fadd(const char *left, const char *right, const char *file, int line, int column)
{
    long double value = float_operand(left, "FADD", file, line, column)
                      + float_operand(right, "FADD", file, line, column);
    return significant_value(value, "FADD", file, line, column);
}

const char *jbc_fmul(const char *left, const char *right, const char *file, int line, int column)
{
    long double value = float_operand(left, "FMUL", file, line, column)
                      * float_operand(right, "FMUL", file, line, column);
    return significant_value(value, "FMUL", file, line, column);
}

const char *jbc_fdiv(const char *left, const char *right, const char *file, int line, int column)
{
    long double dividend = float_operand(left, "FDIV", file, line, column);
    long double divisor = float_operand(right, "FDIV", file, line, column);
    /* A zero divisor gives 0 (TAFC PB201214). */
    if (divisor == 0) return "0";
    return significant_value(dividend / divisor, "FDIV", file, line, column);
}

const char *jbc_fcmp(const char *left, const char *right, const char *file, int line, int column)
{
    long double a = float_operand(left, "FCMP", file, line, column);
    long double b = float_operand(right, "FCMP", file, line, column);
    return a < b ? "-1" : a > b ? "1" : "0";
}
#endif

/* Exact decimal addition of magnitudes or signed values. */
static const char *decimal_sum(struct decimal a, struct decimal b, const char *precision,
                               const char *name, const char *file, int line, int column)
{
    char diagnostic[64];
    snprintf(diagnostic, sizeof diagnostic, "%s precision requires -1 or a nonnegative integer", name);
    /* TAFC PB201214 keeps 14 places (tests/tafc/string-math.b): a sum of
       operands with the same sign rounds half away from zero, and one with
       opposite signs truncates toward zero. */
    uintmax_t places = string_math_places(precision, 14, diagnostic, file, line, column);
    if (!a.sign || !b.sign) {
        struct decimal n = a.sign ? a : b;
        limit_places(&n, places > INT_MAX ? -1 : (int)places);
        while (n.places && n.fraction[n.places - 1] == '0') --n.places;
        if (!n.digits && !n.places) return "0";
        return fmt_decimal(n, n.places);
    }
    int subtract = a.sign != b.sign;
    int sign = a.sign;
    if (subtract) {
        a.sign = b.sign = 1;
        if (compare_decimals(a, b, -1) < 0) {
            struct decimal swap = a;
            a = b;
            b = swap;
            sign = -sign;
        }
    }
    size_t whole = a.digits > b.digits ? a.digits : b.digits;
    size_t scale = a.places > b.places ? a.places : b.places;
    if (scale >= SIZE_MAX - whole - 2) numeric_error(file, line, column, "decimal result is too large");
    char *digits = allocate(whole + scale + 1);
    int carry = 0;
    for (size_t i = whole + scale; i > 0; --i) {
        int x = sum_digit(a, whole, i - 1), y = sum_digit(b, whole, i - 1);
        int d = x + (subtract ? -y : y) + carry;
        carry = d < 0 ? -1 : d / 10;
        digits[i] = (char)('0' + d - 10 * carry);
    }
    digits[0] = (char)('0' + carry);
    struct decimal result = {digits, digits + whole + 1, whole + 1, scale, sign};
    while (result.digits && *result.whole == '0') { ++result.whole; --result.digits; }
    if (subtract && places < result.places) result.places = (size_t)places;
    else limit_places(&result, places > INT_MAX ? -1 : (int)places);
    while (result.places && result.fraction[result.places - 1] == '0') --result.places;
    while (result.digits && *result.whole == '0') { ++result.whole; --result.digits; }
    if (!result.digits && !result.places) return "0";
    return fmt_decimal(result, result.places);
}

static const char *sadd_value(const char *left, const char *right, const char *precision,
                     const char *file, int line, int column)
{
    struct decimal a, b;
    parse_decimal(numeric_operand(left, file, line, column), &a);
    parse_decimal(numeric_operand(right, file, line, column), &b);
    return decimal_sum(a, b, precision, "SADD", file, line, column);
}

const char *jbc_sadd(const char *left, const char *right, const char *precision, const char *file, int line, int column)
{
    return floating(sadd_value(left, right, precision, file, line, column));
}

static const char *ssub_value(const char *left, const char *right, const char *precision,
                     const char *file, int line, int column)
{
    struct decimal a, b;
    parse_decimal(numeric_operand(left, file, line, column), &a);
    parse_decimal(numeric_operand(right, file, line, column), &b);
    b.sign = -b.sign;
    return decimal_sum(a, b, precision, "SSUB", file, line, column);
}

const char *jbc_ssub(const char *left, const char *right, const char *precision, const char *file, int line, int column)
{
    return floating(ssub_value(left, right, precision, file, line, column));
}

const char *jbc_scmp(const char *left, const char *right, const char *file, int line, int column)
{
    struct decimal a, b;
    int numeric = parse_decimal(left, &a);
    if (!parse_decimal(right, &b) || !numeric)
        numeric_error(file, line, column, "SCMP requires numeric operands");
    int order = compare_decimals(a, b, -1);
    return order < 0 ? "-1" : order > 0 ? "1" : "0";
}

static char ascii_upper(unsigned char c)
{
    return (char)(c >= 'a' && c <= 'z' ? c - 'a' + 'A' : c);
}

/* Each process has a table of 128 flags, numbered from 1. Codes -1 to -3
   name the break-key and restart switches; jbcc keeps them as flags
   without a terminal effect. */
static unsigned char bit_table[128], bit_switches[3];

static unsigned char *bit_flag(const char *number, const char *name, int *all,
                               const char *file, int line, int column)
{
    struct decimal n;
    char message[80];
    snprintf(message, sizeof message, "%s requires a bit number from -3 to 128", name);
    (void)message;
    /* A bit number out of range names no flag: BITSET(129) gives 0 and
       changes nothing, as in TAFC PB201214 (tests/tafc/math-domains.b). */
    static unsigned char nowhere;
    if (!parse_decimal(number, &n)) n.digits = 0;
    int64_t bit = !n.digits ? 0 : n.digits > 4 ? 1000 : truncated(number, file, line, column);
    *all = bit == 0;
    if (bit == 0) return NULL;
    if (bit < -3 || bit > 128) {
        nowhere = 0;
        return &nowhere;
    }
    return bit > 0 ? &bit_table[bit - 1] : &bit_switches[-bit - 1];
}

static const char *update_bit(const char *number, const char *name, int mode,
                              const char *file, int line, int column)
{
    int all;
    unsigned char *flag = bit_flag(number, name, &all, file, line, column);
    if (all) {
        /* Bit 0 sets or resets the whole table; BITSET(0), BITRESET(0),
           BITCHECK(0) and BITCHANGE(0) all give 0 (TAFC PB201214,
           tests/tafc/snippet-sweep-functions.b). */
        if (mode == 0 || mode == 1) memset(bit_table, mode, sizeof bit_table);
        return "0";
    }
    const char *previous = *flag ? "1" : "0";
    if (mode == 0 || mode == 1) *flag = (unsigned char)mode;
    else if (mode == 2) *flag = !*flag;
    return previous;
}

const char *jbc_bitset(const char *bit, const char *file, int line, int column)
{
    return update_bit(bit, "BITSET", 1, file, line, column);
}

const char *jbc_bitreset(const char *bit, const char *file, int line, int column)
{
    return update_bit(bit, "BITRESET", 0, file, line, column);
}

const char *jbc_bitchange(const char *bit, const char *file, int line, int column)
{
    return update_bit(bit, "BITCHANGE", 2, file, line, column);
}

const char *jbc_bitcheck(const char *bit, const char *file, int line, int column)
{
    return update_bit(bit, "BITCHECK", 3, file, line, column);
}

/* BITLOAD returns the table as hexadecimal with trailing zero digits
   removed. Given a nonempty string, it loads the table and returns 0, as
   TAFC PB201214 does (tests/tafc/snippet-sweep-functions.b); the guide
   names that result VALUE.OLD. */
const char *jbc_bitload(const char *source)
{
    static const char hex[] = "0123456789ABCDEF";
    char *out = allocate(32);
    int length = 0;
    for (int i = 0; i < 32; ++i) {
        unsigned char *b = bit_table + 4 * i;
        out[i] = hex[b[0] << 3 | b[1] << 2 | b[2] << 1 | b[3]];
        if (out[i] != '0') length = i + 1;
    }
    out[length] = '\0';
    if (!source || !*source) return out;
    memset(bit_table, 0, sizeof bit_table);
    for (int i = 0; i < 32 && source[i]; ++i) {
        const char *digit = strchr(hex, ascii_upper((unsigned char)source[i]));
        if (!digit || !*digit) break;
        int value = (int)(digit - hex);
        for (int j = 0; j < 4; ++j) bit_table[4 * i + j] = (unsigned char)(value >> (3 - j) & 1);
    }
    return "0";
}

/* Character classes use the C locale's ASCII rules. The guide's ISCNTRL
   example counts @FM as a control character, so the system delimiters
   248 to 255 are control characters; other high bytes are in no class. */
static int byte_class(unsigned char c, char kind)
{
    switch (kind) {
    /* System marks and other bytes above 127 are not control characters
       (TAFC PB201214, tests/tafc/char-class-marks.b). */
    case 'C': return c < 32 || c == 127;
    case 'G': return c > 32 && c < 127;
    case 'P': return c >= 32 && c < 127;
    case 'U': return c > 32 && c < 127 && !ascii_alpha(c) && !ascii_digit(c);
    default: return ascii_digit(c) || (c >= 'A' && c <= 'F') || (c >= 'a' && c <= 'f');
    }
}

static const char *all_in_class(const char *text, char kind)
{
    if (!*text) return "0";
    for (; *text; ++text)
        if (!byte_class((unsigned char)*text, kind)) return "0";
    return "1";
}

const char *jbc_iscntrl(const char *text) { return all_in_class(text, 'C'); }
const char *jbc_isgraph(const char *text) { return all_in_class(text, 'G'); }
const char *jbc_isprint(const char *text) { return all_in_class(text, 'P'); }
const char *jbc_ispunct(const char *text) { return all_in_class(text, 'U'); }
const char *jbc_isxdigit(const char *text) { return all_in_class(text, 'X'); }

/* Pair the elements of two dynamic arrays as ADDS does. The callback sees
   NULL for an element that has no counterpart. */
static const char *pair_elements(const char *left, const char *right,
                                 const char *(*each)(const char *, const char *, const void *),
                                 const void *context)
{
    struct array_cursor lhs = array_cursor(left, 0, 1);
    struct array_cursor rhs = array_cursor(right, 0, 1);
    char *left_items = split_array_items(left, NULL);
    char *right_items = split_array_items(right, NULL);
    const char *out = "";
    for (;;) {
        const char *a = lhs.present ? cursor_value(&lhs, left, left_items) : NULL;
        const char *b = rhs.present ? cursor_value(&rhs, right, right_items) : NULL;
        out = jbc_concat(out, each(a, b, context));
        unsigned mark = lhs.mark < rhs.mark ? lhs.mark : rhs.mark;
        if (mark == 256) break;
        out = jbc_concat(out, (const char[]){(char)mark, '\0'});
        advance_array_item(&lhs, mark);
        advance_array_item(&rhs, mark);
    }
    free(left_items);
    free(right_items);
    return out;
}

/* ANDS and ORS: a missing or empty element is false (TAFC PB201214:
   ANDS('':@VM:1, 1:@VM:'') is 0]0, ORS('', 0) is 0;
   tests/tafc/multivalue-functions.b). */
static const char *and_pair(const char *a, const char *b, const void *context)
{
    (void)context;
    return a && b && *a && *b && jbc_truth(a) && jbc_truth(b) ? "1" : "0";
}

static const char *or_pair(const char *a, const char *b, const void *context)
{
    (void)context;
    return (a && *a && jbc_truth(a)) || (b && *b && jbc_truth(b)) ? "1" : "0";
}

struct source_location {
    const char *file;
    int line, column;
};

/* MODS: X - INT(X / Y) * Y, with '' and a missing element as 0, and the
   dividend for a zero divisor (TAFC PB201214: MODS('':@VM:5, 3:@VM:0) is
   0]5; tests/tafc/multivalue-functions.b). */
static const char *mod_pair(const char *a, const char *b, const void *context)
{
    const struct source_location *at = context;
    if (!a || !*a) a = "0";
    if (!b || !*b) b = "0";
    struct decimal divisor;
    if (parse_decimal(b, &divisor) && !divisor.sign) return a;
    return jbc_mod(a, b, "MODS requires numeric elements", at->file, at->line, at->column);
}

const char *jbc_ands(const char *left, const char *right)
{
    return pair_elements(left, right, and_pair, NULL);
}

const char *jbc_ors(const char *left, const char *right)
{
    return pair_elements(left, right, or_pair, NULL);
}

const char *jbc_mods(const char *left, const char *right, const char *file, int line, int column)
{
    struct source_location at = {file, line, column};
    return pair_elements(left, right, mod_pair, &at);
}

/* IFS selects, for each element of the condition, the element at the same
   field, value and subvalue position of the true or false array. A null
   condition is false and a missing element is empty. */
const char *jbc_ifs(const char *condition, const char *when_true, const char *when_false)
{
    char *items = split_array_items(condition, NULL);
    const char *out = "";
    int64_t position[3] = {1, 1, 1};
    const char *field = condition;
    for (const char *item = items;;) {
        const char *end = item + strlen(item);
        unsigned char mark = (unsigned char)condition[end - items];
        /* Address the value or subvalue only when the condition has one. */
        size_t field_length = strcspn(field, "\376");
        int depth = memchr(field, 253, field_length) || memchr(field, 252, field_length) ? 2 : 1;
        const char *value = condition + (item - items);
        while (value > field && (unsigned char)value[-1] != 253) --value;
        size_t value_length = strcspn(value, "\376\375");
        if (memchr(value, 252, value_length)) depth = 3;
        const char *source = *item && jbc_truth(item) ? when_true : when_false;
        out = jbc_concat(out, array_part(source, jbc_size(source), position, depth, 0, NULL, 0));
        if (!mark) break;
        out = jbc_concat(out, (const char[]){(char)mark, '\0'});
        if (mark == 254) {
            ++position[0]; position[1] = position[2] = 1;
            field = condition + (end - items) + 1;
        } else if (mark == 253) {
            ++position[1]; position[2] = 1;
        } else {
            ++position[2];
        }
        item = end + 1;
    }
    free(items);
    return out;
}

/* SEQS, CHARS and STRS treat an empty element as SEQ, CHAR and STR do:
   0, byte 0 and '' (TAFC PB201214, tests/tafc/literals-and-trim.b). */
static const char *seq_element(const char *item)
{
    return jbc_seq(item);
}

const char *jbc_seqs(const char *source)
{
    return map_elements(source, seq_element);
}

const char *jbc_chars(const char *source, const char *file, int line, int column)
{
    char *items = split_array_items(source, NULL);
    const char *out = "";
    for (const char *item = items;;) {
        const char *end = item + strlen(item);
        char mark[2] = {source[end - items], '\0'};
        out = jbc_concat(out, jbc_char(item, file, line, column));
        out = jbc_concat(out, mark);
        if (!*mark) break;
        item = end + 1;
    }
    free(items);
    return out;
}

const char *jbc_strs(const char *source, const char *count, const char *file, int line, int column)
{
    if (!*count) numeric_error(file, line, column, "STRS requires a numeric repeat count");
    char *items = split_array_items(source, NULL);
    const char *out = "";
    for (const char *item = items;;) {
        const char *end = item_end(source, items, item);
        char mark[2] = {source[end - items], '\0'};
        out = jbc_concat(out, jbc_str(item_value(source, item, end), count, file, line, column));
        out = jbc_concat(out, mark);
        if (!*mark) break;
        item = end + 1;
    }
    free(items);
    return out;
}

/* SOUNDEX keeps the first letter and codes the later consonants, one to
   three digits. As in TAFC PB201214 (tests/tafc/snippet-sweep-functions.b),
   a code that repeats the one before it is dropped, whatever stands
   between the two letters, and the first letter's own code does not count:
   Jackson is J25, Lloyd L43, Pfister P123 and Abab A1. */
const char *jbc_soundex(const char *text)
{
    static const char codes[] = "01230120022455012623010202";
    while (*text && !ascii_alpha((unsigned char)*text)) ++text;
    if (!*text) return "";
    char *out = allocate(4);
    int length = 0;
    out[length++] = ascii_upper((unsigned char)*text);
    char previous = '0';
    for (++text; *text && length < 4; ++text) {
        if (!ascii_alpha((unsigned char)*text)) continue;
        char code = codes[ascii_upper((unsigned char)*text) - 'A'];
        if (code == '0' || code == previous) continue;
        previous = code;
        out[length++] = code;
    }
    out[length] = '\0';
    return out;
}

#ifdef JBC_REGEXP
#include <regex.h>

/* REGEXP returns the one-based position of the first match, 0 when there
   is none and -1 for an invalid POSIX extended expression. */
const char *jbc_regexp(const char *text, const char *expression)
{
    regex_t pattern;
    if (regcomp(&pattern, expression, REG_EXTENDED)) return "-1";
    regmatch_t match;
    int status = regexec(&pattern, text, 1, &match, 0);
    regfree(&pattern);
    if (status) return "0";
    return size_value((uintmax_t)match.rm_so + 1);
}
#endif

#ifdef JBC_TIMESTAMP
static int64_t adjustment_field(const char *changes, int index, const char *file, int line, int column)
{
    int64_t position[1] = {index};
    const char *field = array_part(changes, jbc_size(changes), position, 1, 0, NULL, 0);
    if (!*field) return 0;
    struct decimal n;
    /* A fraction truncates, as TAFC PB201214 takes 1.5 years as 1. */
    if (!parse_decimal(field, &n)) return 0;
    if (n.digits > 12) numeric_error(file, line, column, "CHANGETIMESTAMP adjustment out of range");
    return index_value(field);
}

/* Years^Months^Weeks^Days^Hours^Minutes^Seconds^Milliseconds. Years and
   months move along the UTC calendar, keeping the day of the month where
   it exists and otherwise using the month's last day (provisional). */
const char *jbc_changetimestamp(const char *stamp, const char *changes,
                                const char *file, int line, int column)
{
    int64_t ms = milliseconds(stamp, "CHANGETIMESTAMP requires a numeric timestamp", file, line, column);
    int64_t field[8];
    for (int i = 0; i < 8; ++i) field[i] = adjustment_field(changes, i + 1, file, line, column);
    if (field[0] || field[1]) {
        int64_t day = floor_div(ms, 86400000), clock = ms - day * 86400000;
        int64_t ordinal = day + UNIX_EPOCH_ORDINAL;
        int64_t year = 1 + 400 * floor_div(ordinal, 146097);
        int64_t remaining = ordinal - floor_div(ordinal, 146097) * 146097;
        while (remaining >= 365 + leap_year((int)year)) remaining -= 365 + leap_year((int)year++);
        int month = 1;
        while (remaining >= month_length((int)year, month)) remaining -= month_length((int)year, month++);
        int64_t months = (year * 12 + month - 1) + field[0] * 12 + field[1];
        year = floor_div(months, 12);
        month = (int)(months - year * 12) + 1;
        if (year < 1 || year > 9999) numeric_error(file, line, column, "CHANGETIMESTAMP result out of range");
        int64_t date = remaining + 1;
        if (date > month_length((int)year, month)) date = month_length((int)year, month);
        int64_t years = year - 1;
        ordinal = years * 365 + years / 4 - years / 100 + years / 400 + date - 1;
        for (int m = 1; m < month; ++m) ordinal += month_length((int)year, m);
        ms = (ordinal - UNIX_EPOCH_ORDINAL) * 86400000 + clock;
    }
    static const int64_t unit[] = {0, 0, 604800000, 86400000, 3600000, 60000, 1000, 1};
    for (int i = 2; i < 8; ++i) ms += field[i] * unit[i];
    return milliseconds_value(ms);
}
#endif

#ifdef JBC_PUTENV
const char *jbc_delenv(const char *name)
{
    if (!*name || strchr(name, '=') || !getenv(name)) return "0";
    return unsetenv(name) == 0 ? "1" : "0";
}
#endif

#ifdef JBC_HOST_INFO
#include <grp.h>
#include <pwd.h>
#include <sys/stat.h>

/* DIR returns size^date^time^D, with the date and time in internal format
   for the local zone. jbcc returns an empty string for a missing path. */
const char *jbc_dir(const char *path)
{
    struct stat info;
    if (!*path || stat(path, &info) != 0) return "";
    time_t stamp = info.st_mtime;
    struct tm local;
    if (!localtime_r(&stamp, &local)) return "";
    int directory = S_ISDIR(info.st_mode);
    char *out = allocate(64);
    snprintf(out, 65, "%jd\376%s\376%d\376%s", directory ? (intmax_t)0 : (intmax_t)info.st_size,
             internal_date(local.tm_year + 1900, local.tm_yday + 1),
             local.tm_hour * 3600 + local.tm_min * 60 + local.tm_sec, directory ? "D" : "");
    return out;
}

static int user_id(const char *uid, uid_t *out)
{
    struct decimal n;
    if (!parse_decimal(uid, &n) || n.sign < 0 || n.places || n.digits > 9) return 0;
    *out = (uid_t)strtoul(uid, NULL, 10);
    return 1;
}

const char *jbc_getusername(const char *uid)
{
    uid_t id;
    struct passwd *entry = user_id(uid, &id) ? getpwuid(id) : NULL;
    return entry ? strcpy(allocate(strlen(entry->pw_name)), entry->pw_name) : "";
}

/* The guide says Windows returns zero, so the result is the user's
   primary group number rather than its name. */
const char *jbc_getusergroup(const char *uid)
{
    uid_t id;
    struct passwd *entry = user_id(uid, &id) ? getpwuid(id) : NULL;
    return entry ? size_value((uintmax_t)entry->pw_gid) : "";
}
#endif

#ifdef JBC_CACHE
/* The JBC.h in-memory cache: named buckets of items with hit, get and put
   counters and a size limit. Values outlive the runtime's string
   collector, so the cache keeps its own copies. */
struct cache_item {
    struct cache_item *next;
    char *key, *value;
    uint64_t used;
};

struct cache_bucket {
    struct cache_bucket *next;
    char *name;
    struct cache_item *items;
    uint64_t count, hits, gets, puts, max_size, threshold;
};

enum { CACHE_DEFAULT_SIZE = 1048576, CACHE_DEFAULT_THRESHOLD = 90 };
static struct cache_bucket *cache_buckets;
static uint64_t cache_clock;

static char *cache_copy(const char *text)
{
    char *copy = malloc(strlen(text) + 1);
    if (!copy) fail("out of memory");
    return strcpy(copy, text);
}

static struct cache_bucket *cache_bucket(const char *name, int create)
{
    struct cache_bucket **link = &cache_buckets;
    for (; *link; link = &(*link)->next)
        if (!strcmp((*link)->name, name)) return *link;
    if (!create) return NULL;
    struct cache_bucket *bucket = calloc(1, sizeof *bucket);
    if (!bucket) fail("out of memory");
    bucket->name = cache_copy(name);
    bucket->max_size = CACHE_DEFAULT_SIZE;
    bucket->threshold = CACHE_DEFAULT_THRESHOLD;
    *link = bucket;
    return bucket;
}

static struct cache_item **cache_item(struct cache_bucket *bucket, const char *key)
{
    struct cache_item **link = &bucket->items;
    while (*link && strcmp((*link)->key, key)) link = &(*link)->next;
    return link;
}

static void cache_remove(struct cache_bucket *bucket, struct cache_item **link)
{
    struct cache_item *item = *link;
    *link = item->next;
    --bucket->count;
    free(item->key);
    free(item->value);
    free(item);
}

static void cache_empty(struct cache_bucket *bucket)
{
    while (bucket->items) cache_remove(bucket, &bucket->items);
    bucket->hits = bucket->gets = bucket->puts = 0;
}

/* The guide purges "the most outdated data" once the size exceeds
   CACHE_MAX_SIZE * CACHE_PURGE_THRESHOLD / 100. TAFC PB201214 counts the
   size in items (CACHE_SIZE reports the item count, and three items stay
   under a maximum of 10 at 60%: tests/snippets/cache.b). jbcc removes the
   least recently written or read items until the bucket is back under that
   limit (provisional). */
static void cache_purge(struct cache_bucket *bucket)
{
    uint64_t limit = bucket->max_size / 100 * bucket->threshold
                   + bucket->max_size % 100 * bucket->threshold / 100;
    while (bucket->items && bucket->count > limit) {
        struct cache_item **oldest = &bucket->items;
        for (struct cache_item **link = &bucket->items; *link; link = &(*link)->next)
            if ((*link)->used < (*oldest)->used) oldest = link;
        cache_remove(bucket, oldest);
    }
}

static int cache_number(const char *text, uint64_t *out)
{
    struct decimal n;
    if (!parse_decimal(text, &n) || n.sign < 0 || n.digits > 18) return 0;
    *out = 0;
    for (size_t i = 0; i < n.digits; ++i) *out = *out * 10 + (uint64_t)(n.whole[i] - '0');
    return 1;
}

const char *jbc_cache_put(const char *name, const char *key, const char *value)
{
    struct cache_bucket *bucket = cache_bucket(name, 1);
    struct cache_item **link = cache_item(bucket, key);
    if (*link) {
        free((*link)->value);
    } else {
        *link = calloc(1, sizeof **link);
        if (!*link) fail("out of memory");
        (*link)->key = cache_copy(key);
        ++bucket->count;
    }
    (*link)->value = cache_copy(value);
    (*link)->used = ++cache_clock;
    ++bucket->puts;
    cache_purge(bucket);
    return "";
}

const char *jbc_cache_get(const char *name, const char *key)
{
    struct cache_bucket *bucket = cache_bucket(name, 0);
    if (!bucket) return "";
    ++bucket->gets;
    struct cache_item *item = *cache_item(bucket, key);
    if (!item) return "";
    ++bucket->hits;
    item->used = ++cache_clock;
    return strcpy(allocate(strlen(item->value)), item->value);
}

const char *jbc_cache_exists(const char *name, const char *key)
{
    struct cache_bucket *bucket = cache_bucket(name, 0);
    return bucket && *cache_item(bucket, key) ? "1" : "0";
}

const char *jbc_cache_delete(const char *name, const char *key)
{
    struct cache_bucket *bucket = cache_bucket(name, 0);
    struct cache_item **link = bucket ? cache_item(bucket, key) : NULL;
    if (link && *link) cache_remove(bucket, link);
    return "";
}

/* CacheClear drops the bucket, so its statistics and options start again:
   a CacheGet afterwards counts nothing in TAFC PB201214. */
const char *jbc_cache_clear(const char *name)
{
    for (struct cache_bucket **link = &cache_buckets; *link; link = &(*link)->next) {
        struct cache_bucket *bucket = *link;
        if (strcmp(bucket->name, name)) continue;
        *link = bucket->next;
        cache_empty(bucket);
        free(bucket->name);
        free(bucket);
        break;
    }
    return "";
}

const char *jbc_cache_clear_all(void)
{
    while (cache_buckets) {
        struct cache_bucket *bucket = cache_buckets;
        cache_buckets = bucket->next;
        cache_empty(bucket);
        free(bucket->name);
        free(bucket);
    }
    return "";
}

const char *jbc_cache_clear_stats(const char *name)
{
    struct cache_bucket *bucket = cache_bucket(name, 0);
    if (bucket) bucket->hits = bucket->gets = bucket->puts = 0;
    return "";
}

static int compare_names(const void *left, const void *right)
{
    return strcmp(*(const char *const *)left, *(const char *const *)right);
}

/* TAFC sorts both lists by name, as the guide notes for TAFJ. */
static const char *joined_names(const char **names, size_t count, const char *delimiter)
{
    qsort(names, count, sizeof *names, compare_names);
    const char *out = "";
    for (size_t i = 0; i < count; ++i)
        out = jbc_concat(i ? jbc_concat(out, delimiter) : out, names[i]);
    free(names);
    return out;
}

const char *jbc_cache_key_list(const char *name, const char *delimiter)
{
    struct cache_bucket *bucket = cache_bucket(name, 0);
    if (!bucket || !bucket->count) return "";
    const char **names = malloc(bucket->count * sizeof *names);
    if (!names) fail("out of memory");
    size_t count = 0;
    for (struct cache_item *item = bucket->items; item; item = item->next) names[count++] = item->key;
    return joined_names(names, count, delimiter);
}

const char *jbc_cache_bucket_list(const char *delimiter)
{
    size_t count = 0;
    for (struct cache_bucket *bucket = cache_buckets; bucket; bucket = bucket->next) ++count;
    if (!count) return "";
    const char **names = malloc(count * sizeof *names);
    if (!names) fail("out of memory");
    count = 0;
    for (struct cache_bucket *bucket = cache_buckets; bucket; bucket = bucket->next) names[count++] = bucket->name;
    return joined_names(names, count, delimiter);
}

/* Unknown counters and options read as zero (provisional). */
const char *jbc_cache_stats(const char *name, const char *counter)
{
    struct cache_bucket *bucket = cache_bucket(name, 0);
    uint64_t id;
    if (!bucket || !cache_number(counter, &id)) return "0";
    switch (id) {
    case 1: return size_value(bucket->hits);
    case 2: return size_value(bucket->gets);
    case 3: return size_value(bucket->puts);
    /* TAFC PB201214 reports the number of items as CACHE_SIZE, not bytes
       (tests/tafc/misc-section-4.b). */
    case 4:
    case 5: return size_value(bucket->count);
    default: return "0";
    }
}

const char *jbc_cache_get_option(const char *name, const char *option)
{
    struct cache_bucket *bucket = cache_bucket(name, 0);
    uint64_t id;
    if (!bucket || !cache_number(option, &id)) return "0";
    if (id == 1) return size_value(bucket->max_size);
    if (id == 2) return size_value(bucket->threshold);
    return "0";
}

/* The guide gives the threshold as a percentage from 1 to 100; jbcc
   ignores other values and nonnumeric sizes (provisional). */
const char *jbc_cache_set_option(const char *name, const char *option, const char *value)
{
    struct cache_bucket *bucket = cache_bucket(name, 1);
    uint64_t id, number;
    if (!cache_number(option, &id) || !cache_number(value, &number)) return "";
    if (id == 1) bucket->max_size = number;
    else if (id == 2 && number >= 1 && number <= 100) bucket->threshold = number;
    cache_purge(bucket);
    return "";
}
#endif

#undef numeric_error
#undef assign_value
#undef file_result
#undef file_succeeded
#undef change_substrings
#undef buffers
#undef select_lists
#undef seq_depth
