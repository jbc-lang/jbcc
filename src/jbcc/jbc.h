/* jbcc runtime interface: what the C that jbcc generates uses of the
   runtime (jbc.c). A program's feature macros (JBC_REPORT and the like)
   come before it. jbcc pastes this header and the runtime into a
   standalone program; a build that compiles the runtime once into an
   object, with every feature, includes it instead
   (tools/runtime_object.py). */
#ifndef JBC_H
#define JBC_H

#if defined(JBC_SEQUENTIAL) && defined(__APPLE__) && !defined(_DARWIN_C_SOURCE)
#define _DARWIN_C_SOURCE 1
#endif
#if (defined(JBC_SEQUENTIAL) || defined(JBC_SAVED_LISTS) || defined(JBC_HASHED_FILES) || defined(JBC_REPORT) || defined(JBC_TERMINAL) || defined(JBC_HUSH) || defined(JBC_SLEEP) || defined(JBC_EXECUTE) || defined(JBC_PUTENV) || defined(JBC_HOST_INFO) || defined(JBC_REGEXP) || defined(JBC_XML) || defined(JBC_SESSION) || defined(JBC_TIMESTAMP)) && !defined(_POSIX_C_SOURCE)
#define _POSIX_C_SOURCE 200809L
#endif

#include <errno.h>
#include <float.h>
#include <limits.h>
#include <math.h>
#include <inttypes.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#if defined(JBC_SESSION) && !defined(__wasi__)
#include <sys/utsname.h>
#endif
#ifdef __wasi__
#include <wasi/api.h>
#endif
#if defined(JBC_XML) && !defined(__wasi__)
#include <dlfcn.h>
#endif

struct jbc_buffer {
    struct jbc_buffer *next;
    size_t length; /* SIZE_MAX unless the text holds byte 0 (NUL-BYTES.md) */
    char text[];
};

/* Cursor state belongs to the variable, including when passed by reference. */
typedef struct {
    const char *value;
    size_t remove_offset;
    int array_list;
} jbc_variable;

typedef struct {
    jbc_variable *values;
    const int *bounds;
    int rank;
    size_t count;
} jbc_matrix;

/* Live matrix and COMMON slots can hold values allocated inside a loop. */
struct jbc_slots {
    struct jbc_slots *next;
    const char *name;
    size_t count;
    int rank;
    int *bounds;
    jbc_variable values[];
};

typedef void (*jbc_exit_callback)(jbc_variable *argument);

/* UTF.method(arguments): a UTF argument is a scalar by reference, or a
   whole matrix (scalar NULL); by_value marks an expression, whose
   temporary the call copies before keeping it (jbc.c, TUT.md). */
typedef struct {
    jbc_variable *scalar;
    jbc_matrix matrix;
    int by_value;
} jbc_utf_argument;

/* A record another process holds (file_result); PRINTER ON, OFF, CLOSE
   and RESET; and how OPENSEQ opens a file. */
enum { JBC_LOCKED = -2 };
enum printer_mode { JBC_PRINTER_ON, JBC_PRINTER_OFF, JBC_PRINTER_CLOSE, JBC_PRINTER_RESET };
enum sequential_access { SEQ_READ_WRITE, SEQ_READ_ONLY, SEQ_WRITE_ONLY };

/* Output: with JBC_REPORT, PRINT goes to the channel PRINTER ON chose and
   through the HEADING and FOOTING of each; without it, to stdout. */
#define JBC_SCREEN (-1)
#ifdef JBC_REPORT
extern int jbc_print_channel;
void jbc_output(int channel, const char *text, const char *file, int line, int column);
#else
#define jbc_print_channel JBC_SCREEN
#define jbc_output(channel, text, file, line, column) ((void)(channel), (void)fwrite((text), 1, jbc_size(text), stdout))
#endif

#ifdef JBC_CALLONEXIT
void jbc_run_exit_callbacks(void);
#else
#define jbc_run_exit_callbacks() ((void)0)
#endif
#define jbc_terminate(status) do { jbc_run_exit_callbacks(); exit(status); } while (0)

