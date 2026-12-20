#include <dlfcn.h>
#include <execinfo.h>
#include <stdio.h>

__attribute__((noinline)) static void capture(void) {
  void *frames[8];
  int count = backtrace(frames, 8);
  for (int i = 0; i < count; i++) {
    Dl_info info;
    if (dladdr(frames[i], &info) && info.dli_fbase)
      printf("%s 0x%lx\n", info.dli_fname, (unsigned long)((char *)frames[i] - (char *)info.dli_fbase));
  }
}

__attribute__((noinline)) int total(int items) {
  capture();
  return items * 3;
}

__attribute__((noinline)) void pay(int items) {
  if (total(items) == 0) printf("empty\n");
}

int main(int argc, char **argv) {
  pay(argc - 1);
  return 0;
}
