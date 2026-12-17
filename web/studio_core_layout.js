import {coreModes} from './studio_core_profile.js';

// The shell only arranges the existing controls. It never interprets the recipe,
// grants access, schedules work, or replaces a canvas or provider form.
const paths = {
  flux3: 'M2 14 10 4h8L9 16H3m4-4h8',
  openai_flare: 'M10 2v16M2 10h16M5 5l10 10M5 15 15 5',
  openai_sunburst: 'M10 6a4 4 0 1 0 .01 0M10 1v2m0 14v2M1 10h2m14 0h2M4 4l1 1m10 10 1 1M4 16l1-1M15 5l1-1',
  gemini: 'M10 2Q11 9 18 10Q11 11 10 18Q9 11 2 10Q9 9 10 2Z',
  director: 'M2 9h16v8H2zM2 9 1.5 6l15-3 .6 3L2 9M6 5l2 2m4-3 2 2',
  paint: 'M4 3h12q1 0 1 1v12q0 1-1 1H4q-1 0-1-1V4q0-1 1-1ZM6.5 10h7M10 6.5v7',
  remove: 'M7 17 2 12 12 2l6 6-9 9H7ZM6 8l6 6M8 17h10',
  replace: 'M2 6h15l-3-3m4 11H3l3 3',
  viewport_h3: 'M2 4h16v12H2zM5 7h3v3H5zM11 9l4-2v6l-4-2',
  switchlight: 'M3 6l7-4 7 4-7 4zM3 10l7 4 7-4M3 14l7 4 7-4',
  relight_wan21: 'M10 3v-2M3 10H1m18 0h-2M5 5 3 3m12 2 2-2M5 15l-2 2m10-2 2 2M10 19v-2m0-12a5 5 0 1 0 0 10 5 5 0 0 0 0-10Z',
  controls: 'M2 6h3m4 0h9M2 14h9m4 0h3M5 6a2 2 0 1 1 0 .01m6 8a2 2 0 1 1 0 .01',
  close: 'M5 5l10 10M5 15 15 5',
  menu: 'M3 5h14M3 10h14M3 15h14',
  graph: 'M2 7h5v5H2zm11-5h5v5h-5zm0 11h5v5h-5zM7 9.5h3v-5h3M10 9.5v6h3',
  source: 'M10 4H2v13h15V9M2 14l5-5 4 4 2-2 4 4M15 1v6m-3-3h6',
  refresh: 'M16 8A6.5 6.5 0 1 0 16 13M16 3v5h-5',
};
function glyph(name) {
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('viewBox','0 0 20 20');
  icon.setAttribute('aria-hidden','true');
  icon.setAttribute('class','core-icon');
  const path = document.createElementNS(icon.namespaceURI,'path');
  path.setAttribute('d',paths[name]);
  icon.append(path);
  return icon;
}
function control(icon, name) {
  const button = document.createElement('button');
  button.type = 'button';
  button.title = name;
  button.setAttribute('aria-label',name);
  button.append(glyph(icon));
  return button;
}