/* Defined by the program beside its routines (compiler.py renders them):
   the most members any unit declares for a named COMMON block, or 0; the
   routine CALLONEXIT names; and for a unit test, the target a UTF call
   runs, the routine of a component method and the file of a table. */
size_t jbc_common_size(const char *name);
jbc_exit_callback jbc_find_exit_callback(const char *name, size_t length);
int jbc_utf_call_target(const char *name, int count, const jbc_utf_argument *params,
                        const char **result);
const char *jbc_utf_routine_name(const char *method);
const char *jbc_utf_table_file(const char *table);

/* Runtime state the generated code reads and sets. */
extern struct jbc_buffer *jbc_buffers;
extern const char *jbc_command_line;
extern const char *jbc_input_prompt;
extern int jbc_emulation_prime;
extern int jbc_precision;
extern unsigned jbc_seq_depth;
extern jbc_variable jbc_select_lists[12];
extern jbc_variable jbc_constant_list;
extern jbc_variable jbc_record_id;
extern jbc_variable jbc_record;
extern jbc_variable jbc_filename;
extern jbc_variable jbc_company_no;
extern jbc_variable jbc_user_return_code;
extern jbc_variable jbc_application_id;
extern jbc_variable jbc_default_file;

/* Runtime helpers the generated code calls by their jbc.c names. */
void jbc_numeric_error(const char *file, int line, int column, const char *message);
void jbc_assign_value(jbc_variable *slot, const char *value);
int jbc_file_result(int status);
int jbc_file_succeeded(int status);
const char *jbc_change_substrings(const char *source, const char *search, const char *replacement,
                                  int64_t start, int64_t count);
void jbc_hush(const char *value, const char *file, int line, int column);

/* The runtime's functions, in jbc.c's order. */
void jbc_inputnull(const char *value);
size_t jbc_size(const char *value);
void jbc_cleardata(void);
const char *jbc_take_data(void);
void jbc_data(const char *text);
void jbc_finish(void);
void jbc_init_arguments(int argc, char **argv);
const char *jbc_concat(const char *left, const char *right);
const char *jbc_num(const char *value);
int jbc_truth(const char *value);
int jbc_compare(const char *left, const char *right, int precision);
void jbc_input_ended(const char *statement, const char *file, int line, int column);
int jbc_transaction(int sync, const char *note, const char *file, int line, int column,
                    const char *message);
const char *jbc_get_argument(const char *position, const char *file, int line, int column);
const char *jbc_sentence(const char *position, const char *file, int line, int column);
int jbc_jump_index(const char *value, int count, int gosub, const char *file, int line,
                   int column);
void jbc_set_precision(const char *value, const char *file, int line, int column);
const char *jbc_arithmetic(char op, const char *left, const char *right,
                           const char *file, int line, int column);
const char *jbc_quiet_number(const char *value);
const char *jbc_div(const char *dividend, const char *divisor,
                    const char *file, int line, int column);
const char *jbc_sum(const char *source, const char *file, int line, int column);
const char *jbc_summation(const char *source, const char *file, int line, int column);
const char *jbc_for_start(const char *value);
int jbc_for_test(const char *value, const char *limit, const char *step,
                 const char *file, int line, int column);
jbc_variable *jbc_element(jbc_variable *base, size_t index);
int jbc_callj(const char *class_name, const char *method, const char *argument,
              jbc_variable *result, const char *file, int line, int column);
const char *jbc_getenv(const char *name, jbc_variable *out);
const char *jbc_putenv(const char *assignment);
const char *jbc_chdir(const char *path);
const char *jbc_getcwd(jbc_variable *target);
jbc_variable *jbc_storage(size_t count, const char *name);
void jbc_clearcommon(void);
int jbc_dimension(const char *text, const char *file, int line, int column);
int jbc_unassigned_value(const char *value);
struct jbc_slots *jbc_matrix_storage(struct jbc_slots *previous, const char *key,
                                     int rank, const int *bounds, const char *mismatch,
                                     const char *file, int line, int column);
