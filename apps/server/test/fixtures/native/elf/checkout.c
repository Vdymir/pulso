// A small Android library with debug info, standing in for an app's NDK library and for a Flutter
// .symbols file. Each function calls the next, so the test can resolve a chain of frames.
__attribute__((noinline)) int charge(volatile int *card) { return *card + 1; }

__attribute__((noinline)) int pay(volatile int *card) { return charge(card) * 2; }

__attribute__((noinline)) int checkout(int items) {
  volatile int *card = 0;
  return items > 0 ? pay(card) : 0;
}
