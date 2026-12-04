import { NotImplementedError } from "@linkedin-assistant/core";

import type { BrowserAdapter } from "../interfaces.js";

export class BrowserAdapterImpl implements BrowserAdapter {
  async read(_target: string): Promise<never> {
    throw new NotImplementedError("BrowserAdapter.read (phase B is disabled)");
  }

  async act(_target: string): Promise<never> {
    throw new NotImplementedError("BrowserAdapter.act (phase B is disabled)");
  }
}
