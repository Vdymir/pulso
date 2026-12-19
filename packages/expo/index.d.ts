import type {ReactNode,ReactElement} from "react";
import type {PulsoClient,PulsoOptions} from "@pulso/sdk";
type Auto = boolean | Partial<Record<"network"|"opens"|"install"|"device"|"startup"|"screens",boolean>>;
export function createExpoPulso(options:PulsoOptions & {autoTrack?:Auto}):PulsoClient;
export function PulsoProvider(props:{client:PulsoClient;autoTrack?:Auto;children?:ReactNode}):ReactElement;
