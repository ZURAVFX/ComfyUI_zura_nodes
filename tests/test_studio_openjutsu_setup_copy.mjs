import assert from "node:assert/strict";
import { openJutsuSetupGuidance as guide } from "../web/studio_openjutsu_guidance.js";
const nodes = Array.from({length:10}, (_,i) => String(i));
const files = Array.from({length:7}, () => ({ready:true}));
assert.match(guide({missing_nodes:nodes, model_files:files}), /Model files are present.*not loaded/);
assert.match(guide({missing_nodes:nodes, model_files:[{ready:false}]}), /not loaded and model files are missing/);
assert.match(guide({model_files:[{ready:false}]}), /which OpenJutsu model files are missing/);
assert.doesNotMatch(guide({missing_nodes:nodes}), /present|missing file|install/i);
assert.doesNotMatch(guide(null), /present|missing|install/i);
