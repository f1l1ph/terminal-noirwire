"use client";

import { useEffect } from "react";
import { classifyUncaughtError, trackAppError } from "@/lib/analytics";

export function AppErrorCounter() {
  useEffect(() => {
    const onError = (event: Event) =>
      trackAppError(
        "uncaught",
        event instanceof ErrorEvent
          ? classifyUncaughtError(event.message ?? "", event.filename ?? "", window.location.origin)
          : "opaque",
      );
    const onRejection = () => trackAppError("rejection");
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);
  return null;
}
