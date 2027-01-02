import { utilityProcess } from "electron";

import type { CoachDbProcess } from "./globalCoachDbClient";
import { mainEntryScript } from "./mainEntryScript";

export function spawnCoachDb(): CoachDbProcess {
  const child = utilityProcess.fork(
    mainEntryScript(import.meta.dirname, "globalCoachDbWorker.js"),
    [],
    { serviceName: "gladlog coach data" },
  );
  return {
    onMessage: (f) => void child.on("message", f),
    onExit: (f) => void child.once("exit", f),
    postMessage: (m) => child.postMessage(m),
    kill: () => void child.kill(),
  };
}
