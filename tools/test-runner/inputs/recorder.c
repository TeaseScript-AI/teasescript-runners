// Names what a Node process takes from the file system: preloaded (`LD_PRELOAD`) by `record.mjs`, which reads the log.
// Each process appends to `$INPUTS_TO/<id>.<pid>` a line per call: a letter, the call's error number (0: it worked), a
// space and the absolute path, where it can be told the one the kernel opened.
//   `r` read, `l` listed, `s` looked at (stat, access, a link's text, a folder gone into), `w` made, changed or removed,
//   `t` a link made, its text, a tab and its path; `S` a program that began, its file, a tab and the first test file its
//   command line names, `P` a child's pid,
//   `n` another machine asked for something, `?` what nobody can tell from here.
// Only Node is covered: `record.test.mjs` holds each function it takes from libc against this file, and `record.mjs`
// refuses a record to a test file that starts any other program, which begins here all the same.
// `$INPUTS_ID` is `new` for a test file's process, whose own pid then names it; its children keep that id, in whatever
// environment a test starts them. No process sees the three variables: they are taken out of its environment.
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <dirent.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <netdb.h>
#include <spawn.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/inotify.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <sys/vfs.h>
#include <unistd.h>

#define LONGEST 4200
static char folder[LONGEST], id[32], preload[LONGEST];

// (this file's own system calls, past its `syscall` below)
static long (*raw)(long, ...);
static void find_raw(void) {
  if (!raw) raw = (long (*)(long, ...))dlsym(RTLD_NEXT, "syscall");
}

static void line(char kind, int error, const char *text) {
  if (!folder[0]) return;
  int kept = errno;
  char name[LONGEST + 64], all[2 * LONGEST + 32];
  snprintf(name, sizeof name, "%s/%s.%d", folder, id, (int)getpid());
  int size = snprintf(all, sizeof all, "%c%d %s", kind, error, text);
  if (size >= (int)sizeof all - 1 || memchr(all, '\n', size))
    size = snprintf(all, sizeof all, "?0 a path too long or of two lines");
  all[size++] = '\n';
  int fd = raw(SYS_openat, AT_FDCWD, name, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0600);
  // (a line that cannot be kept: without its log the process never began, and its test file gets no record)
  if (fd < 0 || raw(SYS_write, fd, all, (size_t)size) != size) {
    raw(SYS_unlinkat, AT_FDCWD, name, 0);
    folder[0] = 0;
  }
  if (fd >= 0) raw(SYS_close, fd);
  errno = kept;
}

// The path an open file or folder stands at; empty where that cannot be told
static void path_of(int fd, char *into, size_t size) {
  char link[64];
  snprintf(link, sizeof link, "/proc/self/fd/%d", fd);
  long n = raw(SYS_readlinkat, AT_FDCWD, link, into, size - 1);
  into[n > 0 && into[0] == '/' ? n : 0] = 0;
}

static void whole(int at, const char *path, char *into, size_t size) {
  char from[LONGEST] = "";
  into[0] = 0;
  if (path[0] == '/') {
    snprintf(into, size, "%s", path);
    return;
  }
  if (at != AT_FDCWD) path_of(at, from, sizeof from);
  else if (raw(SYS_getcwd, from, sizeof from) < 0 || from[0] != '/') from[0] = 0;
  if (from[0]) snprintf(into, size, "%s/%s", from, path);
}

static void say(char kind, int failed, int at, const char *path) {
  int kept = errno;
  if (!folder[0] || !path) return;
  char text[2 * LONGEST];
  whole(at, path, text, sizeof text);
  if (text[0]) line(kind, failed ? kept : 0, text);
  else line('?', 0, "a path from a folder that cannot be told");
  errno = kept;
}

// (what was opened, by the kernel's word, through links and `..`; and before it the path asked for, where that is another,
// as a link on its way may lead elsewhere the next time)
static void say_open(char kind, int fd, int at, const char *path) {
  int kept = errno;
  char text[LONGEST] = "";
  if (!folder[0]) return;
  if (fd < 0) {
    say(kind, 1, at, path);
    return;
  }
  path_of(fd, text, sizeof text);
  if (text[0] && path && kind != 'w') {
    char asked[2 * LONGEST];
    whole(at, path, asked, sizeof asked);
    if (strcmp(asked, text)) say(kind, 0, at, path);
  }
  if (text[0]) line(kind, 0, text);
  else if (!path || (strncmp(path, "/dev/", 5) && strncmp(path, "/proc/", 6)))
    line('?', 0, "an open file without a path");
  errno = kept;
}

