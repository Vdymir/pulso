// Aborts with a message, as a failed assertion in native code does.
#include <android/set_abort_message.h>
#include <stdlib.h>
__attribute__((noinline)) static void validate(int total) {
  if (total < 0) {
    android_set_abort_message("checkout: negative total");
    abort();
  }
}
int main(void) { validate(-1); return 0; }
