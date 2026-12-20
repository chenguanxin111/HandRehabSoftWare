import { useCallback, useEffect, useRef, useState } from "react";
import { careRequest } from "../../adapters/backendClient";
import { captureLogin, loadAuthSession } from "../../storage/authStore";

interface Policy {
  epoch: string | null;
  version: number;
  group?: string;
  prompt?: string;
}
type Source = "vision_front" | "vision_rear";

export function useTeachingStudy(
  android: boolean,
  facing: "front" | "rear",
  intro: boolean,
  task: string,
) {
  const [policy, set] = useState<Policy>();
  const trial = useRef<{
    hit: boolean;
    finish: (outcome: string) => void;
  } | null>(null);
  const source: Source = facing === "front" ? "vision_front" : "vision_rear";
  useEffect(() => {
    if (!android || !intro || loadAuthSession()?.loginMode !== "cloud") return;
    let live = true;
    set(undefined);
    void careRequest<Policy>("cohort/consent")
      .then((p) => {
        if (live) set(p);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [android, intro]);
  const end = useCallback((complete = false) => {
    const t = trial.current;
    if (!t) return;
    trial.current = null;
    t.finish(
      complete
        ? t.hit
          ? "complete_hit"
          : "complete_miss"
        : t.hit
          ? "exit_after_hit"
          : "exit_before_hit",
    );
  }, []);
  useEffect(() => () => end(), [end]);
  const prompt =
    policy?.group === task + "/" + source + "/android/palm-v1/fixed-v1"
      ? policy.prompt
      : undefined;
  const begin = () => {
    if (!policy?.epoch || !android || !crypto.randomUUID) return;
    const current = captureLogin();
    const event = {
      epoch: policy.epoch,
      session: crypto.randomUUID(),
      task,
      source,
      device: "android",
      algorithm: "palm-v1",
      calibration: "fixed-v1",
      strategy: prompt ? policy.version : 0,
    };
    const post = (outcome: string) =>
      current()
        ? careRequest("cohort/events", "POST", { ...event, outcome }).catch(
            () => {},
          )
        : undefined;
    const started = post("started");
    trial.current = {
      hit: false,
      finish: (outcome) => void started?.then(() => post(outcome)),
    };
  };
  const hit = useCallback(() => {
    if (trial.current) trial.current.hit = true;
  }, []);
  return { begin, hit, end, prompt };
}