void jbc_dimension_mat_parameter(jbc_matrix *matrix, struct jbc_slots **owned,
                                 int rank, const int *bounds, const char *file, int line, int column);
void jbc_release(jbc_variable *slots);
void jbc_matrix_fill(jbc_variable *dest, size_t count, const char *value);
void jbc_matrix_assign(jbc_variable *dest, int rank, const int *bounds, const char *value);
void jbc_matrix_copy(jbc_matrix dest, jbc_matrix src, const char *name,
                     const char *file, int line, int column);
const char *jbc_matbuild(const jbc_variable *src, int rank, const int *bounds,
                         const char *start, const char *end, const char *delimiter,
                         const char *name, const char *file, int line, int column);
size_t jbc_matrix_index(int rank, const int *bounds, int count, const char **indices,
                        const char *file, int line, int column);
size_t jbc_matrix_read_index(int rank, const int *bounds, int count, const char **indices,
                             const char *file, int line, int column);
void jbc_collect(struct jbc_buffer *mark, const char ***live);
const char *jbc_array(const char *s, const char **indices, int count, const char *replacement);
const char *jbc_extract(const char *text, const char **indices, int count,
                        const char *file, int line, int column);
const char *jbc_read(jbc_variable *slot, const char *name, const char *file, int line, int column);
const char *jbc_delete(const char *text, const char **indices, int count,
                       const char *file, int line, int column);
void jbc_del(jbc_variable *slot, const char **indices, int count, const char *name,
             const char *file, int line, int column);
const char *jbc_callonexit(const char *request);
void jbc_init_session(void);
const char *jbc_para_sentence(void);
const char *jbc_port_number(const char *file, int line, int column);
const char *jbc_login_name(void);
const char *jbc_account_name(void);
const char *jbc_account_path(const char *file, int line, int column);
const char *jbc_uid(void);
const char *jbc_process_id(void);
const char *jbc_terminal_type(void);
const char *jbc_terminal_name(void);
const char *jbc_user_root(void);
void jbc_set_user_root(const char *value, const char *file, int line, int column);
const char *jbc_userstats(const char *file, int line, int column);
const char *jbc_inmat(int rank, const int *bounds);
void jbc_assign_system(const char *value, const char *key, const char *file, int line, int column);
void jbc_file_failed(const char *variable, const char *message, const char *file, int line,
                     int column);
void jbc_check_file(const char *variable, const char *message, const char *file, int line,
                    int column);
const char *jbc_status(void);
int jbc_rewind(const char *channel, const char *file, int line, int column);
int jbc_readt(jbc_variable *out, const char *channel, const char *file, int line, int column);
int jbc_writet(const char *record, const char *channel, const char *file, int line, int column);
int jbc_weof(const char *channel, const char *file, int line, int column);
const char *jbc_system_return_code(void);
void jbc_matparse(jbc_variable *dest, int rank, const int *bounds,
                  const char *start, const char *end, const char *source,
                  const char *delimiter, jbc_variable *setting,
                  const char *file, int line, int column);
const char *jbc_remove(jbc_variable *out, jbc_variable *source, jbc_variable *setting,
                const char *name, const char *file, int line, int column);
const char *jbc_compare_strings(const char *left, const char *right, const char *justification,
                                const char *file, int line, int column);
int jbc_find(int substring, const char *needle, const char *source, const char *occurrence,
             jbc_variable *field, jbc_variable *value, jbc_variable *subvalue,
             const char *file, int line, int column);
int jbc_locate(const char *needle, const char *source, int mark, const char *start,
               const char *order, jbc_variable *position, const char *file, int line, int column);
int jbc_locate_at(const char *needle, const char *source, const char **coordinates,
                  int count, const char *start, const char *order,
                  jbc_variable *position, const char *file, int line, int column);
const char *jbc_dround(const char *value, const char *precision,
                       const char *file, int line, int column);
