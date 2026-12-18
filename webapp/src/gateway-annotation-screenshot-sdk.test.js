import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const source = readFileSync(`${process.cwd()}/public/catsco-annotations.js`, 'utf8');
const ORIGIN = 'https://app.catsco.example';
const APP = 'https://artifact.catsco.example';
const BRIDGE = 'catsco.gateway-annotation-bridge.v1';

const windows = [];
let restoreCanvas = null;

// A real 2D context is impossible in jsdom, so the canvas surface is
// replaced with a recording stub. Everything else (SDK code, geometry,
// lifecycle guards, message protocol) runs as production bytes.
function installCanvas(w) {
  const context = { strokeStyle: '', lineWidth: 0, drawImage: vi.fn(), strokeRect: vi.fn() };
  const proto = w.HTMLCanvasElement.prototype;
  const original = proto.getContext;
  const originalToDataURL = proto.toDataURL;
  const boxes = [];
  proto.getContext = function getContext(kind) {
    if (kind !== '2d') return null;
    boxes.push(this);
    this.__ctx = context;
    return context;
  };
  const jpeg = (width, height) => btoa(String.fromCharCode(255, 216, 255, 192, 0, 17, 8,
    (height >> 8) & 255, height & 255, (width >> 8) & 255, width & 255,
    3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1, 255, 217));
  proto.toDataURL = function toDataURL() { return `data:image/jpeg;base64,${jpeg(this.width, this.height)}`; };
  return { boxes, context, restore() { proto.getContext = original; proto.toDataURL = originalToDataURL; } };
}

// jsdom never executes <script src>, so the pinned self-host load is
// simulated faithfully: the appended tag must carry the fixed URL + SRI,
// and a load event exposes window.html2canvas as the pro browser bundle
// does. The SDK itself is never relaxed for the fixture.
function installRendererLoader(w, makeRenderer, behaviour = 'ok') {
  const pending = [];
  const tags = [];
  const observer = new w.MutationObserver(() => {
    for (const script of pending.splice(0)) {
      if (!script.src.includes('/_catsco/runtime/html2canvas-pro-1.6.7.min.js')
        || script.integrity !== 'sha384-CqHBfwlOY3BunFNI9xxzy+h/+/df5g0tI05vSbd8kIwTTPk23b5jYDpyrlxfukc+') continue;
      const behaviour = script.dataset.testBehaviour ?? 'ok';
      if (behaviour === 'fail') { queueMicrotask(() => script.onerror?.(new Event('error'))); return; }
      if (behaviour === 'empty') { queueMicrotask(() => script.onload?.(new Event('load'))); return; }
      queueMicrotask(() => { w.html2canvas = renderer; script.onload?.(new Event('load')); });
    }
  });
  observer.observe(w.document.head, { childList: true });
  // One frozen renderer object for the whole fixture: individual cases only
  // change its mockImplementation, never the window global identity.
  const renderer = makeRenderer();
  const original = w.document.head.appendChild.bind(w.document.head);
  w.document.head.appendChild = (node) => {
    const result = original(node);
    if (node.tagName === 'SCRIPT') { node.dataset.testBehaviour = behaviour; pending.push(node); tags.push(node); }
    return result;
  };
  return { tags, renderer };
}

function fixture({ selectionKind = 'click', dpr = 1, rendererBehaviour = 'ok' } = {}) {
  const dom = new JSDOM('<!doctype html><html><head></head><body><button id="shot">发布</button></body></html>', {
    url: `${APP}/board/`, runScripts: 'outside-only',
  });
  windows.push(dom);
  const w = dom.window;
  const canvas = installCanvas(w);
  restoreCanvas = canvas.restore;
  for (const [key, value] of [['innerWidth', 1000], ['innerHeight', 500], ['scrollX', 0], ['scrollY', 0], ['devicePixelRatio', dpr]]) {
    Object.defineProperty(w, key, { configurable: true, value });
  }
  const posted = [];
  const parent = { postMessage: vi.fn((message) => posted.push(message)) };
  Object.defineProperty(w, 'parent', { configurable: true, value: parent });
  const marker = w.document.createElement('script');
  marker.src = `${APP}/_catsco/runtime/annotations-v1.js`;
  marker.setAttribute('data-catsco-parent-origins', JSON.stringify([ORIGIN]));
  w.document.head.appendChild(marker);
  Object.defineProperty(w.document, 'currentScript', { configurable: true, value: marker });
  w.eval(source);
  Object.defineProperty(w.document, 'currentScript', { configurable: true, value: null });
  const types = w.CatsCoAnnotations.types;
  const json = (value) => w.JSON.parse(JSON.stringify(value));
  const send = (data) => w.dispatchEvent(new w.MessageEvent('message', { origin: ORIGIN, source: parent, data: json(data) }));
  const button = w.document.getElementById('shot');
  button.getBoundingClientRect = () => ({ left: 100, top: 50, width: 200, height: 100 });
  // Config must originate in the window realm: plain-object checks compare the
  // realm prototype, and a rejected create would silently fake a dead SDK.
  const sdk = w.CatsCoAnnotations.create(json({ parentOrigin: ORIGIN, revision: 'r1' }));
  if (!sdk) throw new Error('SDK create failed in fixture');
  send({ type: types.connect, contract_version: BRIDGE, session_id: 's1', request_id: 'q1' });
  expect(w.document.querySelector('link[rel="preload"]')).toBeNull();
  send({ type: types.mode, contract_version: BRIDGE, session_id: 's1', mode: 'select' });
  const mouse = (type, x, y, target = button) => target.dispatchEvent(new w.MouseEvent(type, {
    bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y,
  }));
  if (selectionKind === 'click') {
    mouse('mousedown', 110, 60); mouse('mouseup', 110, 60); mouse('click', 110, 60);
  } else {
    mouse('mousedown', 100, 100); mouse('mouseup', 300, 200); mouse('click', 300, 200);
  }
  const selection = posted.find((message) => message.type === types.target)?.selection ?? null;
  const rendererCalls = [];
  const loader = installRendererLoader(w, () => vi.fn((element, options) => {
    rendererCalls.push({ element, options });
    const bitmap = w.document.createElement('canvas');
    bitmap.width = Math.floor(options.width * options.scale);
    bitmap.height = Math.floor(options.height * options.scale);
    return Promise.resolve(bitmap);
  }), rendererBehaviour);
  const request = (overrides = {}) => send({ type: types.screenshotRequest, contract_version: BRIDGE, session_id: 's1',
    request_id: 'rq', selection_id: selection.id, page: { path: '/board/', revision: 'r1' }, ...overrides });
  return { w, posted, send, sdk, selection, rendererCalls, request, button, mouse, types, canvas, loader,
    renderer: loader.renderer,
    results: () => posted.filter((message) => message.type === types.screenshotResult),
    pages: () => posted.filter((message) => message.type === types.page) };
}

