import * as Updates from "expo-updates";
import { useState } from "react";
import { Button, Text, View } from "react-native";

export default function App() {
  const [status, setStatus] = useState("");
  // Apps also check on their own at launch. This button does it right away.
  const update = async () => {
    try {
      const { isAvailable } = await Updates.checkForUpdateAsync();
      if (!isAvailable) return setStatus("Up to date");
      await Updates.fetchUpdateAsync();
      await Updates.reloadAsync();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  };
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12 }}>
      <Text>Version 1</Text>
      <Text>{Updates.isEmbeddedLaunch ? "Bundle of the native build" : `Update ${Updates.updateId}`}</Text>
      <Button title="Check for updates" onPress={() => void update()} />
      <Text>{status}</Text>
    </View>
  );
}
