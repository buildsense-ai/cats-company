import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../public/catsco-annotations.js';
import { createGatewayAnnotationHost, normalizeGatewayAnnotationSelection } from './gateway-annotations';

const BRIDGE = 'catsco.gateway-annotation-bridge.v1';
const TYPES = window.CatsCoAnnotations.types;

let currentFakeParent = null;
let activeSdk = null;

function disposeActiveSdk() {
  activeSdk?.dispose?.();
  activeSdk = null;
  delete window.parent;
}

function createParentBus() {
  const fakeParent = { postMessage: vi.fn() };
  Object.defineProperty(window, 'parent', { configurable: true, get: () => fakeParent });
  const posted = [];
  fakeParent.postMessage.mockImplementation((message, origin) => {
    posted.push({ message, origin });
  });
  currentFakeParent = fakeParent;
  return { posted, fakeParent };
}

function createSdk({ revision } = {}) {
  // The SDK refuses to post when it is not actually framed; give the test a
  // fake parent window so the real browser path is exercised.
  const { fakeParent, posted } = createParentBus();
  const sdk = window.CatsCoAnnotations.create({
    parentOrigin: 'https://host.catsco.example',
    revision,
  });
  activeSdk = sdk;
  return { sdk, posted, fakeParent };
}

function connect(sessionId = 'catsco_session_1') {
  window.dispatchEvent(new MessageEvent('message', {
    origin: 'https://host.catsco.example',
    source: currentFakeParent,
    data: {
      type: TYPES.connect,
      contract_version: BRIDGE,
      session_id: sessionId,
      request_id: 'catsco_request_1',
    },
  }));
}

function sendMode(mode, sessionId = 'catsco_session_1') {
  window.dispatchEvent(new MessageEvent('message', {
    origin: 'https://host.catsco.example',
    source: currentFakeParent,
    data: {
      type: TYPES.mode,
      contract_version: BRIDGE,
      session_id: sessionId,
      mode,
    },
  }));
}

function readyMessage(posted) {
  return posted.map((p) => p.message).find((m) => m.type === TYPES.ready) ?? null;
}

function targetMessages(posted) {
  return posted.map((p) => p.message).filter((m) => m.type === TYPES.target);
}

function pageMessages(posted) {
  return posted.map((p) => p.message).filter((m) => m.type === TYPES.page);
}

let overlays;

beforeEach(() => {
  overlays = [];
  // jsdom's innerWidth is 0; pin both dimensions to 1000 so rect math is
  // deterministic across assertions.
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 1000 });
  Object.defineProperty(window, 'scrollX', { configurable: true, value: 0 });
  Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
  // jsdom stores range boundaries but has no layout engine.
  const createRange = document.createRange.bind(document);
  vi.spyOn(document, 'createRange').mockImplementation(() => {
    const range = createRange();
    range.getClientRects = () => [{ left: 10, top: 10, width: 100, height: 20 }];
    return range;
  });
});

afterEach(() => {
  disposeActiveSdk();
  vi.restoreAllMocks();
});

describe('CatsCoAnnotations.create', () => {
  it('rejects missing or wildcard parentOrigin', () => {
    expect(window.CatsCoAnnotations.create({})).toBeNull();
    expect(window.CatsCoAnnotations.create({ parentOrigin: '*' })).toBeNull();
    expect(window.CatsCoAnnotations.create({ parentOrigin: 'null' })).toBeNull();
  });

  it('answers a connect from the exact parent origin with a ready payload', () => {
    const { posted } = createSdk();
    expect(readyMessage(posted)).toBeNull();
    connect();
    const ready = readyMessage(posted);
    expect(ready).toMatchObject({
      type: TYPES.ready,
      contract_version: BRIDGE,
      session_id: 'catsco_session_1',
      capabilities: ['element', 'text', 'region'],
      page: { path: window.location.pathname },
    });
  });

  it('ignores connects from a foreign origin or source', () => {
    const { posted } = createSdk();
    window.dispatchEvent(new MessageEvent('message', {
      origin: 'https://evil.example',
      source: currentFakeParent,
      data: { type: TYPES.connect, contract_version: BRIDGE, session_id: 'catsco_evil' },
    }));
    window.dispatchEvent(new MessageEvent('message', {
      origin: 'https://host.catsco.example',
      source: window,
      data: { type: TYPES.connect, contract_version: BRIDGE, session_id: 'catsco_evil' },
    }));
    window.dispatchEvent(new MessageEvent('message', {
      origin: 'https://host.catsco.example',
      source: currentFakeParent,
      data: { type: TYPES.connect, contract_version: 'v9', session_id: 'catsco_evil' },
    }));
    expect(readyMessage(posted)).toBeNull();
  });

  it('a second connect rebinds to the newest session id', () => {
    const { posted } = createSdk();
    connect('catsco_session_1');
    connect('catsco_session_2');
    const readies = posted.map((p) => p.message).filter((m) => m.type === TYPES.ready);
    expect(readies).toHaveLength(2);
    expect(readies[1].session_id).toBe('catsco_session_2');
  });
});