const char *jbc_smul(const char *left, const char *right, const char *precision,
                     const char *file, int line, int column);
const char *jbc_sdiv(const char *left, const char *right, const char *precision,
                     const char *file, int line, int column);
const char *jbc_rnd(const char *value, const char *file, int line, int column);
const char *jbc_mod(const char *left, const char *right, const char *operand_error,
                    const char *file, int line, int column);
const char *jbc_sort(const char *source);
const char *jbc_maximum(const char *source);
const char *jbc_minimum(const char *source);
const char *jbc_abs(const char *value, const char *file, int line, int column);
const char *jbc_neg(const char *value, const char *file, int line, int column);
const char *jbc_negate(const char *value, const char *file, int line, int column);
const char *jbc_fmt(const char *text, const char *mask, const char *file, int line, int column);
const char *jbc_alpha(const char *text);
const char *jbc_isdigit(const char *text);
const char *jbc_isalnum(const char *text);
const char *jbc_isupper(const char *text);
const char *jbc_islower(const char *text);
const char *jbc_isspace(const char *text);
const char *jbc_matches(const char *text, const char *pattern);
const char *jbc_matchfield(const char *text, const char *pattern, const char *field,
                           const char *file, int line, int column);
const char *jbc_time(const char *file, int line, int column);
const char *jbc_timestamp(const char *file, int line, int column);
const char *jbc_maketimestamp(const char *date, const char *time, const char *zone,
                              const char *file, int line, int column);
const char *jbc_localdate(const char *stamp, const char *zone, const char *file, int line, int column);
const char *jbc_localtime(const char *stamp, const char *zone, const char *file, int line, int column);
const char *jbc_timediff(const char *first, const char *second, const char *mask,
                         const char *file, int line, int column);
const char *jbc_timezone(void);
const char *jbc_uniquekey(const char *file, int line, int column);
const char *jbc_date(const char *file, int line, int column);
void jbc_init_startup_clock(void);
const char *jbc_startup_date(const char *file, int line, int column);
const char *jbc_startup_time(const char *file, int line, int column);
const char *jbc_startup_date_part(char part, const char *file, int line, int column);
const char *jbc_iconv(const char *value, const char *mask, const char *file, int line, int column);
const char *jbc_timedate(const char *file, int line, int column);
const char *jbc_oconv(const char *value, const char *mask, const char *file, int line, int column);
const char *jbc_trim(const char *text, const char *character, const char *mode,
                     const char *file, int line, int column);
const char *jbc_trim_array(const char *source, char mode);
const char *jbc_ascii(const char *value);
const char *jbc_ebcdic(const char *value);
const char *jbc_utf8(const char *value);
const char *jbc_latin1(const char *value, const char *file, int line, int column);
const char *jbc_convert(const char *text, const char *from, const char *to);
const char *jbc_quote(const char *text);
const char *jbc_squote(const char *text);
const char *jbc_upcase(const char *text);
const char *jbc_downcase(const char *text);
const char *jbc_raise(const char *text);
const char *jbc_lower(const char *text);
const char *jbc_len(const char *s);
const char *jbc_checksum(const char *text, const char *file, int line, int column);
const char *jbc_fold(const char *text, const char *size, const char *file, int line, int column);
const char *jbc_not(const char *s);
const char *jbc_change(const char *text, const char *search, const char *replacement,
                       const char *limit, const char *first,
                       const char *message, const char *file, int line, int column);
const char *jbc_count(const char *s, const char *separator);
const char *jbc_dcount(const char *s, const char *separator);
const char *jbc_col1(void);
const char *jbc_col2(void);
const char *jbc_groupstore(const char *target, const char *value, const char *start,
                           const char *replace, const char *delimiter,
                           const char *file, int line, int column);
const char *jbc_field(const char *s, const char *separator, const char *start,
                      const char *count, const char *file, int line, int column);
const char *jbc_field_replace(const char *s, const char *separator, const char *start,
                              const char *count, const char *file, int line, int column,
                              const char *replacement, int append);
