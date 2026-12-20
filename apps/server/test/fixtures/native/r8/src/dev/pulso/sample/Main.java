package dev.pulso.sample;

public class Main {
  public static void main(String[] args) {
    try {
      new Checkout().pay(args.length);
    } catch (IllegalStateException e) {
      e.printStackTrace();
    }
  }
}