describe('single select mode gesture capture', () => {
  function fixture() {
    const bus = createSdk({ revision: 'r1' });
    connect(); sendMode('select');
    const button = document.createElement('button');
    button.id = `select-${Math.random().toString(36).slice(2)}`;
    document.body.appendChild(button);
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 100, width: 120, height: 40 });
    const mouse = (type, x, y, target = button) => target.dispatchEvent(new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y,
    }));
    return { ...bus, button, mouse };
  }

  it('short gesture emits one element bbox, keeps highlight and blocks app pointer/mouse/click actions', () => {
    const { sdk, posted, button, mouse } = fixture();
    const action = vi.fn();
    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick']) button.addEventListener(type, action);
    for (const type of ['pointerdown', 'pointerup']) button.dispatchEvent(new Event(type, { bubbles: true }));
    mouse('mouseover', 110, 110); mouse('mousedown', 110, 110); mouse('mouseup', 112, 114);
    mouse('click', 112, 114); mouse('dblclick', 112, 114);
    expect(sdk.mode()).toBe('select');
    expect(action).not.toHaveBeenCalled();
    const targets = targetMessages(posted);
    expect(targets).toHaveLength(1);
    expect(targets[0].selection.kind).toBe('element');
    expect(targets[0].selection.target).toMatchObject({ rect: { x: 0.1, y: 0.1, width: 0.12, height: 0.04 }, coordinate_space: 'viewport' });
    expect(normalizeGatewayAnnotationSelection(targets[0].selection)).not.toBeNull();
    expect(document.querySelector('.catsco-annotation-highlight').style.display).toBe('block');
  });

  it('shows one instruction and only lets a drag mark a nearly full-app surface', () => {
    const { posted, button, mouse } = fixture();
    const surface = document.createElement('main');
    document.body.appendChild(surface);
    vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 40, width: 1000, height: 960 });
    const highlight = document.querySelector('.catsco-annotation-highlight');

    const badge = document.querySelector('.catsco-annotation-badge');
    expect(badge.textContent).toBe('点击元素或拖框选择，Esc 退出');
    expect(badge.style.display).toBe('block');
    mouse('mouseover', 110, 110, button);
    expect(highlight.style.display).toBe('block');
    mouse('mouseover', 400, 400, surface);
    expect(highlight.style.display).toBe('none');
    mouse('mousedown', 400, 400, surface); mouse('mouseup', 400, 400, surface); mouse('click', 400, 400, surface);
    expect(targetMessages(posted)).toHaveLength(0);
    expect(badge.textContent).toContain('这里请拖框选择');
    mouse('mousedown', 400, 400, surface); mouse('mousemove', 470, 470, surface); mouse('mouseup', 500, 510, surface);
    expect(targetMessages(posted).map(message => message.selection.kind)).toEqual(['region']);
    expect(badge.style.display).toBe('none');

    surface.remove();
    button.remove();
  });

  it('scrolls a shielded list between selections without forwarding input or stealing normal wheel events', () => {
    const { sdk, posted, mouse, button } = fixture();
    const frame = document.createElement('iframe');
    const original = document.elementFromPoint;
    document.body.appendChild(frame);
    try {
      vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 400, height: 300 });
      for (const [name, value] of Object.entries({ offsetWidth: 800, offsetHeight: 600, clientWidth: 800, clientHeight: 600 })) {
        Object.defineProperty(frame, name, { value });
      }
      const doc = frame.contentDocument;
      const list = doc.createElement('div');
      list.style.cssText = 'overflow-y:auto;overflow-x:auto;line-height:20px';
      doc.body.appendChild(list);
      for (const [name, value] of Object.entries({ clientHeight: 200, scrollHeight: 600, clientWidth: 200, scrollWidth: 400 })) {
        Object.defineProperty(list, name, { value });
      }
      list.scrollBy = vi.fn(({ top = 0, left = 0 }) => {
        list.scrollTop = Math.max(0, Math.min(400, list.scrollTop + top));
        list.scrollLeft += left;
      });
      const row = doc.createElement('button');
      list.appendChild(row);
      row.onclick = vi.fn();
      row.onwheel = vi.fn();
      vi.spyOn(row, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 400, height: 150 });
      doc.elementFromPoint = vi.fn(() => row);
      document.elementFromPoint = () => frame;
      const wheel = (options = {}) => document.body.dispatchEvent(new WheelEvent('wheel', {
        bubbles: true, cancelable: true, clientX: 40, clientY: 30, deltaY: 100, ...options,
      }));
      const select = () => {
        mouse('mousedown', 40, 30, document.body);
        mouse('mouseup', 40, 30, document.body);
        mouse('click', 40, 30, document.body);
      };
      select();
      sendMode('select');
      expect(wheel({ ctrlKey: true })).toBe(true);
      expect(wheel({ metaKey: true })).toBe(true);
      expect(list.scrollBy).not.toHaveBeenCalled();
      expect(wheel({ deltaY: 5, deltaMode: 1 })).toBe(false);
      expect(list.scrollTop).toBe(100);
      expect(wheel({ deltaY: 1, deltaMode: 2 })).toBe(false);
      expect(list.scrollTop).toBe(300);
      expect(wheel({ shiftKey: true })).toBe(false);
      expect(list.scrollLeft).toBe(100);
      expect(wheel()).toBe(false);
      expect(wheel()).toBe(true); // At the boundary, the parent can scroll.
      select();
      expect(sdk.mode()).toBe('select');
      expect(targetMessages(posted)).toHaveLength(2);
      expect(row.onclick).not.toHaveBeenCalled();
      expect(row.onwheel).not.toHaveBeenCalled();
      document.elementFromPoint = () => button; // Dialog above the iframe.
      expect(wheel({ deltaY: -100 })).toBe(true);
      document.elementFromPoint = () => frame;
      sendMode('off');
      expect(wheel({ deltaY: -100 })).toBe(true);
      expect(list.scrollTop).toBe(400);
    } finally {
      if (original) document.elementFromPoint = original;
      else delete document.elementFromPoint;
      frame.remove();
      button.remove();
    }
  });

  it.each(['button', 'div'])('selects a whole framed date control (%s) without clicking through or leaking the child DOM', tag => {
    const { posted, mouse } = fixture();
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    const original = document.elementFromPoint;
    try {
      // Half-size frame with 2px borders. Both content boxes start at
      // (100, 200) and the field extends beyond the embedded viewport.
      const padded = tag === 'div';
      if (padded) frame.style.padding = '10px 8px 6px 16px';
      vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue(padded
        ? { left: 91, top: 194, width: 414, height: 310 }
        : { left: 99, top: 199, width: 402, height: 302 });
      for (const [name, value] of Object.entries({
        offsetWidth: padded ? 828 : 804, offsetHeight: padded ? 620 : 604,
        clientWidth: padded ? 824 : 800, clientHeight: padded ? 616 : 600, clientLeft: 2, clientTop: 2,
      })) Object.defineProperty(frame, name, { value });
      const child = frame.contentDocument;
      Object.defineProperty(child.defaultView, 'innerWidth', { value: 800 });
      Object.defineProperty(child.defaultView, 'innerHeight', { value: 600 });
      const field = child.createElement(tag);
      if (tag === 'div') field.setAttribute('role', 'button');
      const label = child.createElement('span');
      label.textContent = field.id = 'private-date';
      field.appendChild(label);
      vi.spyOn(label, 'getBoundingClientRect').mockReturnValue({ left: 685, top: 130, width: 30, height: 20 });
      field.onclick = vi.fn();
      child.body.appendChild(field);
      vi.spyOn(field, 'getBoundingClientRect').mockReturnValue({ left: 640, top: 120, width: 240, height: 40 });
      document.elementFromPoint = () => frame;
      child.elementFromPoint = vi.fn(() => label);
      const gesture = type => mouse(type, 450, 270, document.body);
      gesture('mousemove');
      expect(child.elementFromPoint).toHaveBeenCalledWith(700, 140);
      const highlight = document.querySelector('.catsco-annotation-highlight');
      expect(highlight.style.left).toBe('420px');
      expect(highlight.style.width).toBe('80px');
      gesture('mousedown'); gesture('mouseup'); gesture('click');
      expect(field.onclick).not.toHaveBeenCalled();
      expect(document.documentElement.classList.contains('catsco-annotation-probe')).toBe(false);
      const targets = targetMessages(posted);
      expect(targets).toHaveLength(1);
      expect(targets[0].selection).toMatchObject({ kind: 'region', target: {
        rect: { x: 0.42, y: 0.26, width: 0.08, height: 0.02 }, coordinate_space: 'viewport',
      } });
      expect(JSON.stringify(targets)).not.toContain('private-date');
      expect(normalizeGatewayAnnotationSelection(targets[0].selection)).not.toBeNull();

      label.setAttribute('data-catsco-annotation-sensitive', '');
      gesture('mousedown'); gesture('mouseup'); gesture('click');
      expect(targetMessages(posted)).toHaveLength(1);
      label.removeAttribute('data-catsco-annotation-sensitive');
      field.setAttribute('data-catsco-annotation-sensitive', '');
      gesture('mousedown'); gesture('mouseup'); gesture('click');
      expect(targetMessages(posted)).toHaveLength(1);
      Object.defineProperty(frame, 'contentDocument', { value: null });
      gesture('mousedown'); gesture('mouseup'); gesture('click');
      expect(targetMessages(posted)).toHaveLength(1);
      expect(document.querySelector('.catsco-annotation-badge').textContent).toContain('这里请拖框选择');
    } finally {
      if (original) document.elementFromPoint = original;
      else delete document.elementFromPoint;
      frame.remove();
    }
  });

  it('drag resolves to region using mouseup point, without trailing click element or app action', () => {
    const { posted, button, mouse } = fixture();
    const action = vi.fn(); button.addEventListener('click', action);
    mouse('mousedown', 100, 100); mouse('mousemove', 160, 170); mouse('mouseup', 300, 350); mouse('click', 300, 350);
    const targets = targetMessages(posted);
    expect(targets).toHaveLength(1);
    expect(targets[0].selection.kind).toBe('region');
    expect(targets[0].selection.target.rect).toEqual({ x: 0.1, y: 0.1, width: 0.2, height: 0.25 });
    expect(action).not.toHaveBeenCalled();
  });

  it.each([[6, 6, 'element'], [7, 1, 'region'], [1, 7, 'region'], [7, 0, null]])('dx=%i dy=%i resolves %s; zero-area drag discarded', (dx, dy, kind) => {
    const { posted, mouse } = fixture();
    mouse('mousedown', 100, 100); mouse('mouseup', 100 + dx, 100 + dy); mouse('click', 100 + dx, 100 + dy);
    expect(targetMessages(posted)).toHaveLength(kind ? 1 : 0);
    if (kind) expect(targetMessages(posted)[0].selection.kind).toBe(kind);
  });

  it('clips region release to viewport; rapid next gesture emits once independently', () => {
    const { posted, mouse } = fixture();
    mouse('mousedown', 900, 900); mouse('mouseup', 1300, 1400); mouse('click', 1300, 1400);
    mouse('mousedown', 110, 110); mouse('mouseup', 110, 110); mouse('click', 110, 110);
    expect(targetMessages(posted).map((entry) => entry.selection.kind)).toEqual(['region', 'element']);
    expect(targetMessages(posted)[0].selection.target.rect).toEqual({ x: 0.9, y: 0.9, width: 0.1, height: 0.1 });
  });

  it('bbox-less/offscreen/sensitive element fails closed without fabricated point bbox', () => {
    const { posted, button, mouse } = fixture();
    vi.mocked(button.getBoundingClientRect).mockReturnValue({ left: 1200, top: 1200, width: 120, height: 40 });
    mouse('mousedown', 100, 100); mouse('mouseup', 100, 100); mouse('click', 100, 100);
    vi.mocked(button.getBoundingClientRect).mockReturnValue({ left: 100, top: 100, width: 0, height: 0 });
    mouse('click', 100, 100);
    button.setAttribute('data-catsco-annotation-sensitive', '');
    vi.mocked(button.getBoundingClientRect).mockReturnValue({ left: 100, top: 100, width: 120, height: 40 });
    mouse('mousedown', 100, 100); mouse('mouseup', 100, 100); mouse('click', 100, 100);
    expect(targetMessages(posted)).toHaveLength(0);
  });

  it.each(['revision', 'navigation', 'session', 'mode', 'escape'])('%s cancels pending drag and trailing click', (kind) => {
    const { sdk, posted, mouse } = fixture();
    mouse('mousedown', 110, 110); mouse('mousemove', 300, 300);
    if (kind === 'revision') sdk.setRevision('r2');
    if (kind === 'navigation') history.pushState({}, '', '/select-next');
    if (kind === 'session') connect('catsco_session_2');
    if (kind === 'mode') sendMode('off');
    if (kind === 'escape') document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    mouse('mouseup', 300, 300); mouse('click', 300, 300);
    expect(targetMessages(posted)).toHaveLength(0);
    if (kind === 'session') { sendMode('select', 'catsco_session_1'); expect(sdk.mode()).toBe('off'); }
    if (kind === 'escape') {
      expect(sdk.mode()).toBe('off');
      expect(posted.map((entry) => entry.message).find((entry) => entry.type === TYPES.mode)).toMatchObject({
        mode: 'off', session_id: 'catsco_session_1', page: { revision: 'r1' },
      });
    }
  });

  it.each(['blur', 'pointercancel', 'lostpointercapture'])('%s cancels an interrupted drag and the next gesture recovers', (type) => {
    const { posted, button, mouse } = fixture();
    mouse('mousedown', 100, 100); mouse('mousemove', 300, 300);
    (type === 'blur' ? window : button).dispatchEvent(new Event(type, { bubbles: type !== 'blur' }));
    mouse('mouseup', 300, 300); mouse('click', 300, 300);
    expect(targetMessages(posted)).toHaveLength(0);
    mouse('mousedown', 110, 110); mouse('mouseup', 110, 110); mouse('click', 110, 110);
    expect(targetMessages(posted)).toHaveLength(1);
  });

  it.each(['touch', 'mouse', 'pen'])('%s pointer drag emits once, ignores another pointer and blocks compatibility mouse events', (pointerType) => {
    const { posted, button, mouse } = fixture();
    function pointer(type, id, x, y) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
      Object.defineProperties(event, { pointerId: { value: id }, pointerType: { value: pointerType }, isPrimary: { value: id === 1 } });
      button.dispatchEvent(event);
    }
    pointer('pointerdown', 1, 100, 100);
    if (pointerType === 'mouse') mouse('mousedown', 100, 100);
    pointer('pointerdown', 2, 800, 800);
    pointer('pointermove', 2, 850, 850);
    pointer('pointerup', 2, 850, 850);
    pointer('pointermove', 1, 200, 250);
    pointer('pointerup', 1, 300, 350);
    mouse('mousedown', 300, 350); mouse('mouseup', 300, 350); mouse('click', 300, 350);
    expect(targetMessages(posted)).toHaveLength(1);
    expect(targetMessages(posted)[0].selection).toMatchObject({ kind: 'region', target: {
      rect: { x: .1, y: .1, width: .2, height: .25 },
    } });
  });

  it('an ordinary touch tap works after annotation was canceled mid-gesture', () => {
    const { button, mouse } = fixture();
    const pointer = type => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: 110, clientY: 110 });
      Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: 'touch' } });
      button.dispatchEvent(event);
    };
    pointer('pointerdown'); sendMode('off'); pointer('pointerup');
    mouse('click', 110, 110);
    const action = vi.fn(); button.addEventListener('click', action);
    pointer('pointerdown'); pointer('pointerup');
    mouse('mousedown', 110, 110); mouse('mouseup', 110, 110); mouse('click', 110, 110);
    expect(action).toHaveBeenCalledTimes(1);
    expect(document.documentElement.classList.contains('catsco-annotation-select-surface')).toBe(false);
  });

  it('new ordinary gesture after cancel/off passes through to app', () => {
    const { button, mouse } = fixture();
    mouse('mousedown', 100, 100); sendMode('off'); mouse('mouseup', 300, 300); mouse('click', 300, 300);
    const action = vi.fn(); button.addEventListener('click', action);
    mouse('mousedown', 100, 100); mouse('mouseup', 100, 100); mouse('click', 100, 100);
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('same revision keeps live gesture; detached element is discarded', () => {
    const { sdk, posted, button, mouse } = fixture();
    mouse('mousedown', 100, 100); sdk.setRevision('r1'); mouse('mouseup', 100, 100); mouse('click', 100, 100);
    expect(targetMessages(posted)).toHaveLength(1);
    mouse('mousedown', 100, 100); button.remove();
    mouse('mouseup', 100, 100, document.body); mouse('click', 100, 100, document.body);
    expect(targetMessages(posted)).toHaveLength(1);
  });
});