export function installCoreLayout(panel) {
  const el = id => panel.querySelector('[data-id="'+id+'"]');
  const header = panel.querySelector('header');
  const rail = el('image').closest('aside');
  const inspector = el('setup').closest('aside');
  const main = panel.querySelector('main');
  rail.id = 'core-workflows';
  rail.setAttribute('aria-label','Workflows');
  inspector.id = 'core-inspector';
  inspector.setAttribute('aria-label','Workflow setup');
  const nav = control('menu','Choose workflow');
  nav.setAttribute('aria-controls',rail.id);
  nav.setAttribute('aria-expanded','false');
  const toggle = control('controls','Setup');
  toggle.setAttribute('aria-controls',inspector.id);
  toggle.removeAttribute('aria-label');
  toggle.title = 'Show or hide workflow setup';
  const state = document.createElement('span');
  toggle.append(state);
  const dismiss = control('close','Close setup');
  const hideRail = control('close','Close workflows');
  inspector.querySelector('.core-tools').append(dismiss);
  rail.prepend(hideRail);
  const scrim = document.createElement('div');
  scrim.className = 'core-scrim';
  scrim.hidden = true;
  panel.append(scrim);
  const source = el('empty');
  source.prepend(glyph('source'));
  source.querySelector('b').textContent = 'Choose a source image';
  source.querySelector('span').textContent = 'Or write a prompt below to start from scratch.';
  for (const id of ['graph','refresh']) el(id).prepend(glyph(id));
  for (const button of rail.querySelectorAll('button[data-mode]')) {
    if (paths[button.dataset.mode]) button.prepend(glyph(button.dataset.mode));
  }
  const context = document.createElement('div');
  context.className = 'core-context';
  const engine = document.createElement('span');
  context.append(el('label'),engine);
  header.prepend(nav);
  header.insertBefore(context,el('close'));
  header.insertBefore(toggle,el('close'));
  el('graph').title = 'Open a new workflow in ComfyUI without starting a render';
  const pixels = document.createElement('output');
  pixels.setAttribute('aria-label','Brush diameter');
  const brushSize = () => { pixels.value = el('size').value + ' px'; };
  el('size').after(pixels);
  el('size').addEventListener('input',brushSize);
  brushSize();

  // A wide view can keep setup docked while editing. On a narrow canvas use
  // one transient sheet instead. Never spring it open on a poll or keystroke.
  const compact = matchMedia('(max-width: 1019px)');
  const narrow = matchMedia('(max-width: 759px)');
  let drawer = false, menu = false;
  function layout(focus = false) {
    const sheet = menu || (drawer && compact.matches);
    rail.hidden = narrow.matches && !menu;
    inspector.hidden = !drawer;
    scrim.hidden = !sheet;
    nav.setAttribute('aria-expanded',String(menu));
    toggle.setAttribute('aria-expanded',String(drawer));
    header.inert = main.inert = sheet;
    rail.inert = sheet && !menu;
    if (focus) {
      const target = menu ? rail.querySelector('[aria-pressed=true]') || hideRail : drawer ? dismiss : toggle;
      target.focus({preventScroll:true});
    }
  }
  function collapse() {
    const openedMenu = menu;
    menu = drawer = false;
    layout();
    (openedMenu ? nav : toggle).focus({preventScroll:true});
  }
  toggle.onclick = () => { if (drawer) collapse(); else { drawer = true; layout(true); } };
  nav.onclick = () => { drawer = false; menu = true; layout(true); };
  dismiss.onclick = hideRail.onclick = scrim.onclick = collapse;
  rail.addEventListener('click',event => {
    if (menu && event.target.closest('[data-mode]')) collapse();
  });
  panel.addEventListener('keydown',event => {
    if (event.key === 'Tab' && !scrim.hidden) {
      const host = menu ? rail : inspector;
      const controls = Array.from(host.querySelectorAll('a[href],summary,button:enabled,input:enabled,select:enabled'))
        .filter(node => node.getClientRects().length && node.tabIndex >= 0);
      const first = controls[0], last = controls.at(-1);
      if (first && event.target === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    }
    if (event.key !== 'Escape' || (!drawer && !menu) || event.defaultPrevented) return;
    if (event.target.matches('input,textarea,select')) return;
    event.stopPropagation();
    collapse();
  });
  const resize = () => {
    if (!narrow.matches) menu = false;
    if (compact.matches) drawer = false;
    layout();
  };
  compact.addEventListener('change',resize);
  narrow.addEventListener('change',resize);

  const captions = {
    waiting:'Checking setup', error:'Check failed', ready:'Setup ready',
    connect:'Connect account', setup:'Setup needed',
  };
  let active, resume = false, initialCheck = true;
  function sync() {
    const id = rail.querySelector('[aria-pressed=true]')?.dataset.mode;
    const current = coreModes.find(mode=>mode.id === id);
    if (!current) return;
    const readiness = el('readiness').dataset.state || 'waiting';
    const returning = panel.hasAttribute('data-resume');
    if (id !== active || returning !== resume) {
      initialCheck = true;
      active = id;
      resume = returning;
      inspector.scrollTop = 0;
      engine.textContent = current.scope;
    }
    toggle.dataset.state = readiness;
    state.textContent = captions[readiness] || 'Setup';
    toggle.setAttribute('aria-label', state.textContent + (readiness === 'connect' || readiness === 'error' ? ' · Setup' : ''));
    if (returning && initialCheck) {
      initialCheck = false;
      menu = false;
      drawer = true;
      layout(true);
    } else if (initialCheck && readiness !== 'waiting') {
      initialCheck = false;
      if (!compact.matches && !inspector.contains(document.activeElement)) drawer = readiness !== 'ready';
      layout();
    }
  }
  const changes = new MutationObserver(sync);
  changes.observe(el('readiness'),{attributes:true,attributeFilter:['data-state'],childList:true});
  changes.observe(panel,{attributes:true,attributeFilter:['data-resume','hidden']});
  layout();
  sync();
}
