import { APPLE_FRAME } from "./native.ts";
import { sha1 } from "./util.ts";

/** Quita lo variable de un mensaje para agrupar ("user 123 not found" ≈ "user 456 not found"). */
export const normalizeMessage = (message: string): string =>
  message
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
    .replace(/\b0x[0-9a-f]+\b/gi, "<hex>")
    .replace(/\b[0-9a-f]{12,}\b/gi, "<hex>")
    .replace(/\d+(\.\d+)?/g, "<n>")
    .replace(/(["'`]).{1,80}?\1/g, "<str>")
    .slice(0, 300);

/** Apple system images. Their frames say where a crash surfaced, not which app code caused it. */
const SYSTEM_IMAGE =
  /^(lib\w|dyld$|UIKit|CoreFoundation$|Foundation$|GraphicsServices$|SwiftUI|QuartzCore$|CoreGraphics$|FrontBoardServices$|AttributeGraph$|Combine$|AppKit$|CFNetwork$|Security$|BaseBoard$|RunningBoardServices$)/;

/**
 * First Apple frame (protocol "at Image + 0xOFFSET {UUID}") from an app image, without the UUID. The offset
 * is stable within one build; frames of other builds group separately until symbolication.
 */
const appleCulprit = (lines: string[]): string | null => {
  const frames = lines.flatMap((l) => {
    const m = APPLE_FRAME.exec(l);
    return m ? [{ image: m[2]!, text: `at ${m[2]} + 0x${m[3]!.toLowerCase()}` }] : [];
  });
  return (frames.find((f) => !SYSTEM_IMAGE.test(f.image)) ?? frames[0])?.text.slice(0, 200) ?? null;
};

/**
 * Primer frame útil del stack (sin línea/columna ni hash del bundle), p. ej.
 * "at checkout (app/screens/Checkout.tsx)" o "Checkout@index.bundle".
 */
export const topFrame = (stack: string | undefined): string | null => {
  if (!stack) return null;
  const apple = appleCulprit(stack.split("\n").slice(0, 60));
  if (apple) return apple;
  for (const raw of stack.split("\n").slice(0, 30)) {
    const line = raw.trim();
    if (!/^at |@/.test(line) || /node_modules|\(native\)|<anonymous>|^at new Promise/.test(line)) continue;
    return line
      .replace(/\?[^:)\s]*/g, "")
      .replace(/:\d+(:\d+)?/g, "")
      .replace(/\.[0-9a-f]{6,}\./gi, ".")
      .replace(/https?:\/\/[^/]+/g, "")
      .slice(0, 200);
  }
  return null;
};

export const fingerprintOf = (e: {
  type: string;
  message: string;
  stack?: string | undefined;
  fingerprint?: string | undefined;
}) => {
  const culprit = topFrame(e.stack);
  if (e.fingerprint) return { fingerprint: sha1(`custom:${e.fingerprint}`), culprit };
  return { fingerprint: sha1([e.type, normalizeMessage(e.message), culprit ?? ""].join("|")), culprit };
};