describe('mode handling', () => {
  it('mode off from an unknown session is ignored', () => {
    const { sdk } = createSdk();
    connect();
    sendMode('element', 'catsco_stale');
    expect(sdk.mode()).toBe('off');
  });

  it('element mode shows the badge and picks up hovered/clicked elements', () => {
    const { sdk, posted } = createSdk();
    connect();
    sendMode('element');
    expect(sdk.mode()).toBe('element');

    const button = document.createElement('button');
    button.id = 'publish';
    button.textContent = '发布';
    document.body.appendChild(button);
    const rect = { left: 100, top: 200, width: 120, height: 40 };
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(rect);

    button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

    const targets = targetMessages(posted);
    expect(targets).toHaveLength(1);
    expect(targets[0].page.path).toBe(window.location.pathname);
    expect(targets[0].selection.kind).toBe('element');
    expect(targets[0].selection.target.element_id).toBe('publish');
    expect(targets[0].selection.target.selector).toContain('#publish');
    expect(targets[0].selection.target.rect).toEqual({
      x: 0.1, y: 200 / 1000 * 1, width: 0.12, height: 0.04,
    });
  });

  it('sensitive controls are excluded from element capture', () => {
    const { sdk, posted } = createSdk();
    connect();
    sendMode('element');

    const password = document.createElement('input');
    password.setAttribute('type', 'password');
    password.id = 'pwd';
    document.body.appendChild(password);

    const apiKey = document.createElement('input');
    apiKey.name = 'api_key';
    document.body.appendChild(apiKey);

    password.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    apiKey.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

    expect(targetMessages(posted)).toHaveLength(0);
  });

  it('text mode captures selected text with affix evidence on mouseup', () => {
    const { posted } = createSdk();
    connect();
    sendMode('text');

    const paragraph = document.createElement('p');
    paragraph.id = 'text-fixture';
    const textNode = document.createTextNode('需要修改的示例文本尾部还有文字');
    paragraph.appendChild(textNode);
    document.body.appendChild(paragraph);

    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, 9); // '需要修改的示例文本'
    const mockSelection = {
      isCollapsed: false,
      rangeCount: 1,
      anchorNode: textNode,
      focusNode: textNode,
      toString: () => '需要修改的示例文本',
      getRangeAt: () => range,
      removeAllRanges: () => {},
    };
    vi.spyOn(window, 'getSelection').mockReturnValue(mockSelection);

    document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
    const targets = targetMessages(posted);
    expect(targets).toHaveLength(1);
    expect(targets[0].selection.kind).toBe('text');
    expect(targets[0].selection.target.text).toBe('需要修改的示例文本');
    expect(targets[0].selection.target.suffix).toBe('尾部还有文字');
  });

  it('text mode rejects a range that only touches a sensitive subtree at one end', () => {
    const { posted } = createSdk();
    connect();
    sendMode('text');

    // A range may start in plain text and end inside a password field; the
    // whole range must be disqualified, not just the anchor side.
    const paragraph = document.createElement('p');
    paragraph.id = 'cross-sensitive-fixture';
    const before = document.createTextNode('before ');
    const password = document.createElement('input');
    password.setAttribute('type', 'password');
    const after = document.createTextNode(' after');
    paragraph.append(before, password, after);
    document.body.appendChild(paragraph);

    const range = document.createRange();
    range.setStart(before, 0);
    range.setEnd(after, 6);

    const mockSelection = {
      isCollapsed: false,
      rangeCount: 1,
      anchorNode: before,
      focusNode: after,
      toString: () => 'before  after',
      getRangeAt: () => range,
      removeAllRanges: () => {},
    };
    vi.spyOn(window, 'getSelection').mockReturnValue(mockSelection);
    document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
    expect(targetMessages(posted)).toHaveLength(0);
  });

  it('text mode rejects ranges ending in contenteditable or marked subtrees', () => {
    const { posted } = createSdk();
    connect();
    sendMode('text');

    const paragraph = document.createElement('p');
    const plain = document.createTextNode('plain ');
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    editable.appendChild(document.createTextNode('draft text'));
    paragraph.append(plain, editable);
    document.body.appendChild(paragraph);

    const marked = document.createElement('span');
    marked.setAttribute('data-catsco-annotation-sensitive', '');
    marked.appendChild(document.createTextNode('secret'));
    const plainAfterMarked = document.createTextNode('tail');
    const markedHost = document.createElement('p');
    markedHost.append(plainAfterMarked);
    markedHost.prepend(marked);
    document.body.appendChild(markedHost);

    // end inside contenteditable
    const editableRange = document.createRange();
    editableRange.setStart(plain, 0);
    editableRange.setEnd(editable.firstChild, 5);

    // start before a marked subtree, ending after it
    const markedRange = document.createRange();
    markedRange.setStart(marked.firstChild, 0);
    markedRange.setEnd(plainAfterMarked, 4);

    // plain-to-plain range within the same paragraph is fine
    const plainRange = document.createRange();
    plainRange.setStart(plain, 0);
    plainRange.setEnd(plain, 6);

    const makeSelection = (range) => ({
      isCollapsed: false,
      rangeCount: 1,
      anchorNode: range.startContainer,
      focusNode: range.endContainer,
      toString: () => range.toString(),
      getRangeAt: () => range,
      removeAllRanges: () => {},
    });

    vi.spyOn(window, 'getSelection').mockReturnValue(makeSelection(editableRange));
    document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
    expect(targetMessages(posted)).toHaveLength(0);

    vi.spyOn(window, 'getSelection').mockReturnValue(makeSelection(markedRange));
    document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
    expect(targetMessages(posted)).toHaveLength(0);

    vi.spyOn(window, 'getSelection').mockReturnValue(makeSelection(plainRange));
    document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
    expect(targetMessages(posted)).toHaveLength(1);
  });

  it('text mode ignores collapsed selections', () => {
    const { posted } = createSdk();
    connect();
    sendMode('text');
    vi.spyOn(window, 'getSelection').mockReturnValue({ isCollapsed: true, rangeCount: 0 });
    document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
    expect(targetMessages(posted)).toHaveLength(0);
  });

  it('region mode reports normalized rect with viewport evidence', () => {
    const { sdk, posted } = createSdk();
    connect();
    sendMode('region');
    expect(sdk.mode()).toBe('region');

    document.body.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 100, bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new MouseEvent('mousemove', { button: 0, clientX: 300, clientY: 260, bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 300, clientY: 260, bubbles: true, cancelable: true }));

    const targets = targetMessages(posted);
    expect(targets).toHaveLength(1);
    expect(targets[0].selection.kind).toBe('region');
    expect(targets[0].selection.target.rect).toEqual({ x: 0.1, y: 0.1, width: 0.2, height: 0.16 });
    expect(targets[0].selection.target.coordinate_space).toBe('viewport');
    expect(targets[0].selection.target.viewport).toEqual({
      width: 1000, height: 1000, scroll_x: 0, scroll_y: 0,
    });
  });

  it('region mode ignores tiny drags', () => {
    const { posted } = createSdk();
    connect();
    sendMode('region');
    document.body.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 100, bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new MouseEvent('mousemove', { button: 0, clientX: 103, clientY: 101, bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 103, clientY: 101, bubbles: true, cancelable: true }));
    expect(targetMessages(posted)).toHaveLength(0);
  });
});

