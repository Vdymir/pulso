import type { ReactNode, ReactElement } from "react";
import type { PulsoClient, PulsoOptions } from "@vdymirlabs/pulso";
type Auto = boolean | Partial<Record<"network" | "opens" | "install" | "device" | "startup" | "screens", boolean>>;
export function createExpoPulso(options: PulsoOptions & { autoTrack?: Auto }): PulsoClient;
export function PulsoProvider(
  props: ({ client: PulsoClient } | { apiKey: string; endpoint: string; options?: PulsoOptions }) & {
    autoTrack?: Auto;
    children?: ReactNode;
  },
): ReactElement | null;