// The first word of this process's command line that names a test file, empty where none does. (Read to its end: Node's
// runner puts all its options before the file, and `pnpm run` gives it one of 5,000 characters.)
static void test_named(char *into, size_t size) {
  static const char ends[] = ".test.js";
  const size_t end = sizeof ends - 1;
  char part[4096];
  size_t at = 0;
  long n;
  int fd = raw(SYS_openat, AT_FDCWD, "/proc/self/cmdline", O_RDONLY | O_CLOEXEC);
  while (fd >= 0 && (n = raw(SYS_read, fd, part, sizeof part)) > 0)
    for (long i = 0; i < n; i++) {
      if (part[i]) {
        if (at < size) into[at] = part[i];
        at++;
        continue;
      }
      if (at >= end && at < size && !memcmp(into + at - end, ends, end)) {
        into[at] = 0;
        raw(SYS_close, fd);
        return;
      }
      at = 0;
    }
  if (fd >= 0) raw(SYS_close, fd);
  into[0] = 0;
}

__attribute__((constructor)) static void begin(void) {
  const char *to = getenv("INPUTS_TO"), *mine = getenv("INPUTS_ID"), *file = getenv("LD_PRELOAD");
  find_raw();
  if (!to || !mine || !file || strlen(to) >= sizeof folder || strlen(file) >= sizeof preload) return;
  strcpy(preload, file);
  if (!strcmp(mine, "new")) snprintf(id, sizeof id, "%d", (int)getpid());
  else snprintf(id, sizeof id, "%s", mine);
  strcpy(folder, to);
  unsetenv("LD_PRELOAD");
  unsetenv("INPUTS_TO");
  unsetenv("INPUTS_ID");
  char program[LONGEST], test[LONGEST], text[2 * LONGEST + 2];
  long n = raw(SYS_readlinkat, AT_FDCWD, "/proc/self/exe", program, sizeof program - 1);
  program[n > 0 ? n : 0] = 0;
  test_named(test, sizeof test);
  snprintf(text, sizeof text, "%s\t%s", program, test);
  line('S', 0, text);
}