describe('multi-instance history dispatcher (P2-1)', () => {
  // Both instances live in the SAME document, so they share one window and
  // one parent channel (faithful to the real failure mode). Page messages
  // per navigation are counted on the shared bus: N live instances produce
  // N page notifications.
  function createSharedBus() {
    // Parent channel only — no auto-created instance — so live-instance
    // counts in assertions refer exactly to the instances the test makes.
    const { posted } = createParentBus();
    const instances = [];
    const createInstance = () => {
      const instance = window.CatsCoAnnotations.create({
        parentOrigin: 'https://host.catsco.example',
      });
      instances.push(instance);
      return instance;
    };
    return { posted, createInstance, instances };
  }

  function pageMessagesWithPath(posted, path) {
    return pageMessages(posted).filter((m) => m.page.path === path);
  }

  it('both instances receive navigation while alive; any dispose order keeps survivors working', () => {
    const { posted, createInstance } = createSharedBus();
    const natives = { push: history.pushState, replace: history.replaceState };
    const first = createInstance();
    const second = createInstance();
    connect('catsco_session_a');
    connect('catsco_session_b');
    history.pushState({}, '', '/multi-view');
    expect(pageMessagesWithPath(posted, '/multi-view')).toHaveLength(2);

    // Dispose the FIRST-created instance: the survivor keeps receiving
    // page notifications and the patch stays installed.
    first.dispose();
    history.pushState({}, '', '/after-first-dispose');
    expect(pageMessagesWithPath(posted, '/after-first-dispose')).toHaveLength(1);
    expect(history.pushState).not.toBe(natives.push); // still patched

    // After the LAST dispose the native methods are restored.
    second.dispose();
    history.pushState({}, '', '/after-last-dispose');
    expect(pageMessagesWithPath(posted, '/after-last-dispose')).toHaveLength(0);
    expect(history.pushState).toBe(natives.push);
    expect(history.replaceState).toBe(natives.replace);
  });

  it('reverse dispose order also keeps the survivor notified', () => {
    const { posted, createInstance } = createSharedBus();
    const natives = { push: history.pushState, replace: history.replaceState };
    const first = createInstance();
    const second = createInstance();
    connect('catsco_session_a');
    second.dispose(); // dispose the LATER instance first
    history.pushState({}, '', '/after-reverse-dispose');
    expect(pageMessagesWithPath(posted, '/after-reverse-dispose')).toHaveLength(1);

    first.dispose();
    history.pushState({}, '', '/after-all-dispose');
    expect(pageMessagesWithPath(posted, '/after-all-dispose')).toHaveLength(0);
    expect(history.pushState).toBe(natives.push);
  });

  it('re-creating after full cleanup patches history again', () => {
    const { posted, createInstance } = createSharedBus();
    const natives = { push: history.pushState };
    const first = createInstance();
    first.dispose();
    activeSdk = null;
    expect(history.pushState).toBe(natives.push);

    const again = createInstance();
    connect('catsco_session_c');
    history.pushState({}, '', '/recreated');
    expect(pageMessagesWithPath(posted, '/recreated')).toHaveLength(1);
    again.dispose();
    expect(history.pushState).toBe(natives.push);
  });
});

describe('agent point-back replies (reply.v1)', () => {
  function sendReply(payload, sessionId = 'catsco_session_1') {
    window.dispatchEvent(new MessageEvent('message', {
      origin: 'https://host.catsco.example',
      source: currentFakeParent,
      data: {
        type: TYPES.reply,
        contract_version: BRIDGE,
        session_id: sessionId,
        request_id: payload.request_id ?? 'reply-1',
        target: payload.target,
        note: payload.note,
      },
    }));
  }

  function replyAcks(posted) {
    return posted.map((p) => p.message).filter((m) => m.type === TYPES.replyAck);
  }

  it('resolves an element_id and draws a passive highlight plus note', () => {
    const { posted } = createSdk();
    connect();
    const button = document.createElement('button');
    // A unique id is required: earlier tests leave their fixtures in the
    // shared jsdom body and getElementById would resolve a stale node.
    button.id = 'reply-target-btn';
    document.body.appendChild(button);
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({ left: 40, top: 60, width: 120, height: 30 });

    sendReply({ target: { element_id: 'reply-target-btn' }, note: '改这里' });

    const box = document.querySelector('.catsco-annotation-reply');
    expect(box).not.toBeNull();
    expect(box.style.left).toBe('40px');
    expect(box.style.width).toBe('120px');
    const note = document.querySelector('.catsco-annotation-reply-note');
    expect(note?.textContent).toBe('改这里');
    const ack = replyAcks(posted).pop();
    expect(ack).toMatchObject({ resolved: true, request_id: 'reply-1' });
  });

  it('falls back to a viewport region when element anchors miss, and acks unresolved honestly', () => {
    const { posted } = createSdk();
    connect();

    sendReply({
      target: { selector: '#missing', rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 }, coordinate_space: 'viewport' },
    });
    const box = document.querySelector('.catsco-annotation-reply');
    expect(box).not.toBeNull();
    expect(box.style.left).toBe('100px'); // 0.1 × innerWidth 1000
    expect(replyAcks(posted).pop()).toMatchObject({ resolved: true });

    sendReply({ request_id: 'reply-miss', target: { selector: '#never-there' } });
    expect(replyAcks(posted).pop()).toMatchObject({ resolved: false, reason: 'target-unresolved' });
    expect(document.querySelectorAll('.catsco-annotation-reply')).toHaveLength(1);
  });

  it('repositions a live reply overlay on scroll instead of going stale', () => {
    const { posted } = createSdk();
    connect();
    const el = document.createElement('div');
    el.id = 'reply-scroll-target';
    document.body.appendChild(el);
    const rect = { left: 5, top: 5, width: 50, height: 20 };
    const spy = vi.spyOn(el, 'getBoundingClientRect').mockImplementation(() => rect);

    sendReply({ target: { element_id: 'reply-scroll-target' } });
    expect(document.querySelector('.catsco-annotation-reply').style.top).toBe('5px');

    rect.top = 105;
    document.dispatchEvent(new Event('scroll', { bubbles: false }));
    expect(document.querySelector('.catsco-annotation-reply').style.top).toBe('105px');

    // Once the target stops resolving, the overlay drops instead of
    // hovering over the wrong spot.
    spy.mockReturnValue({ left: 0, top: 0, width: 0, height: 0 });
    document.dispatchEvent(new Event('scroll', { bubbles: false }));
    expect(document.querySelector('.catsco-annotation-reply')).toBeNull();
  });

  it('ignores replies for other sessions and clears overlays on navigation', () => {
    const { posted } = createSdk();
    connect();
    const el = document.createElement('div');
    el.id = 'reply-nav-target';
    document.body.appendChild(el);
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ left: 5, top: 5, width: 50, height: 20 });

    sendReply({ target: { element_id: 'reply-nav-target' } }, 'catsco_wrong_session');
    expect(document.querySelector('.catsco-annotation-reply')).toBeNull();
    expect(replyAcks(posted)).toHaveLength(0);

    sendReply({ target: { element_id: 'reply-nav-target' } });
    expect(document.querySelector('.catsco-annotation-reply')).not.toBeNull();
    history.pushState({}, '', '/moved');
    expect(document.querySelector('.catsco-annotation-reply')).toBeNull();
  });
});

