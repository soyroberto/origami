'use strict';
// Compatibility boundaries retained from the former fixed-grid plugin.
// Full new geometry/motion coverage lives in effect-panels-v2.test.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {JSDOM} = require('jsdom');
const descriptor = require('../beta/effects/panels.js');
const source = fs.readFileSync(require.resolve('../beta/effects/panels.js'), 'utf8');

test('panels preserves the UMD descriptor and five-method lifecycle with capacity four', () => {
  assert.deepEqual(Object.keys(descriptor), ['create']);
  const dom = new JSDOM('<div class="gallery"></div>');
  const effect = descriptor.create({window:dom.window, gallery:dom.window.document.querySelector('div'), duration:725});
  assert.deepEqual(Object.keys(effect).sort(), ['destroy','layout','maxVisible','settle','transition']);
  assert.equal(effect.maxVisible,4);
  effect.layout([]);effect.settle([]);effect.destroy();effect.destroy();dom.window.close();
  assert.throws(()=>descriptor.create({}),TypeError);
});

test('panels browser registration preserves existing descriptors and touches no other renderer', () => {
  const existing = {};
  const window = {OrigamiEffectStyles:{existing}};
  vm.runInNewContext(source,{window});
  assert.equal(window.OrigamiEffectStyles.existing,existing);
  assert.equal(typeof window.OrigamiEffectStyles.panels.create,'function');
  assert.deepEqual(Object.keys(window.OrigamiEffectStyles).sort(),['existing','panels']);
});

test('panels cannot access authentication, network, storage or provider configuration', () => {
  assert.doesNotMatch(source,/\b(?:fetch|XMLHttpRequest|localStorage|sessionStorage|supabase|access_token|setTimeout|setInterval|requestAnimationFrame)\b/);
});

test('panels leaves photograph data and DOM ownership with the shared engine', () => {
  const dom = new JSDOM('<div class="gallery"></div>');
  const gallery=dom.window.document.querySelector('div');
  const items=Array.from({length:4},(_,id)=>{
    const card=dom.window.document.createElement('div');card.className='effect-card';
    const photo=dom.window.document.createElement('div');photo.className='effect-photo';
    photo.style.backgroundImage='url("/photos/onedrive/spotify/f'+(id+1)+'.jpeg")';
    card.appendChild(photo);gallery.appendChild(card);
    return {id,url:'fixture-'+id,width:1600,height:900,card,photo};
  });
  const images=items.map(item=>item.photo.style.backgroundImage);
  const effect=descriptor.create({window:dom.window,gallery,duration:400});
  effect.layout(items);effect.settle(items);effect.destroy();
  assert.equal(gallery.querySelectorAll('.effect-photo').length,4);
  items.forEach((item,index)=>assert.equal(item.photo.style.backgroundImage,images[index]));
  dom.window.close();
});
