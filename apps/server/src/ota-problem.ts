import { Data } from "effect";

/** Why a request about OTA updates cannot be done, as the API answers it. */
export class OtaProblem extends Data.TaggedError("OtaProblem")<{
  readonly status: 400 | 404 | 409;
  readonly error: string;
  readonly missing?: string[];
}> {}
