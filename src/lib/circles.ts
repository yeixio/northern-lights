import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { useLive } from "./live";
import type { Circle } from "./types";

/** The circles this member is in, kept fresh as they change. */
export function useCircles() {
  const [circles, setCircles] = useState<Circle[]>([]);
  const reload = useCallback(() => api.get<Circle[]>("/api/circles").then(setCircles).catch(() => setCircles([])), []);
  useEffect(() => void reload(), [reload]);
  useLive("posts", () => void reload());
  return { circles, reload };
}
