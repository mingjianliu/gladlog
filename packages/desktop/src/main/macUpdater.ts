import { createRequire } from "node:module";
import { join } from "node:path";

import {
  scheduleUpdateChecks,
  type UpdaterService,
  type UpdateState,
} from "./updater";

/** Sparkle owns its native progress, permission, and restart dialogs. Its
 * automatic scheduler is disabled in Info.plist; both paths below respect
 * gladlog's existing preference and check cadence. */
export function createMacUpdater(
  resources: string,
  automatic: () => boolean,
  emit: (state: UpdateState) => void,
): UpdaterService {
  const require = createRequire(import.meta.url);
  let state: UpdateState = { phase: "native" };
  async function run(background: boolean): Promise<void> {
    if (background && !automatic()) return;
    try {
      const sparkle = require(join(resources, "mac-update.node")) as {
        check(background: boolean): void;
      };
      sparkle.check(background);
      state = { phase: "native" };
    } catch (error) {
      state = {
        phase: "error",
        message: error instanceof Error ? error.message : String(error),
      };
    }
    emit(state);
  }
  const autoCheck = () => run(true);
  const dispose = scheduleUpdateChecks(autoCheck);
  return {
    getState: () => state,
    check: () => run(false),
    autoCheck,
    install: () => run(false),
    dispose,
  };
}
