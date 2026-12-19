import { Button } from "react-native";
import { usePulso } from "@vdymirlabs/pulso/react";
export default function Home() {
  const client = usePulso();
  return (
    <Button
      title="Send demo event"
      onPress={() => {
        client.track("demo_tap");
        void client.flush();
      }}
    />
  );
}