const char *jbc_reuse_scalar(const char *value, const char *message, const char *file, int line, int column);
const char *jbc_splice(const char *left, const char *separator, const char *right,
                       int reuse_left, int reuse_right);
const char *jbc_cats(const char *left, const char *right, int reuse_left, int reuse_right);
const char *jbc_nums(const char *source);
const char *jbc_nots(const char *source);
const char *jbc_lens(const char *source);
const char *jbc_counts(const char *source, const char *needle);
const char *jbc_iconvs(const char *source, const char *mask, const char *file, int line, int column);
const char *jbc_oconvs(const char *source, const char *mask, const char *file, int line, int column);
const char *jbc_fmts(const char *source, const char *mask, const char *file, int line, int column);
const char *jbc_adds(const char *left, const char *right, int reuse_left, int reuse_right,
                     const char *file, int line, int column);
const char *jbc_subs(const char *left, const char *right, int reuse_left, int reuse_right,
                     const char *file, int line, int column);
const char *jbc_muls(const char *left, const char *right, int reuse_left, int reuse_right,
                     const char *file, int line, int column);
const char *jbc_divs(const char *left, const char *right, int reuse_left, int reuse_right,
                     const char *file, int line, int column);
const char *jbc_divide_reuse(const char *left, const char *right, int reuse_left, int reuse_right,
                             const char *file, int line, int column);
const char *jbc_reuse_operator(char op, const char *left, const char *right, int reuse_left,
                               int reuse_right, const char *file, int line, int column);
int jbc_has_marks(const char *value);
const char *jbc_operator(char op, const char *left, const char *right,
                         const char *file, int line, int column);
const char *jbc_negs(const char *source, const char *file, int line, int column);
const char *jbc_abss(const char *source, const char *file, int line, int column);
const char *jbc_eqs(const char *left, const char *right, int reuse_left, int reuse_right);
const char *jbc_nes(const char *left, const char *right, int reuse_left, int reuse_right);
const char *jbc_les(const char *left, const char *right, int reuse_left, int reuse_right);
const char *jbc_lts(const char *left, const char *right, int reuse_left, int reuse_right);
const char *jbc_ges(const char *left, const char *right, int reuse_left, int reuse_right);
const char *jbc_gts(const char *left, const char *right, int reuse_left, int reuse_right);
const char *jbc_fields(const char *source, const char *separator, const char *start,
                       const char *count, const char *file, int line, int column);
void jbc_create_memory_file(const char *section, const char *name);
void jbc_seed_memory_lock(const char *name, const char *key);
void jbc_close_local_files(const void *scope);
int jbc_open_file(const char *section, const char *name, jbc_variable *out, const void *scope,
                  jbc_variable *setting);
int jbc_close_file(jbc_variable *slot);
const char *jbc_selected(void);
void jbc_clearselect_all(void);
void jbc_clearselect(jbc_variable *slot, const char *file, int line, int column);
void jbc_formlist(const char *source, jbc_variable *list, jbc_variable *setting);
void jbc_selecte(jbc_variable *list, jbc_variable *setting);
int jbc_select(const char *source, jbc_variable *list, jbc_variable *setting);
int jbc_sselect(const char *source, jbc_variable *list, jbc_variable *setting);
void jbc_init_lists(void);
int jbc_readnext(jbc_variable *list, jbc_variable *key, jbc_variable *mv, jbc_variable *setting,
                 const char *file, int line, int column);
int jbc_os_open_failed(int error);
int jbc_writelist(const char *source, const char *name, jbc_variable *setting);
int jbc_readlist(const char *name, jbc_variable *out, jbc_variable *setting);
int jbc_readlist_from(const char *name, jbc_variable *out, jbc_variable *setting);
void jbc_deletelist(const char *name, const char *file, int line, int column);
int jbc_clear_file(const char *handle, jbc_variable *setting);
int jbc_filelock(const char *handle, jbc_variable *setting);
/* Set for a statement without a LOCKED clause: it waits for a lock that
   another process holds. */
