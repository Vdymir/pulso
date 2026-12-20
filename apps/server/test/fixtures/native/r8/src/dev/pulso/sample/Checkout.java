package dev.pulso.sample;

class Checkout {
  private final Cart cart = new Cart();

  void pay(int items) {
    if (cart.total(items) == 0) {
      throw new IllegalStateException("Cart is empty");
    }
    System.out.println("paid");
  }
}
