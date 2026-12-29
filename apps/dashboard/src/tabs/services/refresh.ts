import { useEffect } from "react";

/** Often enough to see a new result soon after it arrives. */
const REFRESH_MS = 30_000;

/** Asks again from time to time, but not from a tab that nobody sees. */
export const useRefresh = (reload: () => void) =>
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) reload();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [reload]);