extern int jbc_lock_waits;
int jbc_fileunlock(const char *handle);
int jbc_delete_record(const char *handle, const char *key, jbc_variable *setting);
const char *jbc_trans(const char *filename, const char *keys, const char *field,
                      const char *code, const char *file, int line, int column);
int jbc_read_record(const char *handle, const char *key, jbc_variable *out, jbc_variable *setting);
const char *jbc_recordlocked(const char *handle, const char *key);
int jbc_release_lock(const char *handle, const char *key);
int jbc_readu(const char *handle, const char *key, jbc_variable *out, jbc_variable *setting);
int jbc_readl(const char *handle, const char *key, jbc_variable *out, jbc_variable *setting);
int jbc_recordlocku(const char *handle, const char *key, jbc_variable *setting);
int jbc_matread(const char *handle, const char *key, jbc_variable *dest, int rank,
                const int *bounds, size_t storage_count, jbc_variable *setting, int update);
int jbc_read_field(const char *handle, const char *key, const char *field, jbc_variable *out,
                   jbc_variable *setting, int update, const char *file, int line, int column);
int jbc_write_record(const char *handle, const char *key, const char *value,
                     jbc_variable *setting, int keep_lock);
int jbc_write_field(const char *handle, const char *key, const char *field, const char *value,
                    jbc_variable *setting, int keep_lock, const char *file, int line, int column);
int jbc_matwrite(const char *handle, const char *key, const jbc_variable *src, int rank,
                 const int *bounds, jbc_variable *setting, int keep_lock, const char *name,
                 const char *file, int line, int column);
const char *jbc_char(const char *value, const char *file, int line, int column);
const char *jbc_seq(const char *value);
void jbc_exit(const char *value, const char *file, int line, int column);
void jbc_stop(int aborting, const char *const *args, size_t count);
const char *jbc_update_array(const char *source, const char *value, const char **indices,
                             int count, int inserting, const char *file, int line, int column);
void jbc_ins(jbc_variable *slot, const char *value, const char **indices, int count,
             const char *file, int line, int column);
const char *jbc_index(const char *text, const char *needle, const char *occurrence,
                      const char *file, int line, int column);
const char *jbc_int(const char *value, const char *file, int line, int column);
const char *jbc_bitxor(const char *left, const char *right, const char *file, int line, int column);
const char *jbc_bitand(const char *left, const char *right, const char *file, int line, int column);
const char *jbc_bitnot(const char *value, const char *file, int line, int column);
const char *jbc_bitor(const char *left, const char *right, const char *file, int line, int column);
const char *jbc_dtx(const char *value, const char *file, int line, int column);
const char *jbc_xtd(const char *value);
const char *jbc_str(const char *text, const char *count, const char *file, int line, int column);
const char *jbc_space(const char *value, const char *file, int line, int column);
const char *jbc_spaces(const char *source, const char *file, int line, int column);
const char *jbc_substrings(const char *source, const char *start, const char *length,
                           const char *file, int line, int column);
const char *jbc_substring(const char *text, const char *start, const char *length,
                          const char *file, int line, int column, const char *replacement);
const char *jbc_left(const char *text, const char *length, const char *file, int line, int column);
const char *jbc_right(const char *text, const char *length, const char *file, int line, int column);
const char *jbc_fsub(const char *left, const char *right, const char *file, int line, int column);
const char *jbc_ln(const char *text, const char *file, int line, int column);
const char *jbc_exp(const char *text, const char *file, int line, int column);
const char *jbc_sqrt(const char *text, const char *file, int line, int column);
const char *jbc_pwr(const char *left, const char *right, const char *file, int line, int column);
const char *jbc_sin(const char *s, const char *file, int line, int column);
const char *jbc_cos(const char *s, const char *file, int line, int column);
const char *jbc_collectdata(void);
void jbc_rtndata(const char *value);
void jbc_execute(const char *command, jbc_variable *capture, jbc_variable *returning,
                 jbc_variable *return_list, const char *passlist, const char *passdata,
                 jbc_variable *rtndata, const char *file, int line, int column);