describe('selector anchor correctness', () => {
  function elementTargetOf(posted) {
    const targets = targetMessages(posted);
    return targets[targets.length - 1]?.selection.target ?? null;
  }

  function clickInElementMode(element) {
    const { posted } = createSdk();
    connect();
    sendMode('element');
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({ left: 10, top: 10, width: 100, height: 30 });
    element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    return { posted, target: elementTargetOf(posted) };
  }

  it('nth-of-type counts same-tag siblings with mixed h1/button/p brothers', () => {
    const container = document.createElement('section');
    container.id = 'mixed-siblings';
    container.innerHTML = [
      '<h1>title</h1>',
      '<button>one</button>',
      '<p>first</p>',
      '<button>two</button>',
      '<p>real target</p>',
    ].join('');
    document.body.appendChild(container);
    const element = container.querySelectorAll('p')[1];

    const { target } = clickInElementMode(element);
    expect(target.element_id ?? null).toBeNull();
    expect(target.selector).toBeTruthy();
    expect(document.querySelector(target.selector)).toBe(element);
    // The p is the 2nd p among same-tag siblings, not index 5 of all children.
    expect(target.selector).toContain('p:nth-of-type(2)');
  });

  it('a sanitized data-catsco-annotation-id that resolves to another element is not used as anchor', () => {
    const host1 = document.createElement('p');
    host1.setAttribute('data-catsco-annotation-id', 'x"y'); // sanitizes to "xy"
    host1.id = 'host1';
    const decoy = document.createElement('p');
    decoy.setAttribute('data-catsco-annotation-id', 'xy');
    decoy.id = 'decoy';
    document.body.append(decoy, host1);

    const { target } = clickInElementMode(host1);
    // The attribute anchor would match the decoy; it must be skipped.
    expect(target.selector ?? '').not.toContain('[data-catsco-annotation-id="xy"]');
    if (target.selector) {
      expect(document.querySelector(target.selector)).toBe(host1);
    }
    expect(target.element_id).toBe('x"y');
  });

  it('labels describe the element readably and carry nearby-text evidence', () => {
    const wrap = document.createElement('div');
    wrap.innerHTML = '<p>选择导出的数据范围</p><button id="export-btn">导出报表</button><a href="/help">帮助</a>';
    document.body.appendChild(wrap);
    const button = wrap.querySelector('button');

    const { posted } = clickInElementMode(button);
    const selection = targetMessages(posted).pop().selection;
    expect(selection.label).toBe('button "导出报表"');
    expect(selection.target.nearby_text).toContain('"导出报表"');
    expect(selection.target.nearby_text).toContain('[before: "选择导出的数据范围"]');
    expect(selection.target.nearby_text).toContain('[after: "帮助"]');
  });

  it('labels fall back through aria-label, placeholder, alt and ids', () => {
    const wrap = document.createElement('div');
    wrap.innerHTML = [
      '<button aria-label="关闭对话框"></button>',
      '<input id="q" placeholder="搜索报表">',
      '<img src="x.png" alt="季度图表">',
      '<h2>本月概览</h2>',
      '<div id="panel-a"></div>',
    ].join('');
    document.body.appendChild(wrap);

    // One SDK instance collects every click: createSdk() is per-instance and
    // leaked instances would keep posting into later tests' message bus.
    const { posted } = createSdk();
    connect();
    sendMode('element');
    const click = (el) => {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ left: 10, top: 10, width: 100, height: 30 });
      el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    };
    for (const el of wrap.children) click(el);

    const labels = targetMessages(posted).map((entry) => entry.selection.label);
    expect(labels).toEqual([
      'button [关闭对话框]',
      'input "搜索报表"',
      'image "季度图表"',
      'h2 "本月概览"',
      'div#panel-a',
    ]);
  });

  it('nearby_text and labels prune sensitive descendants nested inside collected nodes', () => {
    const wrap = document.createElement('div');
    wrap.innerHTML = [
      '<p>报表 <span data-catsco-annotation-sensitive>secret-token-1</span> 已生成</p>',
      '<button id="deep">导出 <span data-catsco-annotation-sensitive>hidden-part</span> 报表</button>',
      '<p>后续 <input type="password" value="s3cret"> 说明</p>',
    ].join('');
    document.body.appendChild(wrap);

    const { posted } = clickInElementMode(wrap.querySelector('#deep'));
    const selection = targetMessages(posted).pop().selection;
    // The label keeps only the non-sensitive text nodes.
    expect(selection.label).toBe('button "导出 报表"');
    // Sibling text is collected but each sensitive descendant is pruned.
    expect(selection.target.nearby_text).toContain('导出 报表');
    expect(selection.target.nearby_text).not.toContain('hidden-part');
    expect(selection.target.nearby_text).not.toContain('secret-token-1');
    expect(selection.target.nearby_text).not.toContain('s3cret');
  });

  it('omits hidden descendants and hidden neighbours from the label and context', () => {
    const wrap = document.createElement('div');
    wrap.innerHTML = [
      '<p hidden>hidden-sibling</p>',
      '<button id="visible-context">导出 <span hidden>hidden-attribute</span>',
      '<span style="display:none">hidden-display</span>',
      '<span style="visibility:hidden">hidden-visibility</span>',
      '<span style="opacity:0"><span>hidden-opacity</span></span>',
      '<span style="content-visibility:hidden">hidden-content</span>',
      '<span style="clip-path:inset(50%)">hidden-clip</span>',
      '<span style="display:inline-block;height:0;overflow-y:hidden">hidden-overflow</span>',
      '<span data-catsco-annotation-sensitive>secret-sibling</span>',
      '<span>报表</span></button>',
      '<p>导出说明<span style="display:none">hidden-neighbour-child</span></p>',
    ].join('');
    document.body.appendChild(wrap);

    const { posted } = clickInElementMode(wrap.querySelector('#visible-context'));
    const [message] = targetMessages(posted);
    expect(message.selection.label).toBe('button "导出 报表"');
    expect(message.selection.target.nearby_text).toBe('"导出 报表" [after: "导出说明"]');
    expect(JSON.stringify(message)).not.toMatch(/hidden-|secret-sibling/);
  });

  it('link labels drop the query string and fragment that may carry tokens', () => {
    const wrap = document.createElement('div');
    wrap.innerHTML = '<a id="tok-link" href="https://app.example.com/reset?token=abc123&sig=zzz#frag"></a>';
    document.body.appendChild(wrap);
    const { posted } = clickInElementMode(wrap.querySelector('#tok-link'));
    const selection = targetMessages(posted).pop().selection;
    expect(selection.label).toBe('link to https://app.example.com/reset');
    expect(selection.label).not.toContain('abc123');
    expect(selection.label).not.toContain('frag');
  });

  it('nearby_text skips sensitive siblings instead of quoting them', () => {
    const wrap = document.createElement('div');
    wrap.innerHTML = [
      '<input type="password" name="pwd" value="s3cret">',
      '<button id="mid">继续</button>',
      '<div data-catsco-annotation-sensitive>内部工号 88</div>',
    ].join('');
    document.body.appendChild(wrap);

    const { posted } = clickInElementMode(wrap.querySelector('#mid'));
    const target = targetMessages(posted).pop().selection.target;
    expect(target.nearby_text).toBe('"继续"');
    expect(target.nearby_text).not.toContain('s3cret');
    expect(target.nearby_text).not.toContain('内部工号');
  });

  it('a selector that cannot match the real element is dropped, not asserted', () => {
    // Deep chain beyond the 6-level cap inside a long hierarchy: the built
    // selector would exceed the cap/boundary and must not claim to match.
    let element = null;
    const root = document.createElement('div');
    root.id = 'deep-root';
    document.body.appendChild(root);
    let parent = root;
    for (let i = 0; i < 10; i++) {
      const next = document.createElement('div');
      next.id = `level-${i}`;
      parent.appendChild(next);
      parent = next;
      element = next;
    }
    const { target } = clickInElementMode(element);
    expect(target.element_id).toBe('level-9');
    if (target.selector) {
      expect(document.querySelector(target.selector)).toBe(element);
    }
  });
});

describe('text selection range coverage (defensive hardening)', () => {
  function mouseupWithRange(range) {
    const { posted } = createSdk();
    connect();
    sendMode('text');
    const mockSelection = {
      isCollapsed: false,
      rangeCount: 1,
      anchorNode: range.startContainer,
      focusNode: range.endContainer,
      toString: () => range.toString(),
      getRangeAt: () => range,
      removeAllRanges: () => {},
    };
    vi.spyOn(window, 'getSelection').mockReturnValue(mockSelection);
    document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
    return targetMessages(posted);
  }

  it('selectNodeContents over a container with a sensitive descendant is rejected', () => {
    const container = document.createElement('div');
    container.id = 'mixed-content-container';
    container.innerHTML = '<p>说明文本</p><input type="password">';
    document.body.appendChild(container);

    const range = document.createRange();
    range.selectNodeContents(container);
    expect(mouseupWithRange(range)).toHaveLength(0);
  });

  it('selectNodeContents over a container with a marked descendant is rejected', () => {
    const container = document.createElement('div');
    container.id = 'marked-content-container';
    container.innerHTML = '<p>说明文本</p><span data-catsco-annotation-sensitive="">内部机密</span>';
    document.body.appendChild(container);

    const range = document.createRange();
    range.selectNodeContents(container);
    expect(mouseupWithRange(range)).toHaveLength(0);
  });

  it('plain sibling-free containers still annotate', () => {
    const container = document.createElement('p');
    container.id = 'plain-container';
    container.textContent = '纯文本内容';
    document.body.appendChild(container);

    const range = document.createRange();
    range.selectNodeContents(container);
    const targets = mouseupWithRange(range);
    expect(targets).toHaveLength(1);
    expect(targets[0].selection.target.text).toBe('纯文本内容');
  });
});

describe('navigation invalidation', () => {
  it('history pushState announces the new page to the host', () => {
    const { posted } = createSdk();
    connect();
    const before = pageMessages(posted).length;
    history.pushState({}, '', '/next-view');
    const pages = pageMessages(posted);
    expect(pages.length).toBe(before + 1);
    expect(pages.at(-1).page.path).toBe('/next-view');
  });

  it('popstate/hashchange announce page changes; no session means no posts', () => {
    const { posted } = createSdk();
    connect();
    const before = pageMessages(posted).length;
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(pageMessages(posted).length).toBe(before + 1);
  });
});

describe('dispose', () => {
  it('stops answering connects and modes after dispose', () => {
    const { sdk, posted } = createSdk();
    sdk.dispose();
    connect('catsco_after_dispose');
    expect(readyMessage(posted)).toBeNull();
    sendMode('element', 'catsco_after_dispose');
    expect(sdk.mode()).toBe('off');
  });

  it('regular clicks pass through when annotation mode is off', () => {
    const { posted } = createSdk();
    connect();
    // mode stays 'off'
    const button = document.createElement('button');
    document.body.appendChild(button);
    const handler = vi.fn();
    button.addEventListener('click', handler);
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(handler).toHaveBeenCalledTimes(1);
    expect(targetMessages(posted)).toHaveLength(0);
  });
});

