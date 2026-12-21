// Types for reserved.mjs, so TypeScript consumers (the server tests and the MCP package) import the catalog typed.
export type PropType = "string" | "number" | "boolean";
export interface ReservedEvent {
  /** Props ingest keeps, with the only type it keeps for each. */
  readonly props: Readonly<Record<string, PropType>>;
  /** What sends the event, such as "lifecycle autocapture". */
  readonly source: string;
  /** How SDKs send it, such as "trackCampaign". */
  readonly sentBy: string;
  /** Extra ingest rule, shown in warnings. */
  readonly note: string;
}
export declare const RESERVED_EVENTS: Readonly<Record<string, ReservedEvent>>;
export declare const RESERVED_VALUE_MAX: number;
export declare function isReservedEvent(name: unknown): boolean;
export declare function reservedWarnings(registry: unknown): string[];
