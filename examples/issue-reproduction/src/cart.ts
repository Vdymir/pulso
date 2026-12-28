export interface Cart {
  items: { price: number }[];
  discount?: { percent: number };
}

/** The bug on purpose: a cart without a discount is allowed, and this forgets it. */
export const totalOf = (cart: Cart): number => {
  const sum = cart.items.reduce((total, item) => total + item.price, 0);
  return sum * (1 - cart.discount!.percent / 100);
};
