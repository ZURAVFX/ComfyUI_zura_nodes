import assert from "node:assert/strict";
import {UpscaleWorkspace} from "../web/studio_upscale.js";
import {H3_IC_REFINE, DEFAULT_UPSCALE_MODEL, upscaleAvailability} from "../web/studio_upscale_recipes.js";

for (const model of [H3_IC_REFINE, DEFAULT_UPSCALE_MODEL]) {
  const option = {};
  const state = {
    model, fetch: async () => ({}), $: () => ({querySelector: () => option}),
    busy: () => false, save() { throw Error("Read-only setup must not persist a preset"); },
    updateAvailability() { this.availability = upscaleAvailability(this.modelInfo, this.model); },
    render() {}, message(text) { assert.fail(text); }
  };
  await UpscaleWorkspace.prototype.readModelSetup.call(state);
  assert.equal(state.model, model);
  assert.equal(option.hidden, model !== H3_IC_REFINE);
  assert.equal(state.availability.ready, false);
}
