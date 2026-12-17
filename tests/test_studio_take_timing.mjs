import assert from 'node:assert/strict';
import {takeTiming} from '../web/studio_take_timing.js';

const file={metadata:{kind:'video',duration:49/24,fps:24,frame_count:49}};
const shot={comfyCredits:true,frames:48,fps:24};
assert.equal(takeTiming(file,shot),'49 frames · 24 fps · 2.04 s · 48 requested');
assert.equal(takeTiming({},shot),'Requested 48 frames · 2.00 s');
assert.equal(takeTiming({metadata:{frame_count:48,fps:24}},shot),'48 frames · 24 fps · 2.00 s');
assert.equal(takeTiming({metadata:{frame_count:0,fps:0,duration:1.58}},shot),'1.58 s');
assert.equal(takeTiming({metadata:{frame_count:'<b>',duration:NaN,fps:-1}},{}),'');
assert.equal(takeTiming({metadata:{frame_count:24,fps:24000/1001}},{}),'24 frames · 23.976 fps · 1.00 s');
assert.equal(shot.frames,48);
console.log('Delivered timing preserves the request and reports provider endpoint padding.');