afterEach(() => {
  restoreCanvas?.();
  restoreCanvas = null;
  for (const dom of windows.splice(0)) {
    dom.window.CatsCoAnnotations?.dispose();
    dom.window.close();
  }
});

describe('select-mode screenshot capture', () => {
  it('derives full red-box and padded crop from ONE viewport bitmap', async () => {
    const f = fixture();
    f.request();
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    const result = f.results()[0];
    expect(result.error).toBeUndefined();
    expect(result.request_id).toBe('rq');
    expect(result.selection_id).toBe(f.selection.id);
    expect(result.page).toEqual({ path: '/board/', revision: 'r1' });
    expect(result.warnings).toEqual([]);
    expect(result.screenshots.map((image) => image.role)).toEqual(['full', 'crop']);
    expect(result.screenshots[0]).toMatchObject({ mime_type: 'image/jpeg', width: 1000, height: 500 });
    expect(result.screenshots[1]).toMatchObject({ width: 232, height: 132 });
    expect(f.rendererCalls).toHaveLength(1);
    const { options } = f.rendererCalls[0];
    expect(options).toMatchObject({ x: 0, y: 0, width: 1000, height: 500, windowWidth: 1000, windowHeight: 500,
      scale: 1, backgroundColor: '#ffffff', allowTaint: false, useCORS: false, logging: false, imageTimeout: 5000 });
    expect(options.ignoreElements).toBeTypeOf('function');
    expect(options.onclone).toBeTypeOf('function');
    // Exactly two output canvases come from us; the bitmap is the renderer's.
    expect(f.canvas.boxes).toHaveLength(2);
    const [full, crop] = f.canvas.boxes;
    expect([full.width, full.height]).toEqual([1000, 500]);
    expect([crop.width, crop.height]).toEqual([232, 132]);
    // The red frame belongs to the full frame only; the crop stays clean.
    expect(f.canvas.context.strokeRect).toHaveBeenCalledTimes(1);
    expect(f.canvas.context.strokeStyle).toBe('#ef4444');
  });

  it('renders a viewport-sized bitmap for a long page and caps DPR at 2', async () => {
    const f = fixture({ dpr: 3 });
    const tall = f.w.document.createElement('section');
    tall.style.height = '9000px';
    f.w.document.body.append(tall);
    const calls = f.rendererCalls;
    f.request();
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    expect(f.results()[0].error).toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0].options.height).toBe(500);
    expect(calls[0].options.scale).toBe(2);
    expect(f.results()[0].screenshots[0]).toMatchObject({ width: 2000, height: 1000 });
  });

  it('flags cross-origin/video/embedded risk and masks sensitive input in the clone', async () => {
    const f = fixture();
    const { w } = f;
    const image = w.document.createElement('img');
    image.src = 'https://cdn.example.com/a.png';
    Object.defineProperty(image, 'currentSrc', { value: 'https://cdn.example.com/a.png' });
    const video = w.document.createElement('video');
    const frame = w.document.createElement('iframe');
    const password = w.document.createElement('input');
    password.setAttribute('type', 'password');
    password.value = 'secret-value';
    password.style.cssText = 'width: 240px; height: 48px; transform: scale(.5)';
    w.document.body.append(image, video, frame, password);
    // jsdom has no layout: give every risk element a visible box.
    for (const node of [image, video, frame, password]) {
      node.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 40 });
    }
    let cloned = null;
    const realRenderer = f.renderer.getMockImplementation();
    f.renderer.mockImplementation((element, options) => {
      // Exercise the real production mask callback on a detached clone.
      const clone = element.cloneNode(true);
      const input = clone.querySelector('input[type=password]');
      input.getBoundingClientRect = () => ({ left: 0, top: 0, width: 120, height: 24 });
      options.onclone(clone, documentClone(w));
      cloned = input;
      const bitmap = w.document.createElement('canvas');
      bitmap.width = 1000; bitmap.height = 500;
      return Promise.resolve(bitmap);
    });
    f.request();
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    expect(f.results()[0].warnings).toEqual(expect.arrayContaining(
      ['cross-origin-image', 'video', 'embedded-content', 'sensitive-content-masked']));
    expect(f.results()[0].screenshots).toHaveLength(2);
    expect(cloned.value).toBe('');
    expect(cloned.textContent).toBe('');
    expect(cloned.style.opacity).toBe('0');
    expect(cloned.style.width).toBe('240px');
    expect(cloned.style.height).toBe('48px');
    // The real application DOM keeps its own state untouched.
    expect(password.value).toBe('secret-value');
    // Restore the default renderer implementation for the remaining assertions.
    f.renderer.mockImplementation(realRenderer);
  });

  it('ignores cross-origin backgrounds and hidden risk elements', async () => {
    const f = fixture();
    const { w } = f;
    const styled = w.document.createElement('div');
    styled.style.backgroundImage = 'url(https://cdn.example.com/bg.png)';
    const hidden = w.document.createElement('img');
    hidden.src = 'https://cdn.example.com/hidden.png';
    hidden.style.display = 'none';
    const sameOrigin = w.document.createElement('img');
    sameOrigin.src = `${APP}/local.png`;
    w.document.body.append(styled, hidden, sameOrigin);
    for (const node of [styled, hidden, sameOrigin]) {
      node.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 40 });
    }
    f.request();
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    expect(f.results()[0].warnings).toContain('cross-origin-background');
    expect(f.results()[0].warnings).not.toContain('cross-origin-image');
  });

  it('omits inaccessible frames from the clone without requesting their URL or claiming them as captured', async () => {
    const f = fixture({ selectionKind: 'region' });
    const frame = f.w.document.createElement('iframe');
    f.w.document.body.append(frame);
    frame.getBoundingClientRect = () => ({ left: 0, top: 80, width: 500, height: 240 });
    Object.defineProperty(frame, 'contentDocument', { value: null });
    f.request();
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    expect(f.rendererCalls).toHaveLength(1);
    expect(f.rendererCalls[0].options.ignoreElements(frame)).toBe(true);
    expect(f.results()[0].warnings).toContain('embedded-content');
  });

  function addFrame(doc, bounds, width = bounds.width, height = bounds.height) {
    const frame = doc.createElement('iframe');
    doc.body.append(frame);
    frame.getBoundingClientRect = () => bounds;
    Object.assign(frame.contentWindow, { innerWidth: width, innerHeight: height });
    frame.contentDocument.body.textContent = 'Visible app';
    return frame.contentDocument;
  }

  it('does not inspect a frame behind an overflow clip, even when its layout box covers the selection', async () => {
    const f = fixture({ selectionKind: 'region' });
    const doc = f.w.document;
    const viewport = doc.createElement('div');
    // jsdom does not expand the overflow shorthand into computed longhands.
    viewport.style.cssText = 'height:0;overflow-y:hidden';
    viewport.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 0 });
    doc.body.append(viewport);
    const hidden = doc.createElement('iframe');
    viewport.append(hidden);
    hidden.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 240 });
    const read = vi.spyOn(hidden, 'contentDocument', 'get');
    const active = addFrame(doc, { left: 0, top: 0, width: 400, height: 240 });
    f.request();
    await vi.waitFor(() => expect(f.results()[0]?.screenshots).toHaveLength(2));
    expect(read).not.toHaveBeenCalled();
    expect(f.rendererCalls).toHaveLength(2);
    expect(f.rendererCalls[0].element).toBe(active.documentElement);
  });

  it('keeps both overflow axes when a partially visible iframe becomes a canvas in the clone', async () => {
    const f = fixture({ selectionKind: 'region' });
    const doc = f.w.document;
    const style = doc.createElement('style');
    style.textContent = '.panel:has(> iframe) { overflow-x: hidden; overflow-y: auto }';
    doc.head.append(style);
    const panel = doc.createElement('div');
    panel.className = 'panel';
    panel.getBoundingClientRect = () => ({ left: 100, top: 100, width: 100, height: 50 });
    doc.body.append(panel);
    const frame = doc.createElement('iframe');
    frame.getBoundingClientRect = () => ({ left: 100, top: 100, width: 100, height: 100 });
    panel.append(frame);
    frame.contentDocument.body.textContent = 'Partially clipped';
    const render = f.renderer.getMockImplementation();
    let copy;
    f.renderer.mockImplementation(async (element, options) => {
      const bitmap = await render(element, options);
      if (element === frame.contentDocument.documentElement) {
        bitmap.getBoundingClientRect = frame.getBoundingClientRect;
      } else {
        const clone = element.cloneNode(true);
        copy = clone.querySelector('.panel');
        copy.querySelector('iframe').remove();
        options.onclone(clone);
      }
      return bitmap;
    });
    f.request();
    await vi.waitFor(() => expect(f.results()[0]?.screenshots).toHaveLength(2));
    expect(copy.firstElementChild.tagName).toBe('CANVAS');
    expect(copy.style.overflowX).toBe('hidden');
    expect(copy.style.overflowY).toBe('auto');
    expect(panel.style.cssText).toBe('');
  });

  it('projects an ancestor clip through a scaled frame before reading nested documents', async () => {
    const f = fixture({ selectionKind: 'region' });
    const viewport = f.w.document.createElement('div');
    viewport.style.overflowY = 'hidden';
    viewport.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 150 });
    f.w.document.body.append(viewport);
    const frame = f.w.document.createElement('iframe');
    viewport.append(frame);
    frame.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 240 });
    Object.assign(frame.contentWindow, { innerWidth: 800, innerHeight: 480 });
    // Only the first 300 CSS pixels of the child are visible.
    const visible = addFrame(frame.contentDocument, { left: 200, top: 240, width: 150, height: 50 });
    const hidden = addFrame(frame.contentDocument, { left: 200, top: 310, width: 150, height: 50 });
    const read = vi.spyOn(hidden.defaultView.frameElement, 'contentDocument', 'get');
    f.request();
    await vi.waitFor(() => expect(f.results()[0]?.screenshots).toHaveLength(2));
    expect(read).not.toHaveBeenCalled();
    expect(f.rendererCalls).toHaveLength(3);
    expect(f.rendererCalls[0].element).toBe(visible.documentElement);
  });

  it.each([true, false])('keeps the total node limit when an embedded document is oversized (selected: %s)',
    { timeout: 15000 }, async selected => {
      const f = fixture({ selectionKind: 'region' });
      const doc = f.w.document;
      // Each document fits by itself, but not together. Skip only the
      // off-target one and do not restart the budget on the next sibling.
      const large = addFrame(doc, { left: selected ? 100 : 500, top: 100, width: 100, height: 100 });
      large.body.innerHTML = '<span></span>'.repeat(9990);
      const active = addFrame(doc, { left: 100, top: 100, width: 200, height: 100 });
      const last = addFrame(doc, { left: 700, top: 100, width: 100, height: 100 });
      const inspect = vi.spyOn(last, 'createTreeWalker');
      f.request();
      await vi.waitFor(() => expect(f.results()).toHaveLength(1));
      expect(inspect).not.toHaveBeenCalled();
      if (selected) {
        expect(f.results()[0].error?.code).toBe('page-too-large');
        expect(f.loader.tags).toHaveLength(0);
      } else {
        expect(f.results()[0].warnings).toContain('embedded-content');
        expect(f.results()[0].screenshots).toHaveLength(2);
        expect(f.rendererCalls).toHaveLength(2);
        expect(f.rendererCalls[0].element).toBe(active.documentElement);
      }
    });

  it('captures selected siblings and their selected children before unrelated descendants', async () => {
    const f = fixture({ selectionKind: 'region' });
    // A overlaps more of the selection (100, 100)–(300, 200), but its
    // seven children are all below it. B and the child of B are selected.
    const a = addFrame(f.w.document, { left: 100, top: 100, width: 120, height: 240 });
    for (let i = 0; i < 7; i++) addFrame(a, { left: 15 * i, top: 130, width: 12, height: 12 });
    const b = addFrame(f.w.document, { left: 220, top: 100, width: 80, height: 240 });
    const child = addFrame(b, { left: 10, top: 5, width: 40, height: 60 });
    f.request();
    await vi.waitFor(() => expect(f.results()[0]?.screenshots).toHaveLength(2));
    expect(f.results()[0].warnings).toContain('embedded-content');
    const rendered = f.rendererCalls.map(call => call.element.ownerDocument);
    expect(rendered).toHaveLength(9);
    expect(rendered.at(-4)).toBe(a);
    expect(rendered.at(-3)).toBe(child);
    expect(rendered.at(-2)).toBe(b);
    expect(rendered.at(-1)).toBe(f.w.document);
  });

  it.each([false, true])('reserves the shared frame budget for the selected area (nested: %s)', async nested => {
    const f = fixture({ selectionKind: 'region' });
    // Selection is (100, 100)–(300, 200). A half-size workbench at (80, 80)
    // maps this to (40, 40)–(440, 240) in its own viewport, independent of scroll.
    const doc = nested
      ? addFrame(f.w.document, { left: 80, top: 80, width: 400, height: 250 }, 800, 500)
      : f.w.document;
    if (nested) Object.assign(doc.defaultView, { scrollX: 27, scrollY: 320 });
    for (let i = 0; i < 8; i++) {
      addFrame(doc, { left: 100 + 20 * i, top: 160, width: 20, height: 20 });
    }
    // Only the correctly translated, scaled rectangle reaches x = 320.
    const selected = addFrame(doc, nested
      ? { left: 320, top: 40, width: 120, height: 115 }
      : { left: 100, top: 100, width: 200, height: 55 });
    f.request();
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    expect(f.results()[0].screenshots).toHaveLength(2);
    expect(f.results()[0].warnings).toContain('embedded-content');
    expect(f.rendererCalls).toHaveLength(9); // 8 embedded documents plus the root
    expect(f.rendererCalls.some(call => call.element === selected.documentElement)).toBe(true);
    if (nested) expect(f.rendererCalls.find(call => call.element === doc.documentElement).options)
      .toMatchObject({ x: 27, y: 320, width: 800, height: 500 });
  });

  it.each(['scroll', 'move', 'detach'])('drops the pair if an embedded app changes during capture (%s)', async change => {
    const f = fixture({ selectionKind: 'region' });
    const frame = f.w.document.createElement('iframe');
    f.w.document.body.append(frame);
    frame.contentDocument.body.innerHTML = '<div>Open calendar</div>';
    const bounds = { left: 0, top: 80, width: 500, height: 240 };
    frame.getBoundingClientRect = () => ({ ...bounds });
    const render = f.renderer.getMockImplementation();
    f.renderer.mockImplementationOnce(async (element, options) => {
      expect(element).toBe(frame.contentDocument.documentElement);
      if (change === 'scroll') frame.contentWindow.scrollY = 200;
      else if (change === 'move') bounds.left += 80;
      else frame.remove();
      return render(element, options);
    });
    f.request();
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    expect(f.results()[0].error?.code).toBe('stale-document');
    expect(f.results()[0].screenshots).toBeUndefined();
    expect(f.renderer).toHaveBeenCalledTimes(1);
  });

  it('invalidates an in-flight selection when a nested list scrolls without moving the child window', async () => {
    const f = fixture({ selectionKind: 'region' });
    const frame = f.w.document.createElement('iframe');
    f.w.document.body.append(frame);
    frame.getBoundingClientRect = () => ({ left: 0, top: 80, width: 500, height: 240 });
    frame.contentDocument.body.innerHTML = '<div>Orders</div>';
    const list = frame.contentDocument.querySelector('div');
    f.request();
    list.scrollTop = 60;
    list.dispatchEvent(new frame.contentWindow.Event('scroll'));
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    expect(f.results()[0].error?.code).toBe('stale-document');
    expect(f.results()[0].screenshots).toBeUndefined();
    expect(f.pages()).toHaveLength(1);
    expect(f.sdk.mode()).toBe('select');
  });

  it.each(['size', 'position'])('ignores a redundant child resize during capture but invalidates a real change in %s', async change => {
    const f = fixture({ selectionKind: 'region' });
    const frame = f.w.document.createElement('iframe');
    f.w.document.body.append(frame);
    const bounds = { left: 0, top: 59.39, width: 639, height: 788.61 };
    frame.getBoundingClientRect = () => ({ ...bounds });
    frame.contentDocument.body.innerHTML = '<div>Orders</div>';
    const view = frame.contentWindow;
    Object.assign(view, { innerWidth: 639, innerHeight: 789 });
    const resize = () => view.dispatchEvent(new view.Event('resize'));
    f.request();
    resize();
    await vi.waitFor(() => expect(f.results()[0]?.screenshots).toHaveLength(2));
    resize();
    expect(f.pages()).toHaveLength(0);
    if (change === 'size') view.innerHeight -= 10;
    else bounds.top += 20;
    resize();
    expect(f.pages()).toHaveLength(1);
  });

  it('watches only selected child frames and releases listeners on invalidation, reselection and disposal', async () => {
    const f = fixture({ selectionKind: 'region' });
    const makeFrame = (left) => {
      const frame = f.w.document.createElement('iframe');
      f.w.document.body.append(frame);
      frame.getBoundingClientRect = () => ({ left, top: 80, width: 350, height: 240 });
      frame.contentDocument.body.innerHTML = '<div>Orders</div>';
      return frame.contentWindow;
    };
    const first = makeFrame(0), other = makeFrame(500);
    const scroll = view => view.document.body.firstChild.dispatchEvent(new view.Event('scroll'));
    f.request();
    await vi.waitFor(() => expect(f.results()[0]?.screenshots).toHaveLength(2));
    scroll(other);
    expect(f.pages()).toHaveLength(0);
    scroll(first);
    scroll(first);
    expect(f.pages()).toHaveLength(1);
    async function reselect(x, n) {
      f.mouse('mousedown', x, 100); f.mouse('mouseup', x + 100, 200); f.mouse('click', x + 100, 200);
      const selection = f.posted.filter(m => m.type === f.types.target).at(-1).selection;
      f.request({ selection_id: selection.id, request_id: 'rq' + n });
      await vi.waitFor(() => expect(f.results()[n - 1]?.screenshots).toHaveLength(2));
    }
    await reselect(100, 2);
    await reselect(550, 3);
    scroll(first);
    expect(f.pages()).toHaveLength(1);
    f.sdk.dispose();
    scroll(other);
    expect(f.pages()).toHaveLength(1);
  });

  it('scroll after a COMPLETED capture notifies the host and refuses further shots', async () => {
    const f = fixture();
    f.request();
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    const pagesBefore = f.pages().length;
    f.w.dispatchEvent(new f.w.Event('scroll'));
    // The popover is closed by the host's page handler, not by a second image.
    expect(f.pages().length).toBeGreaterThan(pagesBefore);
    expect(f.pages().at(-1).page).toEqual({ path: '/board/', revision: 'r1' });
    f.request({ request_id: 'rq2' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(f.results()).toHaveLength(1); // stale selection: no new capture
    expect(f.sdk.mode()).toBe('select'); // selection mode itself is untouched
  });

  it('resize invalidates the same way as scroll', async () => {
    const f = fixture();
    f.request();
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    Object.defineProperty(f.w, 'innerHeight', { configurable: true, value: 640 });
    f.w.dispatchEvent(new f.w.Event('resize'));
    expect(f.pages().length).toBeGreaterThan(0);
    f.request({ request_id: 'rq2' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(f.results()).toHaveLength(1);
  });

  it('a capture invalidated mid-flight never publishes its bitmap', async () => {
    const f = fixture();
    let resolveRenderer = null;
    f.renderer.mockImplementation(() => new Promise((resolve) => { resolveRenderer = resolve; }));
    f.request();
    await vi.waitFor(() => expect(f.renderer).toHaveBeenCalledTimes(1));
    f.w.dispatchEvent(new f.w.Event('scroll'));
    const bitmap = f.w.document.createElement('canvas');
    bitmap.width = 1000; bitmap.height = 500;
    resolveRenderer(bitmap);
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    expect(f.results()[0].error.code).toBe('stale-document');
    expect(f.results().filter((message) => message.screenshots)).toHaveLength(0);
  });

  it('preloads the pinned renderer once on selection mode without executing it', async () => {
    const f = fixture();
    const links = () => f.w.document.querySelectorAll('link[rel="preload"]');
    expect(links()).toHaveLength(1);
    const link = links()[0];
    expect(link.as).toBe('script');
    expect(link.crossOrigin).toBe('anonymous');
    expect(f.w.document.querySelector('#catsco-annotation-renderer')).toBeNull();
    for (const mode of ['off', 'select']) {
      f.send({ type: f.types.mode, contract_version: BRIDGE, session_id: 's1', mode });
    }
    expect(links()).toHaveLength(1);
    expect(links()[0]).toBe(link);
    f.mouse('mousedown', 120, 70); f.mouse('mouseup', 120, 70); f.mouse('click', 120, 70);
    f.request({ selection_id: f.posted.filter(m => m.type === f.types.target).at(-1).selection.id });
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    expect(link.href).toBe(f.loader.tags[0].src);
    expect(link.integrity).toBe(f.loader.tags[0].integrity);
  });

  it('resumes only the last live selection as soon as a canceled render exits', async () => {
    const f = fixture();
    let finish;
    f.renderer.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    f.request();
    await vi.waitFor(() => expect(f.renderer).toHaveBeenCalledTimes(1));
    for (const request_id of ['second', 'third']) {
      f.mouse('mousedown', 120, 70); f.mouse('mouseup', 120, 70); f.mouse('click', 120, 70);
      const selection_id = f.posted.filter(m => m.type === f.types.target).at(-1).selection.id;
      f.request({ request_id, selection_id });
    }
    expect(f.results().map(m => m.error?.code)).toEqual(['selection-changed', 'selection-changed']);
    expect(f.renderer).toHaveBeenCalledTimes(1);
    finish(Object.assign(f.w.document.createElement('canvas'), { width: 1000, height: 500 }));
    await vi.waitFor(() => expect(f.results()).toHaveLength(3));
    expect(f.renderer).toHaveBeenCalledTimes(2);
    expect(f.results()[2].request_id).toBe('third');
    expect(f.results()[2].screenshots).toHaveLength(2);
  });

  it('refuses a concurrent request while the renderer is busy', async () => {
    const f = fixture();
    let resolveRenderer = null;
    f.renderer.mockImplementation(() => new Promise((resolve) => { resolveRenderer = resolve; }));
    f.request();
    await vi.waitFor(() => expect(f.renderer).toHaveBeenCalledTimes(1));
    f.request({ request_id: 'rq-b' });
    await vi.waitFor(() => expect(f.results().some((message) => message.error?.code === 'capture-busy')).toBe(true));
    const bitmap = f.w.document.createElement('canvas');
    bitmap.width = 1000; bitmap.height = 500;
    resolveRenderer(bitmap);
    await vi.waitFor(() => expect(f.results().filter((message) => message.screenshots).length).toBe(1));
    expect(f.results().filter((message) => message.screenshots)).toHaveLength(1);
  });

  it('a new selection voids the old certificate but is itself capturable', async () => {
    const f = fixture();
    f.request();
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    const firstId = f.selection.id;
    f.mouse('mousedown', 120, 70); f.mouse('mouseup', 120, 70); f.mouse('click', 120, 70);
    const secondId = f.posted.filter((message) => message.type === f.types.target).at(-1).selection.id;
    expect(secondId).not.toBe(firstId);
    f.request({ request_id: 'rq-stale', selection_id: firstId });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(f.results()).toHaveLength(1);
    f.request({ request_id: 'rq-new', selection_id: secondId });
    await vi.waitFor(() => expect(f.results()).toHaveLength(2));
    expect(f.results()[1].selection_id).toBe(secondId);
    expect(f.results()[1].screenshots).toHaveLength(2);
  });

  it.each([
    ['navigation', (f) => f.w.history.pushState({}, '', '/other-page'), 'stale-document'],
    ['revision', (f) => f.sdk.setRevision('r2'), 'stale-document'],
    ['session', (f) => f.send({ type: f.types.connect, contract_version: BRIDGE, session_id: 's2', request_id: 'q2' }), 'stale-document'],
    ['mode off', (f) => f.send({ type: f.types.mode, contract_version: BRIDGE, session_id: 's1', mode: 'off' }), 'stale-document'],
    ['escape', (f) => f.w.document.dispatchEvent(new f.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), 'stale-document'],
  ])('%s after a completed capture voids the certificate', async (_name, invalidate) => {
    const f = fixture();
    f.request();
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    invalidate(f);
    f.request({ request_id: 'rq-next' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(f.results().filter((message) => message.screenshots)).toHaveLength(1);
  });

  it('dispose drops the pending capture without publishing it', async () => {
    const f = fixture();
    let resolveRenderer = null;
    f.renderer.mockImplementation(() => new Promise((resolve) => { resolveRenderer = resolve; }));
    f.request();
    await vi.waitFor(() => expect(f.renderer).toHaveBeenCalledTimes(1));
    f.sdk.dispose();
    resolveRenderer(f.w.document.createElement('canvas'));
    await vi.waitFor(() => expect(f.results().some((message) => message.error)).toBe(true));
    expect(f.results().filter((message) => message.screenshots)).toHaveLength(0);
  });

  it('ignores stale page/revision/session/selection requests without renderer work', async () => {
    const f = fixture();
    f.request({ page: { path: '/other', revision: 'r1' } });
    f.request({ page: { path: '/board/', revision: 'r2' } });
    f.request({ session_id: 'old' });
    f.request({ selection_id: 'other' });
    f.request({ request_id: '' });
    f.send({ type: f.types.screenshotCancel, contract_version: BRIDGE, session_id: 's1', request_id: 'rq' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(f.renderer).not.toHaveBeenCalled();
    expect(f.results()).toHaveLength(0);
  });

  it('surfaces explicit renderer failures instead of a fake success', async () => {
    const f = fixture();
    f.renderer.mockImplementation(() => Promise.reject(new Error('boom')));
    f.request();
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    expect(f.results()[0].error.code).toBe('capture-failed');
    const wrongSize = f.w.document.createElement('canvas');
    wrongSize.width = 10; wrongSize.height = 10;
    f.renderer.mockImplementation(() => Promise.resolve(wrongSize));
    f.request({ request_id: 'rq2' });
    await vi.waitFor(() => expect(f.results()).toHaveLength(2));
    expect(f.results()[1].error.code).toBe('bad-geometry');
    f.renderer.mockImplementation(() => Promise.resolve(null));
    f.request({ request_id: 'rq3' });
    await vi.waitFor(() => expect(f.results()).toHaveLength(3));
    expect(f.results()[2].error.code).toBe('bad-geometry');
    f.renderer.mockImplementation(() => Promise.reject(new Error('renderer-unavailable')));
    f.request({ request_id: 'rq4' });
    await vi.waitFor(() => expect(f.results()).toHaveLength(4));
    expect(f.results()[3].error.code).toBe('renderer-unavailable');
  });

  it.each([
    [new Error('Attempting to parse an unsupported color function "future-color"'), 'unsupported-style'],
    [new Error('Attempting to parse an unsupported image function "future-gradient"'), 'unsupported-style'],
    [new Error('unrelated renderer failure'), 'capture-failed'],
    [null, 'capture-failed'],
    ['arbitrary thrown value', 'capture-failed'],
  ])('classifies renderer errors without returning their messages (%s)', async (error, code) => {
    const f = fixture();
    f.renderer.mockRejectedValue(error);
    f.request();
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    expect(f.results()[0].error).toEqual({ code });
    expect(f.results()[0].screenshots).toBeUndefined();
  });

  it.each(['preserved', 'flattened'])('masks a %s shadow boundary while preserving layout and the application DOM', async shape => {
    const f = fixture();
    const host = f.w.document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    host.id = 'shadow-probe';
    shadow.innerHTML = '<input value="shadow-secret"><span data-catsco-annotation-sensitive>private</span>';
    host.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 60 });
    f.w.document.body.append(host);
    let cloned;
    f.renderer.mockImplementation((element, options) => {
      const clone = element.cloneNode(true);
      cloned = clone.querySelector('#shadow-probe');
      const contents = shape === 'preserved' ? cloned.attachShadow({ mode: 'open' }) : cloned;
      contents.innerHTML = shadow.innerHTML;
      cloned.getBoundingClientRect = host.getBoundingClientRect;
      options.onclone(clone);
      const bitmap = f.w.document.createElement('canvas');
      bitmap.width = 1000; bitmap.height = 500;
      return Promise.resolve(bitmap);
    });
    f.request();
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    expect(f.results()[0].error).toBeUndefined();
    expect(f.results()[0].warnings).toEqual(expect.arrayContaining(['embedded-content', 'sensitive-content-masked']));
    expect(cloned.style.opacity).toBe('0');
    expect(cloned.style.width).toBe('');
    expect(cloned.style.height).toBe('');
    expect(cloned.style.overflow).toBe('');
    expect(host.style.opacity).toBe('');
    expect(shadow.querySelector('input').value).toBe('shadow-secret');
  });

  it('masks the containing element when an ignored sibling reindexes a shadow host', async () => {
    const f = fixture();
    const wrapper = f.w.document.createElement('section');
    wrapper.id = 'shadow-wrapper';
    wrapper.innerHTML = '<div data-html2canvas-ignore></div><div></div><div>overlaid sibling</div>';
    const host = wrapper.children[1];
    host.attachShadow({ mode: 'open' }).textContent = 'private information';
    host.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 60 });
    f.w.document.body.append(wrapper);
    let clonedWrapper;
    f.renderer.mockImplementation((element, options) => {
      const clone = element.cloneNode(true);
      clonedWrapper = clone.querySelector('#shadow-wrapper');
      clonedWrapper.children[0].remove();
      clonedWrapper.children[0].textContent = host.shadowRoot.textContent;
      clonedWrapper.children[1].getBoundingClientRect = host.getBoundingClientRect;
      options.onclone(clone);
      const bitmap = f.w.document.createElement('canvas');
      bitmap.width = 1000; bitmap.height = 500;
      return Promise.resolve(bitmap);
    });
    f.request();
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    expect(f.results()[0].screenshots).toHaveLength(2);
    expect(clonedWrapper.style.opacity).toBe('0');
    expect(wrapper.style.opacity).toBe('');
  });

  it('rejects screenshots when a shadow boundary cannot be found in the clone', async () => {
    const f = fixture();
    const host = f.w.document.createElement('div');
    host.id = 'unmatched-shadow';
    host.attachShadow({ mode: 'open' }).textContent = 'private information';
    f.w.document.body.append(host);
    f.renderer.mockImplementation((element, options) => {
      const clone = element.cloneNode(true);
      clone.querySelector('#unmatched-shadow').removeAttribute('id');
      options.onclone(clone);
    });
    f.request();
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    expect(f.results()[0].error).toEqual({ code: 'capture-failed' });
    expect(f.results()[0].screenshots).toBeUndefined();
  });

  // Building and closing a real 10,001-node shadow tree is slower under the
  // full CI suite. Give this size-limit stress case its own test timeout;
  // production capture deadlines and the actual DOM assertion stay intact.
  it('includes shadow descendants in the page size limit before loading the renderer', { timeout: 15000 }, async () => {
    const f = fixture();
    const host = f.w.document.createElement('div');
    host.attachShadow({ mode: 'open' }).innerHTML = '<span></span>'.repeat(10001);
    f.w.document.body.append(host);
    f.request();
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    expect(f.results()[0].error.code).toBe('page-too-large');
    expect(f.renderer).not.toHaveBeenCalled();
    expect(f.loader.tags).toHaveLength(0);
  });

  it('always loads the pinned self-hosted bundle with SRI and freezes that renderer', async () => {
    const f = fixture();
    // An app-provided global must NOT satisfy the SDK without our own load.
    const appStub = vi.fn(() => Promise.reject(new Error('app-renderer')));
    f.w.html2canvas = appStub;
    f.request();
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    const script = f.loader.tags.at(-1);
    expect(script.getAttribute('src')).toBe(`${APP}/_catsco/runtime/html2canvas-pro-1.6.7.min.js`);
    expect(script.integrity).toBe('sha384-CqHBfwlOY3BunFNI9xxzy+h/+/df5g0tI05vSbd8kIwTTPk23b5jYDpyrlxfukc+');
    expect(script.getAttribute('crossorigin')).toBe('anonymous');
    expect(f.results()[0].screenshots).toHaveLength(2);
    expect(f.rendererCalls).toHaveLength(1); // verified bundle, not the app stub
    expect(appStub).not.toHaveBeenCalled();
    // The application keeps its own renderer object after our load.
    expect(f.w.html2canvas).toBe(appStub);
  });

  it('restores a pre-existing app global and removes ours when the app had none', async () => {
    const withApp = fixture();
    const appStub = vi.fn();
    withApp.w.html2canvas = appStub;
    withApp.request();
    await vi.waitFor(() => expect(withApp.results()).toHaveLength(1));
    expect(withApp.results()[0].screenshots).toHaveLength(2);
    expect(withApp.w.html2canvas).toBe(appStub);

    const withoutApp = fixture();
    delete withoutApp.w.html2canvas;
    withoutApp.request();
    await vi.waitFor(() => expect(withoutApp.results()).toHaveLength(1));
    expect(withoutApp.results()[0].screenshots).toHaveLength(2);
    expect(withoutApp.w.html2canvas).toBeUndefined();
  });

  it('preserves the app global when the pinned bundle fails to load', async () => {
    const f = fixture({ rendererBehaviour: 'fail' });
    const appStub = vi.fn();
    f.w.html2canvas = appStub;
    f.request();
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    expect(f.results()[0].error.code).toBe('renderer-unavailable');
    expect(f.w.html2canvas).toBe(appStub);
  });

  it('reports renderer load failure instead of any image', async () => {
    const f = fixture({ rendererBehaviour: 'fail' });
    f.request();
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    expect(f.results()[0].error.code).toBe('renderer-unavailable');
  });

  it('reports a verified load that exposes no renderer function', async () => {
    const f = fixture({ rendererBehaviour: 'empty' });
    f.request();
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    expect(f.results()[0].error.code).toBe('renderer-unavailable');
  });

  it('a region selection produces the matching crop from its own geometry', async () => {
    const f = fixture({ selectionKind: 'region' });
    expect(f.selection.kind).toBe('region');
    f.request();
    await vi.waitFor(() => expect(f.results()).toHaveLength(1));
    expect(f.results()[0].screenshots[0]).toMatchObject({ width: 1000, height: 500 });
    expect(f.results()[0].screenshots[1]).toMatchObject({ width: 232, height: 132 });
    expect(JSON.stringify(f.results()[0])).not.toContain('secret');
  });
});

// jsdom clone root for maskScreenshotClone; a detached <html> element is enough
// because the production callback only walks clone.querySelectorAll('*').
function documentClone(w) {
  return w.document.documentElement.cloneNode(false);
}