void jbc_chain(const char *command, const char *file, int line, int column);
void jbc_sleep(const char *duration, const char *file, int line, int column);
void jbc_msleep(const char *duration, const char *file, int line, int column);
void jbc_pause(const char *timeout, const char *file, int line, int column);
void jbc_wake(const char *port);
int jbc_input(jbc_variable *out, const char *cursor, const char *limit_text, int suppress_newline, int discard_excess,
              const char *timeout_text, const char *file, int line, int column);
void jbc_break_key(int enabled, const char *file, int line, int column);
void jbc_echo(int enabled);
void jbc_inputclear(const char *file, int line, int column);
int jbc_in(jbc_variable *out, const char *timeout, const char *file, int line, int column);
const char *jbc_keyin(const char *file, int line, int column);
const char *jbc_system(const char *code, const char *file, int line, int column);
const char *jbc_cursor(const char *col, const char *row, const char *file, int line, int column);
int jbc_report_channel(const char *unit, const char *file, int line, int column);
const char *jbc_lptrhigh(void);
void jbc_printer(enum printer_mode mode, const char *unit, const char *file, int line, int column);
void jbc_page(const char *unit, const char *number, const char *file, int line, int column);
void jbc_heading(const char *unit, const char *heading, int no_eject, const char *file, int line, int column);
void jbc_footing(const char *unit, const char *footing, const char *file, int line, int column);
void jbc_printerr(const char *value, const char *file, int line, int column);
void jbc_out(const char *value, const char *file, int line, int column);
void jbc_leave_sequential(const char ***roots);
void jbc_seq_setting(jbc_variable *out, int status);
int jbc_openseq(const char *path, const char *name, int existing, int append,
                enum sequential_access access, int search_path, jbc_variable *out);
int jbc_ttyget(const char *token, jbc_variable *out);
int jbc_ttyset(const char *token, const char *text);
int jbc_osread(const char *path, jbc_variable *out);
int jbc_readseq(const char *token, jbc_variable *out);
int jbc_readblk(const char *token, const char *size, jbc_variable *out,
                const char *source, int line, int column);
int jbc_osbread(const char *token, const char *offset, const char *size, jbc_variable *out);
int jbc_osbwrite(const char *token, const char *offset, const char *value, int nodelay);
int jbc_oswrite(const char *path, const char *value, int append);
int jbc_osdelete(const char *path);
int jbc_deleteseq(const char *path, const char *name);
int jbc_createseq(const char *token, const char *source, int line, int column);
int jbc_seek(const char *token, const char *offset, const char *origin,
             const char *source, int line, int column);
int jbc_flushseq(const char *token, const char *source, int line, int column);
void jbc_timeout(const char *token, const char *seconds, const char *source, int line, int column);
int jbc_nobuf(const char *token);
int jbc_weofseq(const char *token);
int jbc_writeseq(const char *token, const char *value, int append, int flush);
int jbc_writeblk(const char *token, const char *value, const char *source, int line, int column);
int jbc_closeseq(jbc_variable *slot);
int jbc_file_status(const char *handle, jbc_variable *out, jbc_variable *setting,
                    const char *source, int line, int column);
const char *jbc_jbasecoredump(const char *suffix, const char *mode, const char *file, int line, int column);
const char *jbc_validate_product_license(const char *product, const char *file, int line,
                                         int column);
const char *jbc_datelocaletogregorian(const char *date, const char *from, const char *calendar,
                                      const char *to, const char *locale,
                                      const char *file, int line, int column);
const char *jbc_dategregoriantolocale(const char *date, const char *from, const char *calendar,
                                      const char *to, const char *locale,
                                      const char *file, int line, int column);
const char *jbc_crypt(const char *value, const char *key, const char *method, int decrypt,
                      const char *file, int line, int column);
