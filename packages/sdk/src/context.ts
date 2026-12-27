"use client";
import { createContext } from "react";
import type { AnyPulsoClient } from "./types.js";

/** The client of the tree. Shared by the hooks and the error boundary, which can be used without them. */
export const PulsoContext = createContext<AnyPulsoClient | null>(null);