describe('viewport-rect intersection (review round 2 P2-3 probe scenarios)', () => {
  function clickElement(element, rect) {
    const { posted } = createSdk();
    connect('catsco_session_r2');
    sendMode('element', 'catsco_session_r2');
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(rect);
    element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    return targetMessages(posted);
  }

  function normalizedWithHost(selection) {
    return normalizeGatewayAnnotationSelection(selection);
  }

  it('a partially visible element click yields the intersection rect the host accepts', () => {
    // Probe scenario: 1000×1000 viewport, rect left=900, top=950,
    // width=200, height=100 (bottom/right run past the viewport).
    const button = document.createElement('button');
    button.id = 'target';
    document.body.appendChild(button);
    const targets = clickElement(button, { left: 900, top: 950, width: 200, height: 100 });
    expect(targets).toHaveLength(1);
    expect(targets[0].selection.target.rect).toEqual({ x: 0.9, y: 0.95, width: 0.1, height: 0.05 });
    expect(normalizedWithHost(targets[0].selection)).not.toBeNull();
  });

  it('an element fully outside the viewport keeps its anchor and omits the rect', () => {
    const button = document.createElement('button');
    button.id = 'offscreen';
    document.body.appendChild(button);
    const targets = clickElement(button, { left: 1200, top: 1400, width: 200, height: 100 });
    expect(targets).toHaveLength(1);
    expect(targets[0].selection.target.element_id).toBe('offscreen');
    expect(targets[0].selection.target.rect).toBeUndefined();
    expect(normalizedWithHost(targets[0].selection)).not.toBeNull();
  });

  it('an element larger than the viewport is clipped to the visible area', () => {
    const section = document.createElement('section');
    section.id = 'big';
    document.body.appendChild(section);
    const targets = clickElement(section, { left: -500, top: -500, width: 2000, height: 2000 });
    expect(targets[0].selection.target.rect).toEqual({ x: 0, y: 0, width: 1, height: 1 });
    expect(normalizedWithHost(targets[0].selection)).not.toBeNull();
  });

  it('a partially visible text range keeps its anchors and a clipped rect', () => {
    const { posted } = createSdk();
    connect('catsco_session_r2');
    sendMode('text', 'catsco_session_r2');

    const paragraph = document.createElement('p');
    const textNode = document.createTextNode('部分可见的示例选择文本');
    paragraph.appendChild(textNode);
    document.body.appendChild(paragraph);

    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, 11);
    Object.defineProperty(range, 'getBoundingClientRect', { configurable: true, value: () => ({ left: 900, top: 980, width: 300, height: 40, right: 1200, bottom: 1020 }) });
    const mockSelection = {
      isCollapsed: false,
      rangeCount: 1,
      anchorNode: textNode,
      focusNode: textNode,
      toString: () => '部分可见的示例选择文本',
      getRangeAt: () => range,
      removeAllRanges: () => {},
    };
    vi.spyOn(window, 'getSelection').mockReturnValue(mockSelection);
    document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));

    const targets = targetMessages(posted);
    expect(targets).toHaveLength(1);
    expect(targets[0].selection.target.text).toBe('部分可见的示例选择文本');
    expect(targets[0].selection.target.rect).toEqual({ x: 0.9, y: 0.98, width: 0.1, height: 0.02 });
    expect(normalizedWithHost(targets[0].selection)).not.toBeNull();
  });

  it('a fully offscreen text range omits auxiliary rect but keeps the text anchor', () => {
    const { posted } = createSdk();
    connect('catsco_session_r2');
    sendMode('text', 'catsco_session_r2');

    const paragraph = document.createElement('p');
    const textNode = document.createTextNode('屏幕外的文本选择');
    paragraph.appendChild(textNode);
    document.body.appendChild(paragraph);

    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, 8);
    Object.defineProperty(range, 'getBoundingClientRect', { configurable: true, value: () => ({ left: 1500, top: 1800, width: 200, height: 40, right: 1700, bottom: 1840 }) });
    const mockSelection = {
      isCollapsed: false,
      rangeCount: 1,
      anchorNode: textNode,
      focusNode: textNode,
      toString: () => '屏幕外的文本选择',
      getRangeAt: () => range,
      removeAllRanges: () => {},
    };
    vi.spyOn(window, 'getSelection').mockReturnValue(mockSelection);
    document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));

    const targets = targetMessages(posted);
    expect(targets).toHaveLength(1);
    expect(targets[0].selection.target.text).toBe('屏幕外的文本选择');
    expect(targets[0].selection.target.rect).toBeUndefined();
    expect(normalizedWithHost(targets[0].selection)).not.toBeNull();
  });

  it('negative-coordinate, partial and fully-offscreen element rect matrix', () => {
    const cases = [
      // [getBoundingClientRect, expected target rect or null (anchor only)]
      [{ left: -200, top: -300, width: 500, height: 600 }, { x: 0, y: 0, width: 0.3, height: 0.3 }],
      [{ left: 900, top: 950, width: 200, height: 100 }, { x: 0.9, y: 0.95, width: 0.1, height: 0.05 }],
      [{ left: 1200, top: 1400, width: 200, height: 100 }, null],
      [{ left: -100000, top: 500, width: 200000, height: 100 }, { x: 0, y: 0.5, width: 1, height: 0.1 }],
    ];
    const { posted } = createSdk();
    connect('catsco_session_r2');
    sendMode('element', 'catsco_session_r2');
    for (const [rect, expected] of cases) {
      const button = document.createElement('button');
      button.id = `rect-case-${Math.random().toString(36).slice(2, 8)}`;
      document.body.appendChild(button);
      vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(rect);
      button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      const target = targetMessages(posted).at(-1)?.selection?.target;
      if (expected === null) {
        expect(target.rect ?? null).toBeNull();
        expect(target.element_id ?? target.selector).toBeTruthy();
      } else {
        expect(target.rect).toEqual(expected);
      }
      expect(normalizeGatewayAnnotationSelection(targetMessages(posted).at(-1).selection)).not.toBeNull();
      button.remove();
    }
    expect(targetMessages(posted)).toHaveLength(cases.length); // exactly one target per case
  });

});


describe('R3: tab free text + setRevision document invalidation', () => {
  it('a text selection containing a tab is captured and accepted by the host normalizer', () => {
    const { posted } = createSdk();
    connect();
    sendMode('text');

    const paragraph = document.createElement('p');
    const textNode = document.createTextNode('before\tafter');
    paragraph.appendChild(textNode);
    document.body.appendChild(paragraph);
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    vi.spyOn(window, 'getSelection').mockReturnValue({
      isCollapsed: false,
      rangeCount: 1,
      anchorNode: textNode,
      focusNode: textNode,
      toString: () => range.toString(),
      getRangeAt: () => range,
      removeAllRanges: () => {},
    });
    document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));

    const targets = targetMessages(posted);
    expect(targets).toHaveLength(1);
    expect(targets[0].selection.target.text).toContain('\t');
    expect(normalizeGatewayAnnotationSelection(targets[0].selection)).not.toBeNull();
  });

  it('setRevision during a region drag cancels the old-revision drag (no r2-stamped stale target)', () => {
    const { sdk, posted } = createSdk({ revision: 'r1' });
    connect();
    sendMode('region');
    document.body.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 100, bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new MouseEvent('mousemove', { clientX: 300, clientY: 300, bubbles: true, cancelable: true }));
    sdk.setRevision('r2');
    document.body.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 300, clientY: 300, bubbles: true, cancelable: true }));
    expect(targetMessages(posted)).toHaveLength(0);
  });

  it('a fresh region selection after the revision change reports the new revision', () => {
    const { sdk, posted } = createSdk({ revision: 'r1' });
    connect();
    sendMode('region');
    sdk.setRevision('r2');
    document.body.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 100, bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new MouseEvent('mousemove', { clientX: 300, clientY: 300, bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 300, clientY: 300, bubbles: true, cancelable: true }));
    const targets = targetMessages(posted);
    expect(targets).toHaveLength(1);
    expect(targets[0].page.revision).toBe('r2');
    expect(targets[0].selection.target.rect).toEqual({ x: 0.1, y: 0.1, width: 0.2, height: 0.2 });
  });

  it('host <-> SDK loop: stale drag across setRevision is dropped; new r2 selection accepted with matching page', () => {
    const origin = 'https://app.catsco.example';
    const fakeParent = { postMessage: vi.fn() };
    Object.defineProperty(window, 'parent', { configurable: true, get: () => fakeParent });
    currentFakeParent = fakeParent;
    const sdk = window.CatsCoAnnotations.create({ parentOrigin: origin, revision: 'r1' });
    activeSdk = sdk;

    const captured = [];
    // The host's frame postMessage replays into this window as a message
    // event (jsdom cannot deliver cross-window); SDK posts flow back into
    // the host bridge with matching source/origin.
    const frameWindow = { postMessage: vi.fn((message) => {
      window.dispatchEvent(new MessageEvent('message', { origin, source: fakeParent, data: message }));
    }) };
    const host = createGatewayAnnotationHost({
      getBinding: () => ({ frame: { contentWindow: frameWindow }, url: origin, agentUid: 9, appId: 'board' }),
      onSelection: (selection, page) => captured.push({ selection, page }),
      onReady: () => {},
      onPageChange: () => {},
      onUnavailable: () => {},
    });
    fakeParent.postMessage.mockImplementation((message) => {
      host.handleWindowMessage({ data: message, origin, source: frameWindow });
    });

    expect(host.connect()).toBe(true);
    expect(host.setMode('region')).toBe(true);

    // Old-revision drag: start, move, revision bump, release -> dropped.
    document.body.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 100, bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new MouseEvent('mousemove', { clientX: 300, clientY: 300, bubbles: true, cancelable: true }));
    sdk.setRevision('r2');
    expect(host.page.revision).toBe('r2');
    document.body.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 300, clientY: 300, bubbles: true, cancelable: true }));
    expect(captured).toHaveLength(0);

    // Fresh r2 drag: accepted end-to-end with matching page certificate.
    document.body.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 100, bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new MouseEvent('mousemove', { clientX: 300, clientY: 300, bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 300, clientY: 300, bubbles: true, cancelable: true }));
    expect(captured).toHaveLength(1);
    expect(captured[0].selection.target.rect).toEqual({ x: 0.1, y: 0.1, width: 0.2, height: 0.2 });
    expect(captured[0].page.revision).toBe('r2');
    expect(host.page).toEqual({ path: window.location.pathname, revision: 'r2' });
    host.dispose();
  });
});


