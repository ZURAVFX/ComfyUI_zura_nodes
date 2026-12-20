import assert from 'node:assert/strict';
import {CreativeWorkspace} from '../web/studio_create.js';
import {ImageEditArea} from '../web/studio_image_area.js';
import {StudioImageLayers} from '../web/studio_image_layers.js';

const ref = filename => ({filename, file:filename, type:'input', width:512, height:320});
const source = ref('plate.png'), guide = ref('guide.png');
const result = (id, original, name) => ({
  file:{filename:'preview.png', type:'output'},
  image_layers:{id, schemaVersion:1, source:original, conditioningInput:ref(name),
    width:512, height:320, layers:[]}
});
const owner = {
  mode:'image', imageOperation:'edit', references:[source, guide],
  items:[result('a', source, 'first.png'), result('a', source, 'second.png'),
    result('b', ref('other.png'), 'other-composite.png')],
  save(){ this.savedArea = this.imageArea.config(); }, renderGallery(){}, render(){}
};
owner.imageLayers = Object.assign(Object.create(StudioImageLayers.prototype), {owner});
owner.imageArea = Object.assign(Object.create(ImageEditArea.prototype), {
  owner, state:{enabled:true, source_key:source.file, mask:ref('mask.png'), guide:ref('sketch.png')},
  disposeViewer(){}, host:{}, refreshTools(){}, revision:0
});
const activate = index => CreativeWorkspace.prototype.activateImageResult.call(owner, index);
activate(0);
assert.equal(owner.savedArea.mask.file, 'mask.png');
activate(1);
assert.equal(owner.savedArea.source_key, 'second.png');
assert.equal(owner.savedArea.mask.file, 'mask.png');

// Recomposition replaces the current history entry in place.
Object.assign(owner.imageLayers, {
  epoch:0, renderer:{}, sync(){},
  async request(){ return {preview:ref('adjusted-preview.png'), conditioningInput:ref('adjusted.png')}; }
});
owner.message = () => {};
await owner.imageLayers.commit([]);
assert.equal(owner.savedArea.source_key, 'adjusted.png');
assert.equal(owner.savedArea.mask.file, 'mask.png');
activate(2);
assert.equal(owner.savedArea, null, 'History must not save another plate’s selection or sketch on a same-size image');
assert.equal(owner.imageArea.state.mask, null);
assert.equal(owner.imageArea.state.guide, null);
assert.equal(owner.imageLayers.current(), owner.items[2]);

owner.editMainMissing = true;
owner.references = [guide];
activate(0);
assert.equal(owner.editMainMissing, false);
assert.deepEqual(owner.references.map(r => r.file), ['first.png', 'guide.png']);
assert.equal(owner.imageArea.source().file, 'first.png');