jbc_matrix jbc_utf_scalar_matrix(jbc_variable *scalar);
void jbc_utf_scalar_back(jbc_variable *scalar, jbc_matrix matrix);
const char *jbc_utf_c_function(const char *name, int count, jbc_utf_argument *args);
const char *jbc_utf_stub(const char *name, int count, jbc_utf_argument *args);
const char *jbc_utf(const char *method, int count, jbc_utf_argument *args, const char *file,
                    int line, int column);
const char *jbc_itype(const char *descriptor, const char *file, int line, int column);
const char *jbc_xml_transform(const char *input, const char *stylesheet, jbc_variable *status,
                              const char *reason, const char *file, int line, int column);
int jbc_readxml(const char *handle, const char *key, jbc_variable *out, jbc_variable *setting,
                const char *reason, const char *file, int line, int column);
const char *jbc_indices(const char *handle, const char *index, const char *file, int line, int column);
const char *jbc_fileinfo(const char *handle, const char *key, const char *source, int line, int column);
const char *jbc_ioctl(const char *handle, const char *command, jbc_variable *output,
                      const char *source, int line, int column);
const char *jbc_tan(const char *s, const char *file, int line, int column);
const char *jbc_asin(const char *s, const char *file, int line, int column);
const char *jbc_acos(const char *s, const char *file, int line, int column);
const char *jbc_atan(const char *s, const char *file, int line, int column);
const char *jbc_fadd(const char *left, const char *right, const char *file, int line, int column);
const char *jbc_fmul(const char *left, const char *right, const char *file, int line, int column);
const char *jbc_fdiv(const char *left, const char *right, const char *file, int line, int column);
const char *jbc_fcmp(const char *left, const char *right, const char *file, int line, int column);
const char *jbc_sadd(const char *left, const char *right, const char *precision,
                     const char *file, int line, int column);
const char *jbc_ssub(const char *left, const char *right, const char *precision,
                     const char *file, int line, int column);
const char *jbc_scmp(const char *left, const char *right, const char *file, int line, int column);
const char *jbc_bitset(const char *bit, const char *file, int line, int column);
const char *jbc_bitreset(const char *bit, const char *file, int line, int column);
const char *jbc_bitchange(const char *bit, const char *file, int line, int column);
const char *jbc_bitcheck(const char *bit, const char *file, int line, int column);
const char *jbc_bitload(const char *source);
const char *jbc_iscntrl(const char *text);
const char *jbc_isgraph(const char *text);
const char *jbc_isprint(const char *text);
const char *jbc_ispunct(const char *text);
const char *jbc_isxdigit(const char *text);
const char *jbc_ands(const char *left, const char *right);
const char *jbc_ors(const char *left, const char *right);
const char *jbc_mods(const char *left, const char *right, const char *file, int line, int column);
const char *jbc_ifs(const char *condition, const char *when_true, const char *when_false);
const char *jbc_seqs(const char *source);
const char *jbc_chars(const char *source, const char *file, int line, int column);
const char *jbc_strs(const char *source, const char *count, const char *file, int line, int column);
const char *jbc_soundex(const char *text);
const char *jbc_regexp(const char *text, const char *expression);
const char *jbc_changetimestamp(const char *stamp, const char *changes,
                                const char *file, int line, int column);
const char *jbc_delenv(const char *name);
const char *jbc_dir(const char *path);
const char *jbc_getusername(const char *uid);
const char *jbc_getusergroup(const char *uid);
const char *jbc_cache_put(const char *name, const char *key, const char *value);
const char *jbc_cache_get(const char *name, const char *key);
const char *jbc_cache_exists(const char *name, const char *key);
const char *jbc_cache_delete(const char *name, const char *key);
const char *jbc_cache_clear(const char *name);
const char *jbc_cache_clear_all(void);
const char *jbc_cache_clear_stats(const char *name);
const char *jbc_cache_key_list(const char *name, const char *delimiter);
const char *jbc_cache_bucket_list(const char *delimiter);
const char *jbc_cache_stats(const char *name, const char *counter);
const char *jbc_cache_get_option(const char *name, const char *option);
const char *jbc_cache_set_option(const char *name, const char *option, const char *value);

#endif
