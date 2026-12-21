// Loads the test fixture library and calls its hidden checkout() at its offset, so the crash happens in
// libcheckout.so with its real build ID.
#include <dlfcn.h>
#include <link.h>
#include <stdint.h>
#include <string.h>
static uintptr_t base;
static int find(struct dl_phdr_info *info, size_t size, void *data) {
  if (info->dlpi_name && strstr(info->dlpi_name, "libcheckout.so")) { base = info->dlpi_addr; return 1; }
  return 0;
}
int main(void) {
  if (!dlopen("/data/local/tmp/libcheckout.so", RTLD_NOW)) return 2;
  dl_iterate_phdr(find, 0);
  if (!base) return 3;
  int (*checkout)(int) = (int (*)(int))(base + 0x63c);
  return checkout(1);
}
