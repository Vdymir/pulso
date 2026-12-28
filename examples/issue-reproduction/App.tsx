import { useState } from "react";
import { Button, StyleSheet, Text, View } from "react-native";
import { totalOf, type Cart } from "./src/cart";

export default function App() {
  const [cart, setCart] = useState<Cart>({ items: [{ price: 40 }], discount: { percent: 10 } });
  const [paid, setPaid] = useState<number>();
  return (
    <View style={styles.container}>
      <Text>{cart.discount ? "Discount 10%" : "No discount"}</Text>
      <Button title="Remove discount" onPress={() => setCart({ items: cart.items })} />
      <Button
        title="Pay"
        onPress={() => {
          setPaid(totalOf(cart));
        }}
      />
      <Text>{paid === undefined ? "Not paid" : `Paid ${paid}`}</Text>
    </View>
  );
}

const styles = StyleSheet.create({ container: { flex: 1, alignItems: "center", justifyContent: "center", gap: 16 } });
