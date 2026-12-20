import assert from 'node:assert/strict';
import {StemWorkspace} from '../web/studio_audio_stems.js';

// Count DOM writes, including repeated assignments of the same text.
function statusNode(){
  return {
    writes:[],
    get textContent(){return this.writes.at(-1)??'';},
    set textContent(value){this.writes.push(value);},
  };
}
const title=statusNode(),message=statusNode();
const page={querySelector(selector){
  if(selector==='[data-stem="progress-title"]')return title;
  if(selector==='[data-stem="message"]')return message;
  return {};
}};
const ui=new StemWorkspace({
  root:{ownerDocument:{createElement:()=>page},append(){}},
  storage:{getItem:()=>null},
});
ui.job={id:'fixture'};
ui.fetch=async()=>{throw Error('offline');};
await ui.poll();
await ui.poll();
assert.deepEqual(message.writes,['Connection interrupted. Checking the existing run again.']);

const row=[0,ui.job.id];
const queue={queue_pending:[row],queue_running:[]};
ui.fetch=async path=>path==='/queue'?queue:{};
await ui.poll();
await ui.poll();
assert.equal(message.textContent,'','A confirmed queue entry clears the outage warning');
queue.queue_running.push(queue.queue_pending.pop());
await ui.poll();
await ui.poll();
assert.match(page.innerHTML,/<strong data-stem="progress-title"[^>]*role="status"/);
assert.deepEqual(title.writes,['Queued','Separating audio…']);

ui.job.cancelPending=true;
ui.job.cancelRetryAvailable=true;
ui.message('Could not confirm cancellation.');
const online=ui.fetch;
ui.fetch=async()=>{throw Error('offline');};
await ui.poll();
ui.fetch=online;
await ui.poll();
await ui.poll();
assert.equal(message.textContent,'Could not confirm cancellation.');
assert.deepEqual(title.writes,['Queued','Separating audio…','Cancelling…']);