describe('R4: region release geometry', () => {
  it('the committed region uses the mouseup release point, not the last mousemove', () => {
    const { posted } = createSdk({ revision: 'r1' });
    connect();
    sendMode('region');
    document.body.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 100, bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new MouseEvent('mousemove', { clientX: 200, clientY: 200, bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 300, clientY: 300, bubbles: true, cancelable: true }));
    const targets = targetMessages(posted);
    expect(targets).toHaveLength(1);
    expect(targets[0].selection.target.rect).toEqual({ x: 0.1, y: 0.1, width: 0.2, height: 0.2 });
  });

  it('a mouseup without prior mousemove is rejected as below the minimum size', () => {
    const { posted } = createSdk({ revision: 'r1' });
    connect();
    sendMode('region');
    document.body.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 100, bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 103, clientY: 102, bubbles: true, cancelable: true }));
    expect(targetMessages(posted)).toHaveLength(0);
  });

  it('release coordinates outside the viewport are clamped before the rect', () => {
    const { posted } = createSdk({ revision: 'r1' });
    connect();
    sendMode('region');
    document.body.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 100, bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 1500, clientY: -50, bubbles: true, cancelable: true }));
    const targets = targetMessages(posted);
    expect(targets).toHaveLength(1);
    expect(targets[0].selection.target.rect).toEqual({ x: 0.1, y: 0, width: 0.9, height: 0.1 });
  });

  it('navigation and revision no-op keep functioning after one of two instances disposed', () => {
    const { posted } = createParentBus();
    const a = window.CatsCoAnnotations.create({ parentOrigin: 'https://host.catsco.example', revision: 'r1' });
    const b = window.CatsCoAnnotations.create({ parentOrigin: 'https://host.catsco.example', revision: 'r1' });
    activeSdk = b;
    connect();
    a.dispose();
    sendMode('region');
    document.body.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 100, bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new MouseEvent('mousemove', { clientX: 300, clientY: 300, bubbles: true, cancelable: true }));
    b.setRevision('r1'); // page unchanged: drag must survive
    document.body.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 300, clientY: 300, bubbles: true, cancelable: true }));
    expect(targetMessages(posted)).toHaveLength(1);
    history.pushState({}, '', '/r4-next');
    expect(pageMessages(posted).at(-1).page.path).toBe('/r4-next');
  });
});

describe('host <-> SDK interoperability (frozen bridge protocol)', () => {
  it('connect -> ready -> mode -> element target round trip carries exact origin and session', () => {
    // Host side: real host bridge pointed at this jsdom window's fake frame.
    const callbacks = { onReady: vi.fn(), onSelection: vi.fn(), onPageChange: vi.fn(), onUnavailable: vi.fn() };
    // Shared origin for both sides of the bridge; the SDK posts with this
    // pinned origin and the host validates the binding URL against it.
    const origin = 'https://app.catsco.example';
    const fakeParent = { postMessage: vi.fn() };
    Object.defineProperty(window, 'parent', { configurable: true, get: () => fakeParent });
    currentFakeParent = fakeParent;
    const sdk = window.CatsCoAnnotations.create({ parentOrigin: origin });
    activeSdk = sdk;

    // In a real browser the host posts to frame.contentWindow.postMessage
    // and the iframe window receives it as a message event; jsdom can't do
    // cross-window delivery, so replay host posts into this window and
    // SDK posts back into the host bridge with matching source/origin.
    const stubFrameWindow = { postMessage: vi.fn((message) => {
      window.dispatchEvent(new MessageEvent('message', {
        origin,
        source: fakeParent,
        data: message,
      }));
    }) };
    const host = createGatewayAnnotationHost({
      getBinding: () => ({
        frame: { contentWindow: stubFrameWindow },
        url: `${origin}/app/`,
        agentUid: 101,
        appId: 'board',
      }),
      ...callbacks,
    });
    fakeParent.postMessage.mockImplementation((message) => {
      host.handleWindowMessage({ data: message, origin, source: stubFrameWindow });
    });

    expect(host.connect()).toBe(true);
    expect(callbacks.onReady).toHaveBeenCalledTimes(1);
    expect(callbacks.onReady).toHaveBeenCalledWith({
      capabilities: ['element', 'text', 'region'],
      page: { path: window.location.pathname },
    });

    // Host switches to element mode; the SDK applies it.
    expect(host.setMode('element')).toBe(true);
    const element = document.createElement('button');
    element.id = 'publish';
    document.body.appendChild(element);
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({ left: 10, top: 10, width: 100, height: 30 });
    element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

    expect(callbacks.onSelection).toHaveBeenCalledTimes(1);
    const [selection, page] = callbacks.onSelection.mock.calls[0];
    expect(selection.kind).toBe('element');
    expect(selection.target.element_id).toBe('publish');
    expect(selection.target.rect).toEqual({ x: 0.01, y: 0.01, width: 0.1, height: 0.03 });
    expect(page.path).toBe(window.location.pathname);
    expect(callbacks.onUnavailable).not.toHaveBeenCalled();

    host.dispose();
  });

  it('changed revision clears a real DOM text selection from previous document',()=>{
    const {sdk,posted}=createSdk({revision:'r1'});connect();sendMode('text');
    const p=document.createElement('p');p.textContent='old-r1-selected-text';document.body.appendChild(p);
    const range=document.createRange();range.selectNodeContents(p);
    const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
    expect(selection.toString()).toBe('old-r1-selected-text');
    sdk.setRevision('r2');
    document.body.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
    expect(targetMessages(posted)).toHaveLength(0);
  });
});


describe('R3B real Selection host round trip',()=>{
  it('old r1 Selection must not be delivered as r2, fresh r2 selection still works',()=>{
    const origin='https://app.catsco.example';
    const parent={postMessage:vi.fn()};Object.defineProperty(window,'parent',{configurable:true,get:()=>parent});
    const sdk=window.CatsCoAnnotations.create({parentOrigin:origin,revision:'r1'});activeSdk=sdk;
    const receiver={postMessage(message,targetOrigin){expect(targetOrigin).toBe(origin);window.dispatchEvent(new MessageEvent('message',{origin,source:parent,data:message}));}};
    const frame={contentWindow:receiver};const captured=[];
    const host=createGatewayAnnotationHost({getBinding:()=>({frame,url:origin,agentUid:9,appId:'board'}),onSelection:(selection,page)=>captured.push({selection,page})});
    parent.postMessage.mockImplementation((message,targetOrigin)=>{expect(targetOrigin).toBe(origin);host.handleWindowMessage({origin,source:receiver,data:message});});
    expect(host.connect()).toBe(true);expect(host.setMode('text')).toBe(true);
    const p=document.createElement('p');p.textContent='old-r1-selected-text';document.body.appendChild(p);
    const range=document.createRange();range.selectNodeContents(p);
    const sel=window.getSelection();sel.removeAllRanges();sel.addRange(range);
    expect(sel.toString()).toBe('old-r1-selected-text');
    sdk.setRevision('r2');expect(host.page.revision).toBe('r2');
    document.body.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
    const stale=captured.slice();
    expect(sel.rangeCount).toBe(0); // emitText clears selection AFTER delivery
    const next=document.createElement('p');next.textContent='fresh-r2-text';document.body.appendChild(next);
    const fresh=document.createRange();fresh.selectNodeContents(next);sel.addRange(fresh);
    document.body.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
    expect(captured.at(-1).selection.target.text).toBe('fresh-r2-text');
    expect(captured.at(-1).page).toEqual(host.page);expect(captured.at(-1).page.revision).toBe('r2');
    host.dispose();sel.removeAllRanges();p.remove();next.remove();
    expect(stale).toHaveLength(0);
  });
});