#define REAL(name) \
  static __typeof__(name) *real; \
  find_raw(); \
  if (!real) real = (__typeof__(name) *)dlsym(RTLD_NEXT, #name)

// Opens

static char kind_of(int flags) { return (flags & O_ACCMODE) == O_RDONLY && !(flags & O_CREAT) ? 'r' : 'w'; }
#define MODE \
  mode_t mode = 0; \
  if (flags & (O_CREAT | __O_TMPFILE)) { \
    va_list rest; \
    va_start(rest, flags); \
    mode = va_arg(rest, mode_t); \
    va_end(rest); \
  }
#define OPEN(name) \
  int name(const char *path, int flags, ...) { \
    REAL(name); \
    MODE \
    int got = real(path, flags, mode); \
    say_open(kind_of(flags), got, AT_FDCWD, path); \
    return got; \
  }
#define OPENAT(name) \
  int name(int at, const char *path, int flags, ...) { \
    REAL(name); \
    MODE \
    int got = real(at, path, flags, mode); \
    say_open(kind_of(flags), got, at, path); \
    return got; \
  }
OPEN(open)
OPEN(open64)
OPENAT(openat)
OPENAT(openat64)
// (what a library built with _FORTIFY_SOURCE calls for the same, as the C++ library of GitHub's machines is; `_chk` below)
#define OPEN_2(name) \
  int name(const char *path, int flags) { \
    REAL(name); \
    int got = real(path, flags); \
    say_open(kind_of(flags), got, AT_FDCWD, path); \
    return got; \
  }
#define OPENAT_2(name) \
  int name(int at, const char *path, int flags) { \
    REAL(name); \
    int got = real(at, path, flags); \
    say_open(kind_of(flags), got, at, path); \
    return got; \
  }
OPEN_2(__open_2)
OPEN_2(__open64_2)
OPENAT_2(__openat_2)
OPENAT_2(__openat64_2)
static char kind_of_mode(const char *how) { return how[0] == 'r' && !strchr(how, '+') ? 'r' : 'w'; }
#define FOPEN(name) \
  FILE *name(const char *restrict path, const char *restrict how) { \
    REAL(name); \
    FILE *got = real(path, how); \
    say_open(kind_of_mode(how), got ? fileno(got) : -1, AT_FDCWD, path); \
    return got; \
  }
FOPEN(fopen)
FOPEN(fopen64)
FILE *freopen(const char *restrict path, const char *restrict how, FILE *restrict file) {
  REAL(freopen);
  FILE *got = real(path, how, file);
  if (path) say_open(kind_of_mode(how), got ? fileno(got) : -1, AT_FDCWD, path);
  return got;
}
DIR *opendir(const char *path) {
  REAL(opendir);
  DIR *got = real(path);
  say_open('l', got ? dirfd(got) : -1, AT_FDCWD, path);
  return got;
}
DIR *fdopendir(int fd) {
  REAL(fdopendir);
  say_open('l', fd, AT_FDCWD, NULL);
  return real(fd);
}
int scandir64(const char *restrict path, struct dirent64 ***restrict list, int (*keep)(const struct dirent64 *),
              int (*order)(const struct dirent64 **, const struct dirent64 **)) {
  REAL(scandir64);
  int got = real(path, list, keep, order);
  say('l', got < 0, AT_FDCWD, path);
  return got;
}

// Looks

#define LOOK(type, name, given, passed, at, path) \
  type name given { \
    REAL(name); \
    type got = real passed; \
    if ((path)[0]) say('s', got < 0, at, path); /* (else an open file's own, by AT_EMPTY_PATH) */ \
    return got; \
  }
LOOK(int, stat, (const char *restrict p, struct stat *restrict b), (p, b), AT_FDCWD, p)
LOOK(int, stat64, (const char *restrict p, struct stat64 *restrict b), (p, b), AT_FDCWD, p)
LOOK(int, lstat, (const char *restrict p, struct stat *restrict b), (p, b), AT_FDCWD, p)
LOOK(int, lstat64, (const char *restrict p, struct stat64 *restrict b), (p, b), AT_FDCWD, p)
LOOK(int, fstatat, (int at, const char *restrict p, struct stat *restrict b, int f), (at, p, b, f), at, p)
LOOK(int, fstatat64, (int at, const char *restrict p, struct stat64 *restrict b, int f), (at, p, b, f), at, p)
LOOK(int, statx, (int at, const char *restrict p, int f, unsigned m, struct statx *restrict b), (at, p, f, m, b), at, p)
// (what a program built on an older glibc, as Node's own builds are, calls for the same)
LOOK(int, __xstat, (int v, const char *p, struct stat *b), (v, p, b), AT_FDCWD, p)
LOOK(int, __xstat64, (int v, const char *p, struct stat64 *b), (v, p, b), AT_FDCWD, p)
LOOK(int, __lxstat, (int v, const char *p, struct stat *b), (v, p, b), AT_FDCWD, p)
LOOK(int, __lxstat64, (int v, const char *p, struct stat64 *b), (v, p, b), AT_FDCWD, p)
LOOK(int, __fxstatat, (int v, int at, const char *p, struct stat *b, int f), (v, at, p, b, f), at, p)
LOOK(int, __fxstatat64, (int v, int at, const char *p, struct stat64 *b, int f), (v, at, p, b, f), at, p)
LOOK(int, access, (const char *p, int m), (p, m), AT_FDCWD, p)
LOOK(int, faccessat, (int at, const char *p, int m, int f), (at, p, m, f), at, p)
LOOK(ssize_t, readlink, (const char *restrict p, char *restrict b, size_t n), (p, b, n), AT_FDCWD, p)
LOOK(ssize_t, readlinkat, (int at, const char *restrict p, char *restrict b, size_t n), (at, p, b, n), at, p)
LOOK(ssize_t, __readlink_chk, (const char *restrict p, char *restrict b, size_t n, size_t all), (p, b, n, all), AT_FDCWD, p)
LOOK(ssize_t, __readlinkat_chk, (int at, const char *restrict p, char *restrict b, size_t n, size_t all), (at, p, b, n, all), at, p)
LOOK(int, statfs, (const char *p, struct statfs *b), (p, b), AT_FDCWD, p)
LOOK(int, statfs64, (const char *p, struct statfs64 *b), (p, b), AT_FDCWD, p)
LOOK(int, statvfs, (const char *restrict p, struct statvfs *restrict b), (p, b), AT_FDCWD, p)
LOOK(long, pathconf, (const char *p, int n), (p, n), AT_FDCWD, p)
LOOK(int, inotify_add_watch, (int fd, const char *p, uint32_t m), (fd, p, m), AT_FDCWD, p)
// (libc looks at each folder on the way by itself: one that becomes a link gives another answer)
static void say_way(const char *path) {
  int kept = errno;
  char text[2 * LONGEST];
  if (!folder[0]) return;
  whole(AT_FDCWD, path, text, sizeof text);
  for (char *end = text[0] ? text + 1 : text; *end; end++)
    if (*end == '/') {
      *end = 0;
      line('s', 0, text);
      *end = '/';
    }
  errno = kept;
}
char *realpath(const char *restrict path, char *restrict into) {
  REAL(realpath);
  char *got = real(path, into);
  say('s', !got, AT_FDCWD, path);
  if (got) say_way(path);
  return got;
}
char *__realpath_chk(const char *restrict path, char *restrict into, size_t all) {
  REAL(__realpath_chk);
  char *got = real(path, into, all);
  say('s', !got, AT_FDCWD, path);
  if (got) say_way(path);
  return got;
}
int chdir(const char *path) {
  REAL(chdir);
  char text[2 * LONGEST];
  whole(AT_FDCWD, path, text, sizeof text); // (named from the folder it leaves)
  int got = real(path);
  say('s', got < 0, AT_FDCWD, text[0] ? text : path);
  return got;
}

// Changes

#define CHANGE(name, given, passed, at, path) \
  int name given { \
    REAL(name); \
    int got = real passed; \
    say('w', got < 0, at, path); \
    return got; \
  }
CHANGE(unlink, (const char *p), (p), AT_FDCWD, p)
CHANGE(unlinkat, (int at, const char *p, int f), (at, p, f), at, p)
CHANGE(rmdir, (const char *p), (p), AT_FDCWD, p)
CHANGE(mkdir, (const char *p, mode_t m), (p, m), AT_FDCWD, p)
CHANGE(mkdirat, (int at, const char *p, mode_t m), (at, p, m), at, p)
CHANGE(chmod, (const char *p, mode_t m), (p, m), AT_FDCWD, p)
CHANGE(truncate, (const char *p, off_t n), (p, n), AT_FDCWD, p)
CHANGE(utimes, (const char *p, const struct timeval t[2]), (p, t), AT_FDCWD, p)
CHANGE(mkfifo, (const char *p, mode_t m), (p, m), AT_FDCWD, p)
CHANGE(fchmodat, (int at, const char *p, mode_t m, int f), (at, p, m, f), at, p)
CHANGE(chown, (const char *p, uid_t u, gid_t g), (p, u, g), AT_FDCWD, p)
CHANGE(lchown, (const char *p, uid_t u, gid_t g), (p, u, g), AT_FDCWD, p)
int utimensat(int at, const char *path, const struct timespec times[2], int flags) {
  REAL(utimensat);
  int got = real(at, path, times, flags);
  if (path) say('w', got < 0, at, path);
  return got;
}
static void say_link(int failed, const char *to, int at, const char *path) {
  int kept = errno;
  if (!folder[0]) return;
  char text[2 * LONGEST], both[3 * LONGEST];
  whole(at, path, text, sizeof text);
  snprintf(both, sizeof both, "%s\t%s", to, text);
  line(text[0] ? 't' : '?', failed ? kept : 0, both);
  errno = kept;
}
int symlink(const char *to, const char *path) {
  REAL(symlink);
  int got = real(to, path);
  say_link(got < 0, to, AT_FDCWD, path);
  return got;
}
int symlinkat(const char *to, int at, const char *path) {
  REAL(symlinkat);
  int got = real(to, at, path);
  say_link(got < 0, to, at, path);
  return got;
}
#define TWO(name, given, passed, first, a, from, b, to) \
  int name given { \
    REAL(name); \
    int got = real passed; \
    say(first, got < 0, a, from); \
    say('w', got < 0, b, to); \
    return got; \
  }
TWO(rename, (const char *from, const char *to), (from, to), 'w', AT_FDCWD, from, AT_FDCWD, to)
TWO(renameat, (int a, const char *from, int b, const char *to), (a, from, b, to), 'w', a, from, b, to)
TWO(linkat, (int a, const char *from, int b, const char *to, int f), (a, from, b, to, f), 'r', a, from, b, to)
TWO(link, (const char *from, const char *to), (from, to), 'r', AT_FDCWD, from, AT_FDCWD, to)
// (the name is chosen in the call: said after it)
CHANGE(mkstemp, (char *p), (p), AT_FDCWD, p)
CHANGE(mkstemp64, (char *p), (p), AT_FDCWD, p)
CHANGE(mkostemp64, (char *p, int f), (p, f), AT_FDCWD, p)
char *mkdtemp(char *path) {
  REAL(mkdtemp);
  char *got = real(path);
  say('w', !got, AT_FDCWD, path);
  return got;
}

// Programs: each begins with this file loaded and the id it belongs to, whatever environment it was given

extern char **environ;
static int ours(const char *entry) {
  return !strncmp(entry, "LD_PRELOAD=", 11) || !strncmp(entry, "INPUTS_TO=", 10) || !strncmp(entry, "INPUTS_ID=", 10);
}
static int run(const char *path, char *const args[], char *const given[], int search) {
  static int (*plain)(const char *, char *const[], char *const[]), (*found)(const char *, char *const[], char *const[]);
  find_raw();
  if (!plain) plain = (int (*)(const char *, char *const[], char *const[]))dlsym(RTLD_NEXT, "execve");
  if (!found) found = (int (*)(const char *, char *const[], char *const[]))dlsym(RTLD_NEXT, "execvpe");
  int count = 0, kept = 0;
  while (given && given[count]) count++;
  char *all[count + 4], loads[LONGEST + 12], to[LONGEST + 11], who[48], number[32];
  for (int i = 0; i < count; i++)
    if (!folder[0] || !ours(given[i])) all[kept++] = given[i];
  if (folder[0]) {
    snprintf(loads, sizeof loads, "LD_PRELOAD=%s", preload);
    snprintf(to, sizeof to, "INPUTS_TO=%s", folder);
    snprintf(who, sizeof who, "INPUTS_ID=%s", id);
    all[kept++] = loads;
    all[kept++] = to;
    all[kept++] = who;
  }
  all[kept] = NULL;
  snprintf(number, sizeof number, "%d", (int)getpid());
  line('P', 0, number);
  int got = (search ? found : plain)(path, args, all);
  line('?', 0, "a program that did not begin");
  return got;
}
int execve(const char *path, char *const args[], char *const given[]) { return run(path, args, given, 0); }
int execv(const char *path, char *const args[]) { return run(path, args, environ, 0); }
int execvp(const char *path, char *const args[]) { return run(path, args, environ, 1); }
int execvpe(const char *path, char *const args[], char *const given[]) { return run(path, args, given, 1); }
#define SPAWN(name) \
  int name(pid_t *restrict pid, const char *restrict path, const posix_spawn_file_actions_t *restrict actions, \
           const posix_spawnattr_t *restrict how, char *const args[restrict], char *const given[restrict]) { \
    REAL(name); \
    line('?', 0, "a program begun by " #name); \
    return real(pid, path, actions, how, args, given); \
  }
SPAWN(posix_spawn)
SPAWN(posix_spawnp)
int system(const char *command) {
  REAL(system);
  line('?', 0, "a program begun by system");
  return real(command);
}
FILE *popen(const char *command, const char *how) {
  REAL(popen);
  line('?', 0, "a program begun by popen");
  return real(command, how);
}

// Other machines

static void asks(const struct sockaddr *to) {
  char host[INET6_ADDRSTRLEN] = "";
  if (to && to->sa_family == AF_INET) {
    const struct sockaddr_in *v4 = (const struct sockaddr_in *)to;
    if ((ntohl(v4->sin_addr.s_addr) >> 24) != 127) inet_ntop(AF_INET, &v4->sin_addr, host, sizeof host);
  } else if (to && to->sa_family == AF_INET6) {
    const struct sockaddr_in6 *v6 = (const struct sockaddr_in6 *)to;
    if (!IN6_IS_ADDR_LOOPBACK(&v6->sin6_addr)) inet_ntop(AF_INET6, &v6->sin6_addr, host, sizeof host);
  }
  if (host[0]) line('n', 0, host);
}
int connect(int fd, const struct sockaddr *to, socklen_t size) {
  REAL(connect);
  asks(to);
  return real(fd, to, size);
}
ssize_t sendmsg(int fd, const struct msghdr *message, int flags) {
  REAL(sendmsg);
  asks(message->msg_name);
  return real(fd, message, flags);
}
int sendmmsg(int fd, struct mmsghdr *messages, unsigned count, int flags) {
  REAL(sendmmsg);
  for (unsigned i = 0; i < count; i++) asks(messages[i].msg_hdr.msg_name);
  return real(fd, messages, count, flags);
}
ssize_t sendto(int fd, const void *data, size_t size, int flags, const struct sockaddr *to, socklen_t length) {
  REAL(sendto);
  asks(to);
  return real(fd, data, size, flags, to, length);
}
struct hostent *gethostbyname(const char *host) {
  REAL(gethostbyname);
  line('n', 0, host);
  return real(host);
}
int getaddrinfo(const char *restrict host, const char *restrict service, const struct addrinfo *restrict hints,
                struct addrinfo **restrict got) {
  REAL(getaddrinfo);
  struct in6_addr number;
  if (host && strcmp(host, "localhost") && inet_pton(AF_INET, host, &number) != 1 && inet_pton(AF_INET6, host, &number) != 1)
    line('n', 0, host);
  return real(host, service, hints, got);
}

// Ways that nobody can tell the inputs of

int chroot(const char *path) {
  REAL(chroot);
  line('?', 0, "another root folder");
  return real(path);
}
int shmget(key_t key, size_t size, int flags) {
  REAL(shmget);
  line('?', 0, "memory shared by a key");
  return real(key, size, flags);
}
FILE *setmntent(const char *path, const char *how) {
  REAL(setmntent);
  line('?', 0, "a table of mounts");
  return real(path, how);
}

// Calls by their number: those named here take in nothing by a path; any other is one nobody can tell

long syscall(long number, ...) {
  va_list rest;
  va_start(rest, number);
  long a[6];
  for (int i = 0; i < 6; i++) a[i] = va_arg(rest, long);
  va_end(rest);
  find_raw();
  long got = raw(number, a[0], a[1], a[2], a[3], a[4], a[5]);
  if (!folder[0]) return got;
  switch (number) {
    case SYS_statx:
      if (a[1] && ((const char *)a[1])[0]) say('s', got < 0, (int)a[0], (const char *)a[1]);
      break;
    case SYS_open:
      say_open(kind_of((int)a[1]), (int)got, AT_FDCWD, (const char *)a[0]);
      break;
    case SYS_openat:
      say_open(kind_of((int)a[2]), (int)got, (int)a[0], (const char *)a[1]);
      break;
    case SYS_futex:
    case SYS_mmap:
    case SYS_munmap:
    case SYS_mremap:
    case SYS_gettid:
    case SYS_getrandom:
    case SYS_close:
    case SYS_close_range:
    case SYS_copy_file_range:
    case SYS_preadv:
    case SYS_preadv2:
    case SYS_pwritev:
    case SYS_pwritev2:
    case SYS_epoll_pwait:
    case SYS_membarrier:
    case SYS_mbind:
    case SYS_set_mempolicy:
    case SYS_sched_setaffinity:
    case SYS_sched_getaffinity:
    case SYS_ioprio_set:
    case SYS_capget:
    case SYS_pkey_alloc:
    case SYS_pkey_mprotect:
    case SYS_pkey_free:
    case SYS_rseq:
    case SYS_io_uring_enter:
      break;
    case SYS_io_uring_setup: // (libuv opens files by a ring only with a kernel thread of its own, IORING_SETUP_SQPOLL)
      if (a[1] && ((const unsigned *)a[1])[2] & 2) line('?', 0, "a ring for file calls");
      break;
    default: {
      char text[48];
      snprintf(text, sizeof text, "system call %ld", number);
      line('?', 0, text);
    }
  }
  return got;
}
