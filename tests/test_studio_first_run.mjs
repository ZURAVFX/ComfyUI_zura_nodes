import assert from 'node:assert/strict';
import {memoryStorage,preferredStudioWorkspace,rememberStudioWorkspace} from '../web/studio_storage.js';

const s=memoryStorage();
assert.equal(preferredStudioWorkspace(s),'home');
assert.equal(s.length,0,'Opening a new Studio never writes preferences');
s.setItem('zura-image-workspace-v1','{broken');
s.setItem('genj-studio-project','video-draft');
assert.equal(preferredStudioWorkspace(s),'video','An unreadable image draft does not hide a legacy video project');
s.setItem('zura-image-workspace-v1',JSON.stringify({pendingSubmission:{id:'in-flight'}}));
assert.equal(preferredStudioWorkspace(s),'image');
rememberStudioWorkspace(s,'audio');
assert.equal(preferredStudioWorkspace(s),'audio');
rememberStudioWorkspace(s,'unknown-link');
assert.equal(preferredStudioWorkspace(s),'audio');
rememberStudioWorkspace(s,'home');
assert.equal(preferredStudioWorkspace(s),'home');
assert.equal(s.getItem('genj-studio-project'),'video-draft');
assert.match(s.getItem('zura-image-workspace-v1'),/in-flight/);