describe('compose channel (SDK side)', () => {
  function createComposeSdk(acks) {
    const { fakeParent, posted } = createParentBus();
    const sdk = window.CatsCoAnnotations.create({
      parentOrigin: 'https://host.catsco.example',
      revision: 'r1',
      onComposeAck: (result) => acks.push(result),
    });
    activeSdk = sdk;
    return { sdk, posted, fakeParent };
  }

  const composeMessages = (posted) => posted.map((p) => p.message).filter((m) => m.type === TYPES.compose);

  function sendComposeAck(requestId, overrides = {}) {
    window.dispatchEvent(new MessageEvent('message', {
      origin: 'https://host.catsco.example',
      source: currentFakeParent,
      data: {
        type: TYPES.composeAck,
        contract_version: BRIDGE,
        session_id: 'catsco_session_1',
        request_id: requestId,
        accepted: true,
        reason: '',
        ...overrides,
      },
    }));
  }

  it('exposes proposeCompose on the instance and the two type names', () => {
    const { sdk } = createComposeSdk([]);
    expect(typeof sdk.proposeCompose).toBe('function');
    expect(TYPES.compose).toBe('catsco.artifact.compose.v1');
    expect(TYPES.composeAck).toBe('catsco.artifact.compose.ack.v1');
  });

  it('reaches the live instance through instance() once the host bootstraps it', () => {
    // This is the only path an application has: the gateway creates the
    // instance itself, so the application never calls create() and cannot
    // guess the host origin either (host and application are cross-origin).
    const { sdk } = createComposeSdk([]);
    connect();

    const reached = window.CatsCoAnnotations.instance();
    expect(reached).not.toBeNull();
    expect(reached).toBe(sdk);
    expect(typeof reached.proposeCompose).toBe('function');
  });

  it('returns null from instance() when no instance is live', () => {
    expect(window.CatsCoAnnotations.instance()).toBeNull();
  });

  it('refuses to pick a side when several instances are live', () => {
    // Multi-instance documents are supported; with more than one live instance
    // there is no unambiguous answer, so instance() declines instead of
    // guessing which one the caller meant.
    const first = createComposeSdk([]);
    const second = createComposeSdk([]);
    expect(window.CatsCoAnnotations.instance()).toBeNull();
    first.sdk.dispose();
    second.sdk.dispose();
  });

  it('returns null from instance() after dispose', () => {
    const { sdk } = createComposeSdk([]);
    connect();
    expect(window.CatsCoAnnotations.instance()).toBe(sdk);
    sdk.dispose();
    expect(window.CatsCoAnnotations.instance()).toBeNull();
  });

  it('lets the application register the ack handler on the bootstrapped instance', () => {
    // A bootstrapped instance is created without config, so onComposeAck has to
    // be settable afterwards or the application would never see the outcome.
    const { sdk, posted } = createComposeSdk([]);
    connect();

    const seen = [];
    sdk.onComposeAck((result) => seen.push(result));
    sdk.proposeCompose({ text: 'hello' });
    const { request_id: requestId } = composeMessages(posted)[0];
    sendComposeAck(requestId, { accepted: true, reason: '' });

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ accepted: true });
  });

  it('lets the ack handler be cleared with a non-function', () => {
    const { sdk, posted } = createComposeSdk([]);
    connect();

    const seen = [];
    sdk.onComposeAck((result) => seen.push(result));
    sdk.onComposeAck(null);
    sdk.proposeCompose({ text: 'hello' });
    const { request_id: requestId } = composeMessages(posted)[0];
    expect(() => sendComposeAck(requestId, { accepted: true })).not.toThrow();
    expect(seen).toHaveLength(0);
  });

  it('posts the text verbatim under the bridge contract with the live session', () => {
    const { sdk, posted } = createComposeSdk([]);
    connect();

    const text = '  \u5e2e\u6211\u6539\u6210\u5ba2\u6237\u7248  \n\u7b2c\u4e8c\u884c  ';
    expect(sdk.proposeCompose({ text })).toBe(true);

    const [message] = composeMessages(posted);
    expect(message).toBeDefined();
    expect(message.text).toBe(text);            // verbatim: not trimmed
    expect(message.session_id).toBe('catsco_session_1');
    expect(message.contract_version).toBe(BRIDGE);
    expect(typeof message.request_id).toBe('string');
    expect(message.request_id.length).toBeGreaterThan(0);
  });

  it('accepts a bare string as the payload', () => {
    const { sdk, posted } = createComposeSdk([]);
    connect();

    expect(sdk.proposeCompose('\u76f4\u63a5\u4f20\u5b57\u7b26\u4e32')).toBe(true);
    expect(composeMessages(posted)[0].text).toBe('\u76f4\u63a5\u4f20\u5b57\u7b26\u4e32');
  });

  it('has no self-imposed length cap: long text is still handed to the host', () => {
    const { sdk, posted } = createComposeSdk([]);
    connect();

    const long = 'x'.repeat(70000);
    expect(sdk.proposeCompose({ text: long })).toBe(true);
    expect(composeMessages(posted)[0].text).toBe(long);
  });

  it('refuses empty or whitespace-only text locally and posts nothing', () => {
    const { sdk, posted } = createComposeSdk([]);
    connect();

    expect(sdk.proposeCompose({ text: '' })).toBe(false);
    expect(sdk.proposeCompose({ text: '   \n ' })).toBe(false);
    expect(sdk.proposeCompose('   ')).toBe(false);
    expect(sdk.proposeCompose({})).toBe(false);
    expect(sdk.proposeCompose({ text: 7 })).toBe(false);
    expect(composeMessages(posted)).toHaveLength(0);
  });

  it('refuses to propose before the host established a session', () => {
    const { sdk, posted } = createComposeSdk([]);
    expect(sdk.proposeCompose({ text: 'too early' })).toBe(false);
    expect(composeMessages(posted)).toHaveLength(0);
  });

  it('delivers the ack for its own request to onComposeAck', () => {
    const acks = [];
    const { sdk, posted } = createComposeSdk(acks);
    connect();

    sdk.proposeCompose({ text: 'hello' });
    const { request_id: requestId } = composeMessages(posted)[0];
    sendComposeAck(requestId, { accepted: true, reason: '' });

    expect(acks).toHaveLength(1);
    expect(acks[0]).toMatchObject({ accepted: true, reason: '' });
  });

  it('reports a refusal with its reason', () => {
    const acks = [];
    const { sdk, posted } = createComposeSdk(acks);
    connect();

    sdk.proposeCompose({ text: 'hello' });
    const { request_id: requestId } = composeMessages(posted)[0];
    sendComposeAck(requestId, { accepted: false, reason: 'agent_forbidden' });

    expect(acks).toHaveLength(1);
    expect(acks[0]).toMatchObject({ accepted: false, reason: 'agent_forbidden' });
  });

  it('never surfaces a conversation id to the application', () => {
    const acks = [];
    const { sdk, posted } = createComposeSdk(acks);
    connect();

    sdk.proposeCompose({ text: 'hello' });
    const { request_id: requestId } = composeMessages(posted)[0];
    sendComposeAck(requestId, { accepted: true, topic_id: 'p2p_1_365' });

    expect(acks).toHaveLength(1);
    expect(acks[0]).not.toHaveProperty('topicId');
    expect(Object.keys(acks[0])).not.toContain('topicId');
    expect(JSON.stringify(acks[0])).not.toContain('p2p_1_365');
  });

  it('ignores an ack for a request it never made', () => {
    const acks = [];
    const { sdk } = createComposeSdk(acks);
    connect();

    sdk.proposeCompose({ text: 'hello' });
    sendComposeAck('cc_not_mine', { accepted: true });
    expect(acks).toHaveLength(0);
  });

  it('ignores an ack carrying the wrong contract version', () => {
    const acks = [];
    const { sdk, posted } = createComposeSdk(acks);
    connect();

    sdk.proposeCompose({ text: 'hello' });
    const { request_id: requestId } = composeMessages(posted)[0];
    sendComposeAck(requestId, { contract_version: 'catsco.something.else.v1' });
    expect(acks).toHaveLength(0);
  });

  it('ignores an ack from a foreign origin', () => {
    const acks = [];
    const { sdk, posted } = createComposeSdk(acks);
    connect();

    sdk.proposeCompose({ text: 'hello' });
    const { request_id: requestId } = composeMessages(posted)[0];
    window.dispatchEvent(new MessageEvent('message', {
      origin: 'https://evil.example.com',
      source: currentFakeParent,
      data: {
        type: TYPES.composeAck,
        contract_version: BRIDGE,
        session_id: 'catsco_session_1',
        request_id: requestId,
        accepted: true,
        reason: '',
      },
    }));
    expect(acks).toHaveLength(0);
  });

  it('consumes a compose ack only once', () => {
    const acks = [];
    const { sdk, posted } = createComposeSdk(acks);
    connect();

    sdk.proposeCompose({ text: 'hello' });
    const { request_id: requestId } = composeMessages(posted)[0];
    sendComposeAck(requestId, { accepted: true });
    sendComposeAck(requestId, { accepted: true });
    expect(acks).toHaveLength(1);
  });

  it('tolerates a missing onComposeAck callback', () => {
    const { sdk, posted } = createComposeSdk([]);
    connect();
    sdk.proposeCompose({ text: 'hello' });
    const { request_id: requestId } = composeMessages(posted)[0];
    expect(() => sendComposeAck(requestId, { accepted: true })).not.toThrow();
  });

  it('drops compose bookkeeping on dispose: a late ack is never delivered', () => {
    const acks = [];
    const { sdk, posted } = createComposeSdk(acks);
    connect();

    expect(sdk.proposeCompose({ text: 'hello' })).toBe(true);
    const { request_id: requestId } = composeMessages(posted)[0];
    sdk.dispose();

    // The instance stopped listening, so the pending request must not resolve
    // and must not be kept around.
    sendComposeAck(requestId, { accepted: true });
    expect(acks).toHaveLength(0);
    expect(sdk.proposeCompose({ text: 'after dispose' })).toBe(false);
  });

  it('does not disturb the annotation handshake', () => {
    const { sdk, posted } = createComposeSdk([]);
    connect();
    const ready = readyMessage(posted);
    expect(ready).not.toBeNull();
    expect(ready.capabilities).toEqual(['element', 'text', 'region']);
    sdk.proposeCompose({ text: 'hello' });
    expect(targetMessages(posted)).toHaveLength(0);
  });
});
