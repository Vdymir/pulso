// Loads the same report for every app, a few at a time.
import { useEffect, useRef, useState } from "react";
import { api } from "../api.ts";

const AT_ONCE = 4;

interface Task {
  key: string;
  path: string;
  body?: unknown;
}

/**
 * Answers to many requests nobody has to wait for, by key, at most four at a time so that a long list of apps does not
 * flood the server. Null means that it failed. Like `useExtra`, it never shows an error.
 */
export const useEach = (tasks: Task[]) => {
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const latest = useRef({ tasks, answers });
  latest.current = { tasks, answers };
  const signature = tasks.map((t) => t.key).join("\n");
  useEffect(() => {
    let live = true;
    const queue = latest.current.tasks.filter((t) => !(t.key in latest.current.answers));
    const work = async () => {
      for (let task = queue.shift(); live && task; task = queue.shift()) {
        const { key, path, body } = task;
        const answer = await api<unknown>(path, body === undefined ? {} : { method: "POST", body }).catch(() => null);
        if (live) setAnswers((all) => ({ ...all, [key]: answer }));
      }
    };
    for (let i = 0; i < AT_ONCE; i++) void work();
    return () => {
      live = false;
    };
  }, [signature]);
  return answers;
};
