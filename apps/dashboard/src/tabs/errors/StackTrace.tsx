// A stack trace that folds the frames of libraries.
import { useState } from "react";
import type { IssueDetail } from "../../api.ts";
import { useCopy } from "../../charts.tsx";
import { SymbolicationNote } from "../../DebugFiles.tsx";
import { tr } from "../../locale.ts";
import { Section } from "../../section.tsx";

const LIBRARY = [
  // JavaScript: packages, engine code and the runtime itself.
  /node_modules|\[native code\]|\(native\)|<anonymous>|\bnode:|^at new Promise\b|\/react-native\/Libraries\//,
  // Java and Kotlin.
  /^at (?:java|javax|jdk|sun|kotlin|kotlinx|android|androidx|dalvik|com\.android|com\.google\.android|okhttp3|okio|retrofit2|io\.reactivex)\./,
  // Apple images: "at UIKitCore + 0x1f {…}" as sent, "… in UIKitCore" once it is resolved.
  /(?:^at |\bin )(?:lib\w[\w.+-]*\.dylib|libswift\w*|libsystem\w*|libobjc\S*|libdispatch\S*|dyld|UIKit\w*|CoreFoundation|Foundation|GraphicsServices|SwiftUI\w*|QuartzCore|CoreGraphics|FrontBoardServices|AttributeGraph|Combine|AppKit|CFNetwork|Security|BaseBoard|RunningBoardServices)(?: \+ 0x|$)/,
  // Android system libraries, the C++ runtime and the Flutter engine.
  /\b(?:libc|libm|libdl|liblog|libart|libartbase|libbase|libutils|libbinder|libandroid|libandroid_runtime|libhwui|libgui|libEGL|libc\+\+|libc\+\+_shared|libflutter)\.so\b/,
  // Dart.
  /\(dart:|\(package:flutter\//,
];
const FRAME = /^(?:at |#\d+\s)|^[^\s@]*@\S/;

export interface StackLine {
  /** The line as sent, without its indentation. */
  text: string;
  /** The part of a frame that says what ran, when it can be told from where: "useChart" in "at useChart (app.ts:7)". */
  name?: string;
  kind: "own" | "library" | "text";
}

/** Reads a stack trace line by line. A line that is no frame, such as the message on top, is plain text. */
export const stackLines = (stack: string): StackLine[] =>
  stack
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((text) => {
      if (!FRAME.test(text)) return { text, kind: "text" };
      const [, name] = /^(?:at |#\d+\s+)(\S.*?) \(/.exec(text) ?? /^([^\s@]+)@/.exec(text) ?? [];
      return { text, name, kind: LIBRARY.some((library) => library.test(text)) ? "library" : "own" };
    });

/** Library frames in a row, which fold when there are more than this. */
const FOLD_OVER = 3;

/** Groups neighbours of the same kind, so a long run of library frames can fold into one line. */
export const stackBlocks = (lines: StackLine[]) => {
  const blocks: { fold: boolean; lines: StackLine[] }[] = [];
  const mixed = lines.some((l) => l.kind === "own");
  for (const line of lines) {
    const last = blocks.at(-1);
    if (last && (last.lines[0]?.kind === "library") === (line.kind === "library")) last.lines.push(line);
    else blocks.push({ fold: false, lines: [line] });
  }
  // Without a frame of the app there is nothing else to read, so nothing folds.
  for (const block of blocks) block.fold = mixed && block.lines[0]?.kind === "library" && block.lines.length > FOLD_OVER;
  return blocks;
};

/** Every word stays as sent, so the page can be searched and copied. Only the weight says what matters. */
const Frame = ({ line: { text, name, kind } }: { line: StackLine }) => {
  if (kind !== "own") return <div className={`frame ${kind}`}>{text}</div>;
  const at = name ? text.indexOf(name) : 0;
  const end = name ? at + name.length : text.length;
  return (
    <div className="frame own">
      {text.slice(0, at)}
      <strong>{text.slice(at, end)}</strong>
      {text.slice(end)}
    </div>
  );
};

export const StackTrace = ({ latest }: { latest: NonNullable<IssueDetail["latest"]> }) => {
  const [raw, setRaw] = useState(false);
  const [wrap, setWrap] = useState(() => window.matchMedia("(max-width: 900px)").matches);
  const { copied, copy } = useCopy();
  const { stack } = latest;
  const lines = stackLines(stack ?? "");
  const shown = raw ? (latest.rawStack ?? stack) : stack;
  const mixed = lines.some((l) => l.kind === "own") && lines.some((l) => l.kind === "library");
  return (
    <Section
      title={tr("Stack trace", "Traza")}
      note={
        !stack
          ? undefined
          : raw
            ? tr("As the device sent it", "Tal como la envió el dispositivo")
            : mixed && tr("Your code in bold, libraries dimmed", "Tu código en negrita y las bibliotecas atenuadas")
      }
      tools={
        shown && (
          <>
            <button type="button" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
              {tr("Wrap lines", "Ajustar líneas")}
            </button>
            <button type="button" aria-pressed={raw} onClick={() => setRaw(!raw)}>
              {latest.rawStack && latest.rawStack !== stack
                ? tr("Original stack trace", "Traza original")
                : tr("Raw", "Sin formato")}
            </button>
            <button type="button" onClick={() => copy(shown)}>
              {copied === shown ? tr("Copied", "Copiada") : tr("Copy", "Copiar")}
            </button>
          </>
        )
      }
    >
      {latest.symbolication && (
        <div className={`stack-status ${latest.symbolication.status === "symbolicated" ? "" : "notice"}`}>
          <SymbolicationNote value={latest.symbolication} />
        </div>
      )}
      {!shown ? (
        <p className="empty">{tr("This event has no stack trace.", "Este evento no tiene traza.")}</p>
      ) : (
        <div
          className={`frames${wrap ? " wrap" : ""}`}
          role="region"
          aria-label={tr("Stack trace", "Traza")}
          tabIndex={wrap ? undefined : 0}
        >
          {raw
            ? shown
            : stackBlocks(lines).map((block, i) =>
                block.fold ? (
                  <details key={i}>
                    <summary>
                      {tr(`${block.lines.length} library frames`, `${block.lines.length} llamadas de bibliotecas`)}
                    </summary>
                    {block.lines.map((line, at) => (
                      <Frame key={at} line={line} />
                    ))}
                  </details>
                ) : (
                  block.lines.map((line, at) => <Frame key={`${i}-${at}`} line={line} />)
                ),
              )}
        </div>
      )}
    </Section>
  );
};
