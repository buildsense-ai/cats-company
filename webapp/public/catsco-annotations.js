/*
 * CatsCo gateway annotation SDK.
 *
 * Gateway injects a same-origin external script (no inline config/secrets):
 *   <script src="/_catsco/runtime/annotations-v1.js"
 *     data-catsco-parent-origins='["https://app.catsco.cc"]'></script>
 * It waits for the first allowlisted window.parent connect. Advanced apps
 * may still call create({ parentOrigin, revision, getElementId }); injected
 * automatic/explicit use shares one instance. Plain manual use stays compatible.
 *
 * The SDK never talks to the network, never reads input values, and never
 * sends chat messages. It only reports what the user explicitly selected
 * (element / text / region) to the host over exact-origin postMessage, and
 * renders selection affordances while an explicit annotation mode is on.
 */
(function initCatsCoAnnotations() {
  'use strict';

  var runtimeScript = document.currentScript;
  var originsAttribute = runtimeScript && runtimeScript.getAttribute('data-catsco-parent-origins');
  // Repeated head/body injection must not install another module/dispatcher.
  if (window.CatsCoAnnotations && window.CatsCoAnnotations.runtimeVersion === 'annotations-v1') {
    window.CatsCoAnnotations.bootstrapAttribute(originsAttribute);
    return;
  }

  var BRIDGE_CONTRACT = 'catsco.gateway-annotation-bridge.v1';
  var TYPE_CONNECT = 'catsco.gateway.annotation.connect.v1';
  var TYPE_READY = 'catsco.gateway.annotation.ready.v1';
  var TYPE_MODE = 'catsco.gateway.annotation.mode.v1';
  var TYPE_TARGET = 'catsco.gateway.annotation.target.v1';
  var TYPE_PAGE = 'catsco.gateway.annotation.page.v1';
  var TYPE_SCREENSHOT_REQUEST = 'catsco.gateway.annotation.screenshot.request.v1';
  var TYPE_SCREENSHOT_RESULT = 'catsco.gateway.annotation.screenshot.result.v1';
  var TYPE_SCREENSHOT_CANCEL = 'catsco.gateway.annotation.screenshot.cancel.v1';
  var TYPE_COMPOSE = 'catsco.artifact.compose.v1';
  var TYPE_COMPOSE_ACK = 'catsco.artifact.compose.ack.v1';
  var TYPE_REPLY = 'catsco.gateway.annotation.reply.v1';
  var TYPE_REPLY_ACK = 'catsco.gateway.annotation.reply-ack.v1';
  var COMPOSE_CONTRACT = BRIDGE_CONTRACT;  // envelope must satisfy the host's session check

  var MAX_REPLIES = 4;
  var REPLY_TTL_MS = 30000;

  var CAPABILITIES = ['element', 'text', 'region'];
  var MAX_ID_CHARS = 128;
  var MAX_LABEL_CHARS = 256;
  var MAX_NEARBY_CHARS = 256;
  var MAX_TEXT_CHARS = 2000;
  var MAX_AFFIX_CHARS = 256;
  var MAX_SELECTOR_CHARS = 512;
  var MAX_PATH_CHARS = 1024;
  var CONTROL_FORBIDDEN = /[\u0000-\u001f\u007f]/;
  var SENSITIVE_NAME = /pass(word|wd)?|pwd|token|secret|credential|api[-_]?key|auth|card|cvv|cvc|otp|captcha/i;
  var SENSITIVE_INPUT_TYPES = {
    password: true, hidden: true, email: true, tel: true, number: true,
    search: true, file: true, month: true, week: true, time: true,
    date: true, 'datetime-local': true,
  };
  var MIN_REGION_PX = 6; // a drag shorter than this is a click, not a region

  function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value)
      && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
  }

  function boundedText(value, max) {
    if (typeof value !== 'string') return '';
    var text = value.length > max ? value.slice(0, max) : value;
    return CONTROL_FORBIDDEN.test(text.replace(/[\r\n\t]/g, '')) ? '' : text;
  }

  function safeId(value) {
    var id = typeof value === 'string' ? value.slice(0, MAX_ID_CHARS) : '';
    return id && !CONTROL_FORBIDDEN.test(id) ? id : null;
  }

  function exactOrigin(value) {
    if (typeof value !== 'string' || !value || value.length > 2048) return null;
    try {
      var url = new URL(value);
      return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value ? value : null;
    } catch (error) {
      return null;
    }
  }

  function handshakeId(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_CHARS
      && !CONTROL_FORBIDDEN.test(value) ? value : null;
  }

  function validConnect(payload) {
    return isPlainObject(payload) && payload.contract_version === BRIDGE_CONTRACT
      && payload.type === TYPE_CONNECT && handshakeId(payload.session_id) && handshakeId(payload.request_id);
  }

  var liveInstances = new Map();
  var automaticOrigins = null; // immutable once configured; never infer from the frame URL/referrer
  var singleton = null;
  var bootstrapListening = false;
  var bootstrapStopped = false; // dispose is permanent until an explicit create (or new document)

  function stopBootstrap() {
    window.removeEventListener('message', onBootstrapConnect);
    bootstrapListening = false;
  }

  function onBootstrapConnect(event) {
    if (!automaticOrigins || window.parent === window || event.source !== window.parent
      || automaticOrigins.indexOf(event.origin) < 0 || !validConnect(event.data)) return;
    var instance = createConfigured({ parentOrigin: event.origin });
    if (instance) {
      // The new listener was not present at the start of this dispatch. Do
      // not swallow the host's only connect or depend on a second retry.
      liveInstances.get(instance).onMessage(event);
    }
  }

  function bootstrapAttribute(attribute) {
    if (typeof attribute !== 'string' || attribute.length > 16384) return false;
    var origins;
    try { origins = JSON.parse(attribute); } catch (error) { return false; }
    if (!Array.isArray(origins) || !origins.length || origins.length > 32
      || origins.some(function (origin) { return !exactOrigin(origin); })) return false;
    origins = Array.from(new Set(origins)).sort();
    if (automaticOrigins && JSON.stringify(origins) !== JSON.stringify(automaticOrigins)) return false;
    if (!automaticOrigins) {
      // A manually installed instance wins over a later gateway script.
      // Ambiguous pre-existing instances cannot safely become a singleton.
      if (liveInstances.size > 1) return false;
      if (liveInstances.size === 1) {
        var entry = Array.from(liveInstances.entries())[0];
        if (origins.indexOf(entry[1].parentOrigin) < 0) return false;
        singleton = entry[0];
      }
      automaticOrigins = origins;
    }
    if (!singleton && !bootstrapListening && !bootstrapStopped && window.parent !== window) {
      window.addEventListener('message', onBootstrapConnect);
      bootstrapListening = true;
    }
    return true;
  }

  function createConfigured(config) {
    if (!isPlainObject(config) || !exactOrigin(config.parentOrigin)) return null;
    if (automaticOrigins) {
      if (automaticOrigins.indexOf(config.parentOrigin) < 0) return null;
      if (singleton) {
        var controller = liveInstances.get(singleton);
        if (controller.parentOrigin !== config.parentOrigin) return null;
        controller.configure(config);
        return singleton;
      }
      stopBootstrap();
      singleton = createInstance(config);
      return singleton;
    }
    return createInstance(config);
  }

  var RENDERER_URL = '/_catsco/runtime/html2canvas-pro-1.6.7.min.js';
  var RENDERER_INTEGRITY = 'sha384-CqHBfwlOY3BunFNI9xxzy+h/+/df5g0tI05vSbd8kIwTTPk23b5jYDpyrlxfukc+';
  var rendererPromise = null;
  var verifiedRenderer = null;

  // Fetch while the user picks a target. Only the integrity-checked script
  // in loadRenderer executes the bundle, on an actual screenshot request.
  var rendererPreload = null;
  function preloadRenderer() {
    if (rendererPreload || rendererPromise) return;
    var link = document.createElement('link');
    link.rel = 'preload';
    link.as = 'script';
    link.href = new URL(RENDERER_URL, window.location.origin).href;
    link.integrity = RENDERER_INTEGRITY;
    link.crossOrigin = 'anonymous';
    link.setAttribute('data-html2canvas-ignore', '');
    rendererPreload = link;
    link.onerror = function () { link.remove(); rendererPreload = null; };
    (document.head || document.documentElement).appendChild(link);
  }

  function loadRenderer() {
    // Always load the pinned self-hosted bundle with SRI, even when the app
    // already defines window.html2canvas: an arbitrary app-provided renderer
    // is not the pinned 1.6.7 build and must not be trusted for evidence.
    if (!rendererPromise) {
      rendererPromise = new Promise(function (resolve, reject) {
        var script = document.createElement('script');
        script.id = 'catsco-annotation-renderer';
        script.src = new URL(RENDERER_URL, window.location.origin).href;
        script.integrity = RENDERER_INTEGRITY;
        script.crossOrigin = 'anonymous';
        // The self-hosted bundle overwrites window.html2canvas. Remember what
        // the application had so its own behaviour is restored afterwards.
        var hadGlobal = 'html2canvas' in window;
        var previousGlobal = window.html2canvas;
        function restoreAppGlobal() {
          if (hadGlobal) window.html2canvas = previousGlobal;
          else { try { delete window.html2canvas; } catch (error) { window.html2canvas = undefined; } }
        }
        var timer = setTimeout(function () { script.remove(); restoreAppGlobal(); reject(new Error('renderer-unavailable')); }, 10000);
        script.onload = function () {
          clearTimeout(timer);
          // The 1.6.7 browser bundle unwraps its UMD default export back to
          // window.html2canvas. Freeze that final, SRI-verified function.
          if (typeof window.html2canvas !== 'function') {
            script.remove(); restoreAppGlobal(); reject(new Error('renderer-unavailable')); return;
          }
          verifiedRenderer = window.html2canvas;
          restoreAppGlobal();
          resolve();
        };
        script.onerror = function () { clearTimeout(timer); script.remove(); restoreAppGlobal(); reject(new Error('renderer-unavailable')); };
        (document.head || document.documentElement).appendChild(script);
      }).catch(function (error) { rendererPromise = null; throw error; });
    }
    return rendererPromise;
  }

  function runtimeOverlay(element) {
    return element && element.nodeType === 1 && (element.id === 'catsco-annotation-style' || element.id === 'catsco-annotation-renderer'
      || (element.classList && (element.classList.contains('catsco-annotation-overlay')
        || element.classList.contains('catsco-annotation-badge'))));
  }

  function screenshotEnvironment(view = window) {
    return { width: view.innerWidth, height: view.innerHeight, scrollX: view.scrollX || 0,
      scrollY: view.scrollY || 0, dpr: view.devicePixelRatio || 1 };
  }

  function sameEnvironment(a, b) {
    return a.width === b.width && a.height === b.height && a.scrollX === b.scrollX
      && a.scrollY === b.scrollY && a.dpr === b.dpr;
  }

  function frameViewportBox(frame, bounds) {
    if (!frame.offsetWidth || !frame.offsetHeight) return bounds;
    var sx = bounds.width / frame.offsetWidth, sy = bounds.height / frame.offsetHeight;
    // clientWidth/Height include padding, but the embedded viewport only
    // occupies the content box. Remove padding before applying CSS scaling.
    var style = frame.ownerDocument.defaultView.getComputedStyle(frame);
    var left = parseFloat(style.paddingLeft) || 0, top = parseFloat(style.paddingTop) || 0;
    var right = parseFloat(style.paddingRight) || 0, bottom = parseFloat(style.paddingBottom) || 0;
    return { left: bounds.left + (frame.clientLeft + left) * sx, top: bounds.top + (frame.clientTop + top) * sy,
      width: Math.max(0, frame.clientWidth - left - right) * sx,
      height: Math.max(0, frame.clientHeight - top - bottom) * sy };
  }

  function intersectBoxes(a, b) {
    var left = Math.max(a.left, b.left), top = Math.max(a.top, b.top);
    var right = Math.min(a.right, b.right), bottom = Math.min(a.bottom, b.bottom);
    return left < right && top < bottom ? { left, top, right, bottom } : null;
  }

  function visibleFrameBox(frame, style, box, viewport) {
    var clip = intersectBoxes(viewport, { left: box.left, top: box.top,
      right: box.left + box.width, bottom: box.top + box.height });
    // A clipped-out frame still has a nonempty layout box. Skip it before
    // accessing its document. Positioned descendants may escape a clip
    // between themselves and their containing block.
    var doc = frame.ownerDocument;
    for (var node = frame; clip && node !== doc.body;) {
      node = ['absolute', 'fixed'].includes(style.position) ? node.offsetParent : node.parentElement;
      if (!node || node === doc.body || node === doc.documentElement) break;
      style = doc.defaultView.getComputedStyle(node);
      if (style.display === 'contents') continue;
      var clipX = ['hidden', 'clip', 'auto', 'scroll'].includes(style.overflowX || style.overflow);
      var clipY = ['hidden', 'clip', 'auto', 'scroll'].includes(style.overflowY || style.overflow);
      if (!clipX && !clipY) continue;
      // Use the transformed border box as a conservative outer bound.
      var bounds = node.getBoundingClientRect();
      clip = intersectBoxes(clip, { left: clipX ? bounds.left : clip.left, top: clipY ? bounds.top : clip.top,
        right: clipX ? bounds.left + bounds.width : clip.right, bottom: clipY ? bounds.top + bounds.height : clip.bottom });
    }
    return clip;
  }

  function childBox(rect, box, view) {
    return { left: (rect.left - box.left) * view.width / box.width, top: (rect.top - box.top) * view.height / box.height,
      right: (rect.right - box.left) * view.width / box.width, bottom: (rect.bottom - box.top) * view.height / box.height };
  }

  function screenshotPlan(doc, env, budget, selection) {
    // Discover selected frames breadth-first across documents. A large
    // selected panel must not spend its siblings' slots on unrelated tiles.
    var selected = [], remaining = [];
    function visit(doc, env, depth, target, viewport) {
      var candidates = [];
      var plan = scanScreenshotDocument(doc, env, budget, depth, target, viewport, candidates);
      for (var item of candidates.sort((a, b) => b.overlap - a.overlap)) {
        (item.target ? selected : remaining).push(item);
      }
      return plan;
    }
    var root = visit(doc, env, 0, {
      left: selection.x * env.width, top: selection.y * env.height,
      right: selection.x * env.width + selection.width * env.width,
      bottom: selection.y * env.height + selection.height * env.height,
    }, { left: 0, top: 0, right: env.width, bottom: env.height });
    while (selected.length || remaining.length) {
      if (!budget.frames || (!budget.nodes && !selected.length)) { budget.warnings.add('embedded-content'); break; }
      budget.frames--;
      var candidate = selected.shift() || remaining.shift();
      if (candidate.target) budget.selectedViews.push({
        doc: candidate.doc, env: candidate.env, element: candidate.frame.element, bounds: candidate.frame.bounds,
      });
      candidate.frame.child = visit(candidate.doc, candidate.env, candidate.depth, candidate.target, candidate.viewport);
    }
    return root;
  }

  function scanScreenshotDocument(doc, env, budget, depth, selection, viewport, candidates) {
    var warnings = budget.warnings;
    var frames = [];
    // Stop walking at the shared limit, without materializing a giant NodeList
    // or rendering a partially inspected document. Selected frames go first.
    var nodes = [], roots = [doc];
    for (var root of roots) {
      var walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      for (var element; (element = walker.nextNode());) {
        if (!budget.nodes) {
          if (!depth || selection) throw new Error('page-too-large');
          warnings.add('embedded-content');
          return null;
        }
        budget.nodes--;
        nodes.push(element);
        if (element.shadowRoot) roots.push(element.shadowRoot);
      }
    }
    function external(value) {
      try {
        var url = new URL(value, doc.baseURI);
        return !['data:', 'blob:'].includes(url.protocol) && url.origin !== window.location.origin;
      } catch (error) { return true; }
    }
    nodes.forEach(function (node) {
      if (runtimeOverlay(node)) return;
      var bounds = node.getBoundingClientRect();
      var visible = normalizedViewportRect(bounds, env);
      if (node.tagName === 'IFRAME') {
        if (!bounds.width || !bounds.height || node.getRootNode() !== doc || node.closest('[data-html2canvas-ignore]')) return;
        var frame = { element: node, bounds: bounds, child: null };
        frames.push(frame);
        if (!visible || node.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false) return;
        var frameStyle = doc.defaultView.getComputedStyle(node);
        if (frameStyle.visibility === 'hidden' || frameStyle.opacity === '0') return;
        if (isSensitiveSubtreeRoot(node)) { warnings.add('sensitive-content-masked'); return; }
        var box = frameViewportBox(node, bounds);
        var clip = visibleFrameBox(node, frameStyle, box, viewport);
        if (!clip) return;
        if (depth >= 3 || budget.frames <= 0) { warnings.add('embedded-content'); return; }
        // contentDocument is null for foreign or sandbox-isolated documents.
        // Never fetch the frame URL or relax its sandbox to obtain a picture.
        var child;
        try { child = node.contentDocument; } catch (error) { child = null; }
        if (!child?.body || !child.defaultView || child.readyState === 'loading'
          || (child.URL === 'about:blank' && !child.body.hasChildNodes())) {
          warnings.add('embedded-content'); return;
        }
        var view = screenshotEnvironment(child.defaultView);
        if (!view.width || !view.height || view.width > 16384 || view.height > 16384) {
          warnings.add('embedded-content'); return;
        }
        // Carry the visible portion into the child's own viewport coordinates.
        var target = selection && intersectBoxes(selection, clip);
        candidates.push({ frame: frame, doc: child, env: view, depth: depth + 1,
          viewport: childBox(clip, box, view), target: target && childBox(target, box, view),
          overlap: target ? (target.right - target.left) * (target.bottom - target.top) : 0 });
        return;
      }
      if (!visible) return;
      if (node.shadowRoot) {
        warnings.add('embedded-content'); warnings.add('sensitive-content-masked'); return;
      }
      if (isSensitiveSubtreeRoot(node) || ['INPUT', 'TEXTAREA', 'SELECT'].includes(node.tagName)) {
        warnings.add('sensitive-content-masked'); return;
      }
      var style = doc.defaultView.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return;
      if (node.tagName === 'IMG') {
        if (external(node.currentSrc || node.src)) warnings.add('cross-origin-image');
        if (!node.complete || !node.naturalWidth) warnings.add('unloaded-image');
      }
      if (node.tagName === 'VIDEO') warnings.add('video');
      if (node.tagName === 'OBJECT' || node.tagName === 'EMBED') warnings.add('embedded-content');
      if (node.tagName === 'CANVAS') {
        try {
          node.toDataURL();
          if (!node.getContext('2d')) warnings.add('webgl-canvas');
        } catch (error) { warnings.add('unreadable-canvas'); }
      }
      var background = style.backgroundImage || '';
      var matches = background.match(/url\([^)]+\)/g) || [];
      matches.forEach(function (match) {
        if (external(match.slice(4, -1).replace(/^['"]|['"]$/g, ''))) warnings.add('cross-origin-background');
      });
    });
    // Frame order for painting is independent of capture priority.
    return { doc: doc, env: env, frames: frames };
  }

  function screenshotAnchorShape(node, selector) {
    // Removing an ignored sibling can reindex :nth-of-type() even if both
    // candidates have the same tag and box. Check each positional segment.
    var shape = [];
    for (var segment of selector.split(' > ').reverse()) {
      if (!segment.includes(':nth-of-type(')) break;
      node = node.parentElement;
      if (!node) return null;
      shape.push(Array.from(node.children, child => child.tagName)
        .filter(tag => tag !== 'HTML2CANVASPSEUDOELEMENT').join('|'));
    }
    return shape.join('/');
  }

  function screenshotShadowBoundaries(doc) {
    // Mask the outermost host, which also covers nested and slotted roots.
    return Array.from(doc.querySelectorAll('*')).filter(function (node) {
      if (!node.shadowRoot) return false;
      for (var parent = node.parentElement; parent; parent = parent.parentElement) {
        if (parent.shadowRoot) return false;
      }
      return true;
    }).map(function (host) {
      var anchors = [];
      for (var node = host; node && node !== doc.body && node !== doc.documentElement; node = node.parentElement) {
        var selector = selectorFor(node);
        if (selector && doc.querySelectorAll(selector).length === 1) {
          anchors.push({ selector: selector, tag: node.tagName, rect: node.getBoundingClientRect(),
            shape: screenshotAnchorShape(node, selector) });
        }
      }
      return anchors;
    });
  }

  function maskScreenshotClone(clone, shadowBoundaries) {
    // Hide paint without changing a subtree's dimensions or overflow.
    // html2canvas skips opacity-zero roots, including media and pseudo-elements.
    var nodes = Array.from(clone.querySelectorAll('*'));
    var masks = new Set();
    var controls = new Map();
    nodes.forEach(function (node) {
      var isControl = ['INPUT', 'TEXTAREA', 'SELECT'].includes(node.tagName);
      if (node.shadowRoot || isSensitiveSubtreeRoot(node) || isControl) masks.add(node);
      if (isControl) {
        // Scrubbing values may change an intrinsically sized control.
        // Capture its layout size before scrubbing, in CSS coordinates.
        var style = node.ownerDocument.defaultView.getComputedStyle(node);
        controls.set(node, { width: style.width, height: style.height, boxSizing: style.boxSizing });
      }
    });
    shadowBoundaries.forEach(function (anchors) {
      // A custom host can be replaced or lose its selector during cloning.
      // Fall back to a matching ancestor rather than expose a flattened root.
      for (var anchor of anchors) {
        var matches = clone.querySelectorAll(anchor.selector);
        if (matches.length !== 1 || matches[0].tagName !== anchor.tag) continue;
        if (anchor.shape === null || screenshotAnchorShape(matches[0], anchor.selector) !== anchor.shape) continue;
        var rect = matches[0].getBoundingClientRect();
        if (!['left', 'top', 'width', 'height'].every(key => Math.abs(rect[key] - anchor.rect[key]) <= 1)) continue;
        masks.add(matches[0]);
        return;
      }
      throw new Error('capture-failed'); // Never encode an unverified shadow boundary.
    });
    nodes.forEach(function (node) { if (runtimeOverlay(node)) node.remove(); });
    masks.forEach(function (node) {
      var size = controls.get(node);
      if (size) {
        node.value = '';
        node.removeAttribute('value');
        node.removeAttribute('placeholder');
        if (size.boxSizing) node.style.setProperty('box-sizing', size.boxSizing, 'important');
        for (var axis of ['width', 'height']) {
          if (!size[axis].endsWith('px') || parseFloat(size[axis]) <= 0) continue;
          node.style.setProperty(axis, size[axis], 'important');
          node.style.setProperty('min-' + axis, size[axis], 'important');
          node.style.setProperty('max-' + axis, size[axis], 'important');
        }
      }
      node.style.setProperty('opacity', '0', 'important');
      node.style.setProperty('visibility', 'hidden', 'important');
      node.style.setProperty('background-image', 'none', 'important');
    });
  }

  function sameFrameBox(element, bounds) {
    var rect = element.getBoundingClientRect();
    return ['left', 'top', 'width', 'height'].every(key => Math.abs(rect[key] - bounds[key]) <= 1);
  }

  function watchSelectedFrame(snapshot, signal, invalidate) {
    var view = snapshot.doc.defaultView;
    view.addEventListener('scroll', invalidate, { capture: true, signal });
    view.addEventListener('pagehide', invalidate, { signal });
    view.addEventListener('resize', function () {
      // Chromium can report a resize while rendering a fractional-height
      // iframe without changing its viewport or its position on the page.
      if (!snapshot.element.isConnected || snapshot.element.contentDocument !== snapshot.doc
        || !sameFrameBox(snapshot.element, snapshot.bounds)
        || !sameEnvironment(snapshot.env, screenshotEnvironment(view))) invalidate();
    }, { signal });
  }

  function checkFramePlan(plan) {
    for (var frame of plan.frames) {
      var element = frame.element, child = frame.child;
      if (!element.isConnected || !sameFrameBox(element, frame.bounds)
        || (child && (element.contentDocument !== child.doc || !child.doc.defaultView
          || !sameEnvironment(child.env, screenshotEnvironment(child.doc.defaultView))))) {
        throw new Error('stale-document');
      }
      if (child) checkFramePlan(child);
    }
  }

  // Replacing an iframe changes selectors such as iframe + .overlay and
  // .panel:has(iframe). Keep the live stacking, clipping and placement of the affected
  // ancestors and siblings. Batch reads before writes to avoid layout churn.
  function restoreFrameContext(pairs) {
    var keys = ['display', 'position', 'z-index', 'visibility', 'opacity', 'transform',
      'top', 'right', 'bottom', 'left', 'width', 'height', 'overflow-x', 'overflow-y',
      'background-color', 'background-image'];
    var patches = [];
    pairs.forEach(function (target, source) {
      var before = source.ownerDocument.defaultView.getComputedStyle(source);
      var after = target.ownerDocument.defaultView.getComputedStyle(target);
      for (var key of keys) {
        var value = before.getPropertyValue(key);
        if (value && value !== after.getPropertyValue(key)) patches.push([target, key, value]);
      }
    });
    for (var [node, name, value] of patches) node.style.setProperty(name, value, 'important');
  }

  // html2canvas would reload the iframe src, losing the active tab, scroll
  // and dialogs. Omit frames from its clone and reinsert the frozen bitmaps
  // *in the clone*, so clipping, transforms and overlays still paint in order.
  function restoreFrameBitmaps(clone, plan) {
    if (!plan.frames.length) return;
    var body = clone.querySelector('body');
    var scroll = new Map();
    var parents = new Map(), context = new Map();
    function kept(node) {
      if (node.nodeType !== 1) return node.nodeType === 3;
      return !['SCRIPT', 'STYLE', 'IFRAME', 'HTML2CANVASPSEUDOELEMENT'].includes(node.tagName)
        && !runtimeOverlay(node) && !node.hasAttribute('data-html2canvas-ignore');
    }
    // Resolve every insertion point before inserting any canvas. The renderer
    // adds its own style/pseudo nodes and skips scripts and ignored siblings.
    var slots = plan.frames.map(function (frame) {
      var path = [];
      for (var node = frame.element; node && node !== plan.doc.body; node = node.parentElement) path.push(node);
      if (node !== plan.doc.body || !body) throw new Error('capture-failed');
      var parent = body;
      for (var source of path.reverse()) {
        var index = 0;
        for (var previous = source.previousSibling; previous; previous = previous.previousSibling) {
          if (kept(previous)) index++;
        }
        var next = Array.from(parent.childNodes).filter(kept)[index];
        parents.set(source.parentElement, parent);
        if (source.parentElement.scrollTop || source.parentElement.scrollLeft) scroll.set(parent, source.parentElement);
        if (source === frame.element) return { parent: parent, next: next || null };
        if (!next || next.tagName !== source.tagName) throw new Error('capture-failed');
        parent = next;
      }
    });
    // Match before inserting canvases, when both sides exclude frames.
    parents.forEach(function (parent, source) {
      context.set(source, parent);
      var siblings = Array.from(source.children).filter(kept);
      var copies = Array.from(parent.children).filter(kept);
      siblings.forEach(function (sibling, i) {
        var copy = copies[i];
        if (copy && copy.tagName === sibling.tagName && copy.id === sibling.id) context.set(sibling, copy);
      });
    });
    plan.frames.forEach(function (frame, i) {
      var canvas = frame.bitmap || body.ownerDocument.createElement('canvas');
      var style = plan.doc.defaultView.getComputedStyle(frame.element);
      for (var j = 0; j < style.length; j++) {
        var key = style[j];
        canvas.style.setProperty(key, style.getPropertyValue(key), 'important');
      }
      if (!frame.bitmap) canvas.style.setProperty('visibility', 'hidden', 'important');
      slots[i].parent.insertBefore(canvas, slots[i].next);
    });
    restoreFrameContext(context);
    scroll.forEach(function (source, target) {
      target.scrollTop = source.scrollTop;
      target.scrollLeft = source.scrollLeft;
    });
    var view = body.ownerDocument.defaultView;
    if (view.scrollX !== plan.env.scrollX || view.scrollY !== plan.env.scrollY) view.scrollTo(plan.env.scrollX, plan.env.scrollY);
    for (var frame of plan.frames) {
      if (frame.bitmap && !sameFrameBox(frame.bitmap, frame.bounds)) throw new Error('bad-geometry');
    }
  }

  async function renderScreenshot(plan, renderer, current) {
    var env = plan.env;
    var scale = Math.min(Math.max(1, Math.min(env.dpr, 2)), 2048 / Math.max(env.width, env.height));
    for (var frame of plan.frames) {
      if (frame.child) frame.bitmap = await renderScreenshot(frame.child, renderer, current);
    }
    if (!current()) throw new Error('stale-document');
    checkFramePlan(plan);
    var shadowBoundaries = screenshotShadowBoundaries(plan.doc);
    var bitmap = await renderer(plan.doc.documentElement, {
      x: env.scrollX, y: env.scrollY, width: env.width, height: env.height,
      windowWidth: env.width, windowHeight: env.height, scrollX: env.scrollX, scrollY: env.scrollY,
      scale: scale, backgroundColor: '#ffffff', allowTaint: false, useCORS: false,
      logging: false, imageTimeout: 5000, removeContainer: true,
      ignoreElements: function (node) { return runtimeOverlay(node) || node.tagName === 'IFRAME'; },
      onclone: function (clone) {
        try {
          restoreFrameBitmaps(clone, plan);
          maskScreenshotClone(clone, shadowBoundaries);
        } catch (error) {
          // The renderer removes its helper iframe only after a successful render.
          var helper = clone.defaultView?.frameElement;
          if (helper?.classList.contains('html2canvas-container') && helper.ownerDocument === plan.doc) helper.remove();
          throw error;
        }
      },
    });
    if (!bitmap || bitmap.width !== Math.floor(env.width * scale) || bitmap.height !== Math.floor(env.height * scale)
      || bitmap.width < 1 || bitmap.height < 1 || bitmap.width > 2048 || bitmap.height > 2048) throw new Error('bad-geometry');
    return bitmap;
  }

  function imageEvidence(canvas, role) {
    var data = canvas.toDataURL('image/jpeg', 0.85);
    if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new Error('encode-failed');
    var encoded = data.slice(23);
    var bytes = encoded.length * 3 / 4 - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0);
    if (bytes > 2 * 1024 * 1024) throw new Error('image-too-large');
    return { role: role, mime_type: 'image/jpeg', data_url: data, width: canvas.width, height: canvas.height };
  }

  function screenshotPair(bitmap, rect, env) {
    var full = document.createElement('canvas');
    full.width = bitmap.width; full.height = bitmap.height;
    var context = full.getContext('2d');
    if (!context) throw new Error('canvas-unavailable');
    context.drawImage(bitmap, 0, 0);
    context.strokeStyle = '#ef4444'; context.lineWidth = Math.max(1, 2 * bitmap.width / env.width);
    var x = rect.x * bitmap.width, y = rect.y * bitmap.height;
    var width = rect.width * bitmap.width, height = rect.height * bitmap.height;
    var inset = context.lineWidth / 2;
    context.strokeRect(x + inset, y + inset, Math.max(0, width - 2 * inset), Math.max(0, height - 2 * inset));
    var crop = document.createElement('canvas');
    var left = Math.max(0, Math.floor(x - 16 * bitmap.width / env.width));
    var top = Math.max(0, Math.floor(y - 16 * bitmap.height / env.height));
    var right = Math.min(bitmap.width, Math.ceil(x + width + 16 * bitmap.width / env.width));
    var bottom = Math.min(bitmap.height, Math.ceil(y + height + 16 * bitmap.height / env.height));
    crop.width = Math.max(1, right - left); crop.height = Math.max(1, bottom - top);
    var cropContext = crop.getContext('2d');
    if (!cropContext) throw new Error('canvas-unavailable');
    // Same frozen bitmap, not two asynchronous renderings; only full has box.
    cropContext.drawImage(bitmap, left, top, crop.width, crop.height, 0, 0, crop.width, crop.height);
    return [imageEvidence(full, 'full'), imageEvidence(crop, 'crop')];
  }

  function clamp01(value) {
    if (!Number.isFinite(value)) return 0;
    return Math.min(1, Math.max(0, value));
  }

  function normalizedViewportRect(domRect, env) {
    var width = (env ? env.width : window.innerWidth) || 1;
    var height = (env ? env.height : window.innerHeight) || 1;
    // Intersect the DOM rect with the viewport FIRST, then derive the
    // normalized geometry: a partially visible element (e.g. left=900 in a
    // 1000px viewport with width=200) must yield x+w ≤ 1 instead of
    // reporting an out-of-viewport area the host schema would reject. A
    // rect with no visible area returns null so the caller can omit the
    // auxiliary evidence and keep the element/text anchor.
    var left = Number.isFinite(domRect.left) ? domRect.left : 0;
    var top = Number.isFinite(domRect.top) ? domRect.top : 0;
    var right = domRect.width === undefined ? 0 : left + domRect.width;
    var bottom = domRect.height === undefined ? 0 : top + domRect.height;
    var clampedLeft = Math.max(0, Math.min(left, width));
    var clampedTop = Math.max(0, Math.min(top, height));
    var clampedRight = Math.max(0, Math.min(right, width));
    var clampedBottom = Math.max(0, Math.min(bottom, height));
    if (clampedRight - clampedLeft <= 0 || clampedBottom - clampedTop <= 0) return null;
    return {
      x: clampedLeft / width,
      y: clampedTop / height,
      width: (clampedRight - clampedLeft) / width,
      height: (clampedBottom - clampedTop) / height,
    };
  }

  function viewportEvidence() {
    return {
      width: window.innerWidth,
      height: window.innerHeight,
      scroll_x: Math.max(0, Math.round(window.scrollX || 0)),
      scroll_y: Math.max(0, Math.round(window.scrollY || 0)),
    };
  }

  function currentPage(revision) {
    var path = window.location && typeof window.location.pathname === 'string'
      ? window.location.pathname : '/';
    if (!path.startsWith('/') || path.length > MAX_PATH_CHARS || CONTROL_FORBIDDEN.test(path)) return null;
    var page = { path: path };
    var safeRevision = safeId(revision || '');
    if (safeRevision) page.revision = safeRevision;
    return page;
  }

  function isSensitiveControl(element) {
    if (!element || element.nodeType !== 1) return false;
    var tag = element.tagName;
    if (tag === 'INPUT') {
      var type = (element.getAttribute('type') || 'text').toLowerCase();
      if (SENSITIVE_INPUT_TYPES[type]) return true;
      var identity = (element.name || '') + ' ' + (element.id || '') + ' ' + (element.getAttribute('autocomplete') || '');
      return SENSITIVE_NAME.test(identity);
    }
    if (tag === 'TEXTAREA' || tag === 'SELECT') {
      var identity2 = (element.name || '') + ' ' + (element.id || '');
      return SENSITIVE_NAME.test(identity2);
    }
    // Contenteditable regions may hold drafts, secrets, or compose boxes;
    // treat them as sensitive unless the app explicitly opts in. The DOM
    // property is unreliable across engines (jsdom), so the attribute is
    // checked directly as well.
    if (element.isContentEditable) return true;
    var editableAttr = (element.getAttribute && element.getAttribute('contenteditable') || '').toLowerCase();
    if (editableAttr && editableAttr !== 'false') return true;
    return false;
  }

  function isSensitiveSubtreeRoot(element) {
    // Ignore selection targets that live inside password fields, hidden
    // inputs, or elements explicitly marked by the application.
    for (var node = element; node && node.nodeType === 1; node = node.parentElement) {
      if (node.hasAttribute && node.hasAttribute('data-catsco-annotation-sensitive')) return true;
      if (isSensitiveControl(node)) return true;
    }
    return false;
  }

  function elementOfNode(node) {
    if (!node) return null;
    return node.nodeType === 1 ? node : node.parentElement;
  }

  function nextNodeInDocumentOrder(node, root) {
    if (node.firstChild) return node.firstChild;
    while (node && node !== root) {
      if (node.nextSibling) return node.nextSibling;
      node = node.parentNode;
    }
    return null;
  }

  var SELECTION_WALK_BUDGET = 500;

  // Fail-closed: the range is untrusted, so every element its boundaries
  // actually cover (start/end containers, descendants reached when the
  // containers are elements, and everything in between) must be outside
  // sensitive subtrees. Traversal is bounded; oversized subtrees are treated
  // as sensitive.
  function rangeTouchesSensitiveSubtree(range) {
    if (!range || typeof range.startContainer === 'undefined') return true;
    var startEl = elementOfNode(range.startContainer);
    var endEl = elementOfNode(range.endContainer);
    var commonEl = elementOfNode(range.commonAncestorContainer);
    if (isSensitiveSubtreeRoot(startEl) || isSensitiveSubtreeRoot(endEl) || isSensitiveSubtreeRoot(commonEl)) return true;
    if (!commonEl || typeof range.intersectsNode !== 'function') return true;
    var budget = SELECTION_WALK_BUDGET;
    var walker = document.createTreeWalker(commonEl, NodeFilter.SHOW_ELEMENT);
    while (walker.nextNode()) {
      if (budget-- <= 0) return true; // fail closed on oversized subtrees
      var node = walker.currentNode;
      var covered;
      try {
        covered = range.intersectsNode(node);
      } catch (error) {
        return true;
      }
      if (covered && isSensitiveSubtreeRoot(node)) return true;
    }
    return false;
  }

  function cssEscapeFragment(value) {
    // Only plain attribute-name fragments end up in selectors; keep them
    // bounded and free of quotes/backslashes so injection cannot occur.
    return String(value).replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 64);
  }

  function sameTagOrdinal(node) {
    // :nth-of-type() counts among same-tag siblings, not all children.
    var parent = node.parentElement;
    if (!parent) return -1;
    var tag = node.tagName;
    var ordinal = 0;
    for (var i = 0; i < parent.children.length; i++) {
      if (parent.children[i] === node) return ordinal + 1;
      if (parent.children[i].tagName === tag) ordinal++;
    }
    return -1;
  }

  function selectorMatchesElement(selector, element) {
    if (!selector) return false;
    try {
      return element.ownerDocument.querySelector(selector) === element;
    } catch (error) {
      return false;
    }
  }

  function selectorFor(element) {
    if (!element || element.nodeType !== 1 || element === element.ownerDocument.documentElement) return null;
    var doc = element.ownerDocument;
    var segments = [];
    var node = element;
    var depth = 0;
    while (node && node.nodeType === 1 && node !== doc.body && node !== doc.documentElement && depth < 6) {
      var segment = node.tagName.toLowerCase();
      var elementId = node.id ? cssEscapeFragment(node.id) : '';
      if (elementId && doc.getElementById(elementId) === node) {
        segments.unshift('#' + elementId);
        break;
      }
      var annotationId = node.getAttribute && node.getAttribute('data-catsco-annotation-id');
      if (annotationId && safeId(annotationId)) {
        // The sanitized fragment may coincide with another element's
        // attribute value; only accept the attribute anchor when it still
        // resolves to this exact node.
        var attributeSelector = '[data-catsco-annotation-id="' + cssEscapeFragment(annotationId) + '"]';
        if (selectorMatchesElement(attributeSelector, node)) {
          segments.unshift(attributeSelector);
          break;
        }
      }
      var ordinal = sameTagOrdinal(node);
      if (ordinal > 0) segment += ':nth-of-type(' + ordinal + ')';
      segments.unshift(segment);
      node = node.parentElement;
      depth += 1;
    }
    if (!segments.length) return null;
    var selector = segments.join(' > ');
    if (selector.length > MAX_SELECTOR_CHARS) selector = selector.slice(0, MAX_SELECTOR_CHARS);
    // A selector anchor that cannot actually match the element is worse than
    // none: element_id stays the anchor and the selector is dropped.
    return selectorMatchesElement(selector, element) ? selector : null;
  }

  // clippedSnippet produces one bounded, control-character-free text
  // fragment for labels and nearby-text evidence. Whitespace collapses to
  // single spaces so the rendered label never carries raw line breaks.
  function clippedSnippet(text, max) {
    var clean = String(text || '').replace(CONTROL_FORBIDDEN, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    if (clean.length > max) clean = clean.slice(0, Math.max(0, max - 1)) + '\u2026';
    return clean;
  }

  // These styles can suppress the entire subtree. Treat explicit clipping
  // conservatively: a text range's layout rect does not account for a clip.
  function hidesSnippetSubtree(element, style) {
    return element.hasAttribute('hidden') || style.display === 'none' || style.opacity === '0'
      || style.contentVisibility === 'hidden' || (style.clip && style.clip !== 'auto')
      || (style.clipPath && style.clipPath !== 'none');
  }

  function hasTransformedSnippetCoordinates(style) {
    return [style.transform, style.scale, style.rotate, style.perspective, style.offsetPath]
      .some(value => value && value !== 'none')
      || (style.zoom && !['1', '100%', 'normal'].includes(style.zoom));
  }

  function snippetClip(element, style, clip, transformed) {
    if (style.display === 'contents') return clip;
    var clipX = ['hidden', 'clip', 'scroll', 'auto'].includes(style.overflowX || style.overflow);
    var clipY = ['hidden', 'clip', 'scroll', 'auto'].includes(style.overflowY || style.overflow);
    if (!clipX && !clipY) return clip;
    // Client dimensions are untransformed. When an overflow box or one of
    // its ancestors transforms, omit its text instead of guessing the clip.
    if (transformed) return null;
    var bounds = element.getBoundingClientRect();
    var left = bounds.left + element.clientLeft;
    var top = bounds.top + element.clientTop;
    return {
      left: clipX ? Math.max(clip.left, left) : clip.left,
      right: clipX ? Math.min(clip.right, left + element.clientWidth) : clip.right,
      top: clipY ? Math.max(clip.top, top) : clip.top,
      bottom: clipY ? Math.min(clip.bottom, top + element.clientHeight) : clip.bottom,
    };
  }

  // Read rendered DOM text while keeping sensitive subtrees out of both the
  // label and neighbouring context. deep=false reads only direct text.
  var TEXT_WALK_BUDGET = 500;
  function elementTextSnippet(element, max, deep) {
    if (!element?.isConnected || isSensitiveSubtreeRoot(element)) return '';
    var range = element.ownerDocument.createRange();
    if (typeof range.getClientRects !== 'function') return '';
    var text = '';
    var budget = TEXT_WALK_BUDGET;
    var clip = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    var ancestors = [];
    for (var ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
      if (--budget <= 0) return '';
      ancestors.push(ancestor);
    }
    var transformed = false;
    while (ancestors.length) {
      var ancestor = ancestors.pop();
      var ancestorStyle = window.getComputedStyle(ancestor);
      if (hidesSnippetSubtree(ancestor, ancestorStyle)) return '';
      transformed = transformed || hasTransformedSnippetCoordinates(ancestorStyle);
      clip = snippetClip(ancestor, ancestorStyle, clip, transformed);
      if (!clip) return '';
    }
    function walk(node, parentClip, transformed) {
      var style = window.getComputedStyle(node);
      if (hidesSnippetSubtree(node, style)) return;
      transformed = transformed || hasTransformedSnippetCoordinates(style);
      var textClip = snippetClip(node, style, parentClip, transformed);
      if (!textClip || textClip.left >= textClip.right || textClip.top >= textClip.bottom) return;
      // Descendants may explicitly override inherited visibility.
      var visible = style.visibility !== 'hidden' && style.visibility !== 'collapse';
      for (var child = node.firstChild; child && budget > 0 && text.length <= max; child = child.nextSibling) {
        budget -= 1;
        if (child.nodeType === 3 && visible && child.data.trim()) {
          range.selectNodeContents(child);
          var rects = Array.from(range.getClientRects());
          // A range may span several lines. Only quote the node if all of
          // its text fits; intersection alone can leak a clipped suffix.
          if (rects.length && rects.every(rect => (
            rect.width > 0 && rect.height > 0
            && rect.left >= textClip.left && rect.left + rect.width <= textClip.right
            && rect.top >= textClip.top && rect.top + rect.height <= textClip.bottom
          ))) {
            text += (text ? ' ' : '') + child.data;
          }
        } else if (deep && child.nodeType === 1 && !isSensitiveSubtreeRoot(child)) {
          walk(child, textClip, transformed);
        }
      }
    }
    walk(element, clip, transformed);
    return clippedSnippet(text, max);
  }

  // semanticClass picks one meaningful class token, dropping CSS-module
  // hashes (e.g. "styles_x1y2z" -> "styles") and opaque abbreviations.
  function semanticClass(element) {
    var className = typeof element.className === 'string' ? element.className : '';
    if (!className) return '';
    var words = className.split(/[\s_-]+/)
      .map(function (token) { return token.replace(/[A-Z0-9]{5,}.*$/, ''); })
      .filter(function (token) { return token.length > 2 && !/^[a-z]{1,2}$/.test(token); });
    return words.slice(0, 2).join(' ');
  }

  // linkHref keeps only origin + pathname: query and fragment regularly
  // carry signed URLs, reset tokens and tracking params that must not ride
  // a label sent to the agent or the server.
  function linkHref(element) {
    var raw = element.getAttribute && element.getAttribute('href');
    if (!raw || typeof raw !== 'string') return '';
    var url;
    try {
      url = new URL(raw, document.baseURI);
    } catch (error) {
      return '';
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    return clippedSnippet(url.origin + url.pathname, 64);
  }

  // elementLabel describes the element the way a reviewer would speak of it
  // ("button \"Submit\"", 'link "Docs"'), so agents that cannot reach the
  // app's DOM still know what was pointed at. The tag/id selector evidence
  // remains in the target; this label is the human-facing description.
  function elementLabel(element) {
    if (!element || element.nodeType !== 1) return '';
    var tag = element.tagName.toLowerCase();
    var label = '';
    var aria = clippedSnippet(element.getAttribute && element.getAttribute('aria-label'), 64);
    var text;

    if (tag === 'button') {
      label = aria ? 'button [' + aria + ']'
        : (text = elementTextSnippet(element, 60, true)) ? 'button "' + text + '"'
        : element.id ? 'button#' + cssEscapeFragment(element.id) : 'button';
    } else if (tag === 'a') {
      text = elementTextSnippet(element, 60, true);
      var href = linkHref(element);
      label = text ? 'link "' + text + '"' : href ? 'link to ' + href
        : element.id ? 'link#' + cssEscapeFragment(element.id) : 'link';
    } else if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      // Never read .value: the SDK does not exfiltrate field contents.
      var placeholder = clippedSnippet(element.getAttribute && element.getAttribute('placeholder'), 60);
      var name = clippedSnippet(element.getAttribute && element.getAttribute('name'), 48);
      label = placeholder ? tag + ' "' + placeholder + '"'
        : name ? tag + ' [' + name + ']'
        : element.id ? tag + '#' + cssEscapeFragment(element.id)
        : tag;
    } else if (/^h[1-6]$/.test(tag)) {
      text = elementTextSnippet(element, 64, true);
      label = text ? tag + ' "' + text + '"' : tag;
    } else if (tag === 'img') {
      var alt = clippedSnippet(element.getAttribute && element.getAttribute('alt'), 60);
      label = alt ? 'image "' + alt + '"' : 'image';
    } else if (tag === 'video' || tag === 'audio' || tag === 'canvas' || tag === 'iframe' || tag === 'svg') {
      label = tag;
    } else if (aria) {
      label = tag + ' [' + aria + ']';
    } else if (element.getAttribute && element.getAttribute('role')) {
      label = clippedSnippet(element.getAttribute('role'), 48) || tag;
    } else {
      text = elementTextSnippet(element, 60, false);
      if (text) {
        label = tag + ' "' + text + '"';
      } else {
        var classes = semanticClass(element);
        label = classes ? tag + '.' + classes.split(' ')[0]
          : element.id ? tag + '#' + cssEscapeFragment(element.id)
          : tag;
      }
    }
    if (label.length > MAX_LABEL_CHARS) label = label.slice(0, MAX_LABEL_CHARS);
    return label;
  }

  // nearbyTextSnippet gives the agent the readable context around the
  // pointed element: its own text plus short quotes of the siblings before
  // and after. Siblings inside sensitive subtrees are skipped per node, so
  // a neighbouring password field never leaks into the evidence.
  function nearbyTextSnippet(element) {
    var parts = [];
    // Deep-walked text prunes sensitive descendants, so a sensitive node
    // nested inside the pointed element or its siblings cannot leak into
    // the evidence.
    var own = elementTextSnippet(element, 100, true);
    if (own) parts.push('"' + own + '"');
    var prev = element.previousElementSibling;
    if (prev && prev.nodeType === 1 && !isSensitiveSubtreeRoot(prev)) {
      var prevText = elementTextSnippet(prev, 40, true);
      if (prevText) parts.unshift('[before: "' + prevText + '"]');
    }
    var next = element.nextElementSibling;
    if (next && next.nodeType === 1 && !isSensitiveSubtreeRoot(next)) {
      var nextText = elementTextSnippet(next, 40, true);
      if (nextText) parts.push('[after: "' + nextText + '"]');
    }
    var joined = parts.join(' ');
    return joined.length > MAX_NEARBY_CHARS ? joined.slice(0, MAX_NEARBY_CHARS) : joined;
  }

  function textLabel(text) {
    var firstLine = String(text).split('\n')[0].trim();
    return firstLine.length > 80 ? firstLine.slice(0, 77) + '…' : firstLine;
  }

  function regionLabel(rect) {
    var percent = function (v) { return Math.round((clamp01(v) * 100)); };
    return '区域 ' + percent(rect.x + rect.width / 2) + '%, ' + percent(rect.y + rect.height / 2) + '%';
  }

  function extractTextTarget(selection) {
    if (!selection || typeof selection.getRangeAt !== 'function' || selection.rangeCount === 0) return null;
    var range;
    try {
      range = selection.getRangeAt(0);
    } catch (error) {
      return null;
    }
    var text = boundedText(selection.toString(), MAX_TEXT_CHARS);
    if (!text || !/\S/.test(text)) return null;
    // The whole range is untrusted: start/end containers, the common
    // ancestor, and every node covered in between must be outside sensitive
    // subtrees (a selection may begin in plain text and end inside a
    // password/email field).
    if (rangeTouchesSensitiveSubtree(range)) return null;
    var target = { text: text };
    try {
      var range = selection.getRangeAt(0);
      var startContainer = range.startContainer;
      var endContainer = range.endContainer;
      if (startContainer && startContainer.nodeType === 3) {
        var prefix = startContainer.nodeValue.slice(Math.max(0, range.startOffset - MAX_AFFIX_CHARS), range.startOffset);
        if (prefix) target.prefix = boundedText(prefix, MAX_AFFIX_CHARS);
      }
      if (endContainer && endContainer.nodeType === 3) {
        var suffix = endContainer.nodeValue.slice(range.endOffset, range.endOffset + MAX_AFFIX_CHARS);
        if (suffix) target.suffix = boundedText(suffix, MAX_AFFIX_CHARS);
      }
      var rect = range.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.height > 0) {
        var visibleRangeRect = normalizedViewportRect(rect);
        if (visibleRangeRect) {
          target.rect = visibleRangeRect;
          target.coordinate_space = 'viewport';
          target.viewport = viewportEvidence();
        }
      }
    } catch (error) {
      // Selection evidence is best-effort; text alone already anchors it.
    }
    return target;
  }

  // ---------------------------------------------------------------------
  // Shared navigation dispatcher.
  //
  // history.pushState/replaceState are patched exactly once per document;
  // navigation events fan out to every live instance. Each instance's
  // dispose only removes itself from the set, so any dispose order keeps
  // surviving instances receiving page notifications; the native methods
  // are restored when the last instance goes away.
  var navigationInstances = new Set();
  var patchedHistory = null; // { pushState, replaceState } natives

  function notifyNavigation() {
    Array.from(navigationInstances).forEach(function dispatchToInstance(onUrlChanged) {
      try {
        onUrlChanged();
      } catch (error) {
        // One broken instance must not starve the others.
      }
    });
  }

  function installHistoryPatches() {
    if (navigationInstances.size > 0) return;
    var nativePushState = history.pushState;
    var nativeReplaceState = history.replaceState;
    patchedHistory = { pushState: nativePushState, replaceState: nativeReplaceState };
    history.pushState = function sharedPatchedPushState() {
      var result = nativePushState.apply(this, arguments);
      notifyNavigation();
      return result;
    };
    history.replaceState = function sharedPatchedReplaceState() {
      var result = nativeReplaceState.apply(this, arguments);
      notifyNavigation();
      return result;
    };
  }

  function uninstallHistoryPatches() {
    if (navigationInstances.size > 0 || !patchedHistory) return;
    history.pushState = patchedHistory.pushState;
    history.replaceState = patchedHistory.replaceState;
    patchedHistory = null;
  }

  function registerInstance(onUrlChanged) {
    // Install first: installHistoryPatches only patches when the set is
    // empty, so the first instance must install before being counted.
    installHistoryPatches();
    navigationInstances.add(onUrlChanged);
  }

  function unregisterInstance(onUrlChanged) {
    navigationInstances.delete(onUrlChanged);
    uninstallHistoryPatches();
  }

  function ensureStyleContainer() {
    var style = document.getElementById('catsco-annotation-style');
    if (style) return style;
    style = document.createElement('style');
    style.id = 'catsco-annotation-style';
    style.textContent = [
      '.catsco-annotation-select-surface{touch-action:none!important;}',
      '.catsco-annotation-select-surface,.catsco-annotation-select-surface *{cursor:crosshair!important;user-select:none!important;}',
      '.catsco-annotation-select-surface:not(.catsco-annotation-probe) iframe{pointer-events:none!important;}',
      '.catsco-annotation-overlay{position:fixed;inset:0;z-index:2147483646;pointer-events:none;}',
      '.catsco-annotation-highlight{position:fixed;pointer-events:none;border:2px solid #6366f1;',
      'background:rgba(99,102,241,0.15);border-radius:3px;z-index:2147483647;}',
      '.catsco-annotation-select-surface .catsco-annotation-highlight{box-sizing:border-box;',
      'border-color:#16836d;background:transparent;border-radius:2px;}',
      '@media (prefers-color-scheme:dark){.catsco-annotation-select-surface .catsco-annotation-highlight{border-color:#29bc95;}}',
      '.catsco-annotation-select-surface .catsco-annotation-highlight[data-dragging]{background:rgba(41,188,149,0.08);}',
      '.catsco-annotation-region{position:fixed;pointer-events:none;border:2px dashed #6366f1;',
      'background:rgba(99,102,241,0.12);z-index:2147483647;}',
      '.catsco-annotation-badge{position:fixed;top:8px;left:50%;transform:translateX(-50%);',
      'padding:4px 12px;border-radius:999px;background:#312e81;color:#fff;font:12px/1.6 sans-serif;',
      'z-index:2147483647;pointer-events:none;}',
      '.catsco-annotation-select-surface .catsco-annotation-badge{box-sizing:border-box;max-width:calc(100% - 24px);',
      'width:max-content;background:#252528;color:#fafafa;text-align:center;}',
      '.catsco-annotation-reply{position:fixed;pointer-events:none;border:2px solid #0ea5e9;',
      'background:rgba(14,165,233,0.12);border-radius:3px;z-index:2147483646;',
      'box-shadow:0 0 0 1px rgba(14,165,233,0.35);}',
      '.catsco-annotation-reply-note{position:fixed;pointer-events:none;max-width:280px;',
      'padding:4px 10px;border-radius:6px;background:#0c4a6e;color:#fff;',
      'font:12px/1.5 sans-serif;z-index:2147483646;white-space:pre-wrap;}',
    ].join('');
    (document.head || document.documentElement).appendChild(style);
    return style;
  }

  function createOverlay() {
    ensureStyleContainer();
    var overlay = document.createElement('div');
    overlay.className = 'catsco-annotation-overlay';
    var highlight = document.createElement('div');
    highlight.className = 'catsco-annotation-highlight';
    highlight.style.display = 'none';
    var badge = document.createElement('div');
    badge.className = 'catsco-annotation-badge';
    badge.setAttribute('role', 'status');
    overlay.appendChild(highlight);
    document.body.appendChild(overlay);
    document.body.appendChild(badge);
    return {
      highlight: highlight,
      badge: badge,
      overlay: overlay,
      setHighlight(rect, dragging = false) {
        if (!rect) {
          highlight.style.display = 'none';
          return;
        }
        highlight.style.display = 'block';
        highlight.toggleAttribute('data-dragging', dragging);
        highlight.style.left = rect.left + 'px';
        highlight.style.top = rect.top + 'px';
        highlight.style.width = rect.width + 'px';
        highlight.style.height = rect.height + 'px';
      },
      setBadge(text) {
        if (!text) {
          badge.style.display = 'none';
          return;
        }
        badge.style.display = 'block';
        badge.textContent = text;
      },
      remove() {
        overlay.remove();
        badge.remove();
      },
    };
  }

  function createInstance(config) {
    var parentOrigin = exactOrigin(config.parentOrigin);
    if (!parentOrigin) {
      // Refuse wildcard origins: the host is pinned to one exact origin.
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[CatsCoAnnotations] create() requires an exact parentOrigin string.');
      }
      return null;
    }
    var customGetElementId = typeof config.getElementId === 'function' ? config.getElementId : null;
    var composeAckHandler = typeof config.onComposeAck === 'function' ? config.onComposeAck : null;
    var revision = config.revision;

    var state = {
      disposed: false,
      session: null, // opaque host-minted token from connect.v1
      connectRequestId: null, // host-minted handshake id echoed in ready
      mode: 'off',
      page: currentPage(revision),
      overlay: null,
      regionDrag: null,
      lastElement: null,
      selectGesture: null,
      selectionRect: null,
      suppressNextClick: false, // cleared by the trailing click or a fresh mousedown
      screenshotSelection: null,
      screenshotJob: null,
      rendering: false,
      documentEpoch: 0,
      composeRequests: new Map(),
      replyOverlays: new Map(), // request_id -> {box, note, timer}
    };

    function post(message) {
      if (state.disposed || !window.parent || window.parent === window) return false;
      try {
        window.parent.postMessage(message, parentOrigin);
        return true;
      } catch (error) {
        return false;
      }
    }

    function sessionId() { return state.session; }

    function sendReady(session) {
      post({
        type: TYPE_READY,
        contract_version: BRIDGE_CONTRACT,
        session_id: session,
        request_id: state.connectRequestId,
        capabilities: CAPABILITIES,
        screenshot_supported: true,
        page: currentPage(revision) || { path: '/' },
      });
    }

    function sendSelection(selection) {
      var page = currentPage(revision);
      if (!state.session || !page) return false;
      if (state.mode === 'select') {
        // Inline host comments need a real visible bounding box; never
        // fabricate a corner/point and claim it came from the selected DOM.
        var target = selection.target;
        if (!target.rect || target.coordinate_space !== 'viewport' || !target.viewport) return false;
        showSelectionRect(target.rect);
      }
      cancelScreenshot('selection-changed');
      state.screenshotSelection?.frameListeners?.abort();
      state.screenshotSelection = {
        id: selection.id, target: selection.target, page: page, environment: screenshotEnvironment(),
        epoch: state.documentEpoch, session: state.session, request: state.connectRequestId,
      };
      return post({
        type: TYPE_TARGET,
        contract_version: BRIDGE_CONTRACT,
        session_id: state.session,
        page: page,
        selection: selection,
      });
    }

    function normalizeCompose(value) {
      // Accept a bare string for convenience, or { text }. Nothing else is
      // interpreted: the text is handed over verbatim.
      if (typeof value === 'string') {
        return value.trim() ? { text: value } : null;
      }
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      if (typeof value.text !== 'string') return null;
      return value.text.trim() ? { text: value.text } : null;
    }

    // Ask the host to inject this text into the owning bot's conversation.
    // Returns false only when the request could not be handed over at all
    // (no session, or a bad payload); the outcome arrives via the ack.
    function proposeCompose(value) {
      if (state.disposed || !state.session) return false;
      var normalized = normalizeCompose(value);
      if (!normalized) return false;
      var requestId = 'cc_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
      state.composeRequests.set(requestId, Date.now());
      if (state.composeRequests.size > 64) {
        state.composeRequests.delete(state.composeRequests.keys().next().value);
      }
      return post({
        type: TYPE_COMPOSE,
        contract_version: COMPOSE_CONTRACT,
        session_id: state.session,
        request_id: requestId,
        text: normalized.text,
      });
    }

    function handleComposeAck(payload) {
      var requestId = typeof payload.request_id === 'string' ? payload.request_id : '';
      if (!requestId || !state.composeRequests.has(requestId)) return;
      state.composeRequests.delete(requestId);
      if (typeof composeAckHandler === 'function') {
        try {
          // No conversation id is surfaced: the application has no platform API
          // access from a cross-origin frame, so success/failure is the whole
          // contract it can act on.
          composeAckHandler({
            accepted: payload.accepted === true,
            reason: payload.reason || '',
          });
        } catch (error) { /* consumer fault must not break the dispatcher */ }
      }
    }

    function sendPageChanged() {
      if (!state.session) return;
      var page = currentPage(revision);
      if (!page) return;
      post({
        type: TYPE_PAGE,
        contract_version: BRIDGE_CONTRACT,
        session_id: state.session,
        page: page,
      });
    }

    function cancelScreenshot(reason) {
      var job = state.screenshotJob;
      if (!job) return;
      state.screenshotJob = null;
      job.canceled = true;
      post({ type: TYPE_SCREENSHOT_RESULT, contract_version: BRIDGE_CONTRACT,
        session_id: job.session, request_id: job.request, selection_id: job.selection.id,
        page: job.selection.page, error: { code: reason || 'canceled' } });
    }

    function invalidateScreenshot() {
      state.documentEpoch++;
      state.screenshotSelection?.frameListeners?.abort();
      state.screenshotSelection = null;
      cancelScreenshot('stale-document');
    }

    function onCaptureEnvironmentChanged() {
      invalidateScreenshot();
      teardownOverlay();
      clearSelection();
      if (state.mode !== 'off') activeOverlay().setBadge(modeHints[state.mode] || '');
      // Same path/revision still invalidates viewport geometry, including
      // an already completed screenshot. Host page handler revokes target.
      sendPageChanged();
      repositionReplies();
    }

    function onScreenshotRequest(payload) {
      var selected = state.screenshotSelection;
      if (!selected || !handshakeId(payload.request_id) || payload.selection_id !== selected.id
        || !isPlainObject(payload.page) || payload.page.path !== selected.page.path
        || (payload.page.revision || '') !== (selected.page.revision || '')) return;
      // A duplicate request must not preempt an active or waiting capture.
      if (state.screenshotJob) {
        post({ type: TYPE_SCREENSHOT_RESULT, contract_version: BRIDGE_CONTRACT,
          session_id: state.session, request_id: payload.request_id, selection_id: selected.id,
          page: selected.page, error: { code: 'capture-busy' } });
        return;
      }
      var job = { session: state.session, request: payload.request_id, selection: selected, canceled: false };
      state.screenshotJob = job;
      function current() {
        var page = currentPage(revision);
        return !state.disposed && !job.canceled && state.screenshotJob === job
          && state.session === job.session && selected === state.screenshotSelection
          && selected.epoch === state.documentEpoch && selected.request === state.connectRequestId
          && page && page.path === selected.page.path && (page.revision || '') === (selected.page.revision || '')
          && sameEnvironment(selected.environment, screenshotEnvironment());
      }
      function fail(code) {
        if (!current()) { if (state.screenshotJob === job) cancelScreenshot('stale-document'); return; }
        state.screenshotJob = null;
        post({ type: TYPE_SCREENSHOT_RESULT, contract_version: BRIDGE_CONTRACT,
          session_id: job.session, request_id: job.request, selection_id: selected.id, page: selected.page,
          error: { code: code } });
      }
      var env = selected.environment;
      var rect = selected.target.rect;
      if (!current()) { cancelScreenshot('stale-document'); return; }
      if (!rect || !Number.isFinite(env.width) || !Number.isFinite(env.height) || env.width < 1 || env.height < 1
        || env.width > 16384 || env.height > 16384) { fail('bad-geometry'); return; }
      var plan, budget = { nodes: 10000, frames: 8, warnings: new Set(), selectedViews: [] };
      try { plan = screenshotPlan(document, env, budget, rect); }
      catch (error) { fail(error.message === 'page-too-large' ? 'page-too-large' : 'capture-failed'); return; }
      // Scroll events inside a child document never reach the outer window.
      // A list can move without changing window.scrollY. Watch only frames
      // under the selection until it is replaced or invalidated, even after
      // capture while the host still shows the pending comment.
      selected.frameListeners?.abort();
      if (budget.selectedViews.length) {
        selected.frameListeners = new AbortController();
        for (var snapshot of budget.selectedViews) {
          watchSelectedFrame(snapshot, selected.frameListeners.signal, onCaptureEnvironmentChanged);
        }
      }
      // A canceled renderer cannot be interrupted. Keep only the current
      // selection, with its scroll guards, and resume as soon as it exits.
      if (state.rendering) {
        job.resume = start;
        return;
      }
      start();
      async function start() {
        job.resume = null;
        state.rendering = true;
        try {
          await loadRenderer();
          if (!current()) throw new Error('stale-document');
          var renderer = verifiedRenderer;
          // The verified bundle is called directly; the application global is
          // irrelevant here (and may be absent, which is the normal case).
          if (typeof renderer !== 'function') throw new Error('renderer-unavailable');
          checkFramePlan(plan);
          var bitmap = await renderScreenshot(plan, renderer, current);
          if (!current()) throw new Error('stale-document');
          checkFramePlan(plan);
          var screenshots = screenshotPair(bitmap, rect, env);
          if (!current()) throw new Error('stale-document');
          state.screenshotJob = null;
          post({ type: TYPE_SCREENSHOT_RESULT, contract_version: BRIDGE_CONTRACT,
            session_id: job.session, request_id: job.request, selection_id: selected.id, page: selected.page,
            screenshots: screenshots, warnings: Array.from(budget.warnings) });
        } catch (error) {
          var message = error && typeof error.message === 'string' ? error.message : '';
          var allowed = ['renderer-unavailable', 'stale-document', 'bad-geometry', 'image-too-large', 'encode-failed', 'canvas-unavailable'];
          // Send a bounded category, never raw parser messages or CSS values.
          var unsupportedStyle = /^Attempting to parse an unsupported (?:color|image) function\b/.test(message);
          fail(allowed.indexOf(message) >= 0 ? message : unsupportedStyle ? 'unsupported-style' : 'capture-failed');
        } finally {
          state.rendering = false;
          state.screenshotJob?.resume?.();
        }
      }
    }

    function elementTarget(element) {
      var target = {};
      var elementId = null;
      if (customGetElementId) {
        try {
          elementId = safeId(customGetElementId(element));
        } catch (error) {
          elementId = null;
        }
      }
      if (!elementId) {
        elementId = safeId(element.getAttribute && element.getAttribute('data-catsco-annotation-id'))
          ?? safeId(element.id);
      }
      if (elementId) target.element_id = elementId;
      var selector = selectorFor(element);
      if (selector) target.selector = selector;
      var nearby = nearbyTextSnippet(element);
      if (nearby) target.nearby_text = nearby;
      var rect = element.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.height > 0) {
        var visibleRect = normalizedViewportRect(rect);
        // Rect is auxiliary evidence only: keep it when any part of the
        // element is visible, otherwise send the anchor alone.
        if (visibleRect) {
          target.rect = visibleRect;
          target.coordinate_space = 'viewport';
          target.viewport = viewportEvidence();
        }
      }
      if (!target.element_id && !target.selector) return null;
      return target;
    }

    function emitElement(element) {
      if (isSensitiveSubtreeRoot(element)) return false;
      var target = elementTarget(element);
      if (!target) return false;
      return sendSelection({
        id: 'anno-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8),
        kind: 'element',
        label: elementLabel(element),
        target: target,
      });
    }

    function emitText() {
      var selection = window.getSelection && window.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false;
      var target = extractTextTarget(selection);
      if (!target) return false;
      var ok = sendSelection({
        id: 'anno-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8),
        kind: 'text',
        label: textLabel(target.text),
        target: target,
      });
      if (ok && selection.removeAllRanges) selection.removeAllRanges();
      return ok;
    }

    function emitRegion(rect) {
      return sendSelection({
        id: 'anno-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8),
        kind: 'region',
        label: regionLabel(rect),
        target: {
          rect: rect,
          coordinate_space: 'viewport',
          viewport: viewportEvidence(),
        },
      });
    }

    var modeHints = {
      select: '点击元素或拖框选择，Esc 退出',
      element: '元素标注：点击要标注的元素',
      text: '文本标注：选中要标注的文本',
      region: '区域标注：拖拽框选一个区域',
      off: '',
    };

    function activeOverlay() {
      if (!state.overlay) state.overlay = createOverlay();
      return state.overlay;
    }

    function teardownOverlay() {
      if (state.overlay) {
        state.overlay.remove();
        state.overlay = null;
      }
      state.lastElement = null;
      state.regionDrag = null;
      if (state.selectGesture) state.suppressNextClick = true;
      if (state.selectGesture) releaseGesturePointer(state.selectGesture);
      state.selectGesture = null;
      state.selectionRect = null;
    }

    function clearSelection() {
      try {
        var selection = window.getSelection && window.getSelection();
        if (selection && typeof selection.removeAllRanges === 'function') selection.removeAllRanges();
      } catch (error) {
        // Some embedded runtimes do not expose an editable Selection.
      }
    }

    function handleMode(mode) {
      document.documentElement.classList.toggle('catsco-annotation-select-surface', mode === 'select');
      if (mode === 'select') document.addEventListener('wheel', onSelectWheel, { capture: true, passive: false });
      else document.removeEventListener('wheel', onSelectWheel, true);
      if (state.mode !== mode) { clearSelection(); invalidateScreenshot(); }
      state.mode = mode;
      if (mode === 'select') preloadRenderer();
      teardownOverlay();
      if (mode !== 'off') {
        activeOverlay().setBadge(modeHints[mode] || '');
      }
    }

    function showSelectionRect(rect) {
      state.selectionRect = rect;
      activeOverlay().setBadge('');
      activeOverlay().setHighlight({
        left: rect.x * window.innerWidth, top: rect.y * window.innerHeight,
        width: rect.width * window.innerWidth, height: rect.height * window.innerHeight,
      });
    }

    function consumeGestureEvent(event) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }

    function selectableElementBounds(element, env) {
      if (element?.nodeType !== 1 || !element.isConnected || isSensitiveSubtreeRoot(element)
        || ['HTML', 'BODY', 'IFRAME', 'FRAME', 'EMBED', 'OBJECT'].includes(element.tagName)) return null;
      var bounds = element.getBoundingClientRect();
      var visible = normalizedViewportRect(bounds, env);
      // Large layout surfaces can still be marked with an explicit drag.
      return visible && visible.width * visible.height < 0.65 ? bounds : null;
    }

    // Only the outer document receives gestures. Probe the actual stacking
    // order synchronously so a dialog above a frame always wins. Never forward
    // events to the app, including when the embedded document is inaccessible.
    function frameAtPoint(x, y) {
      if (!document.getElementsByTagName('iframe').length || !document.elementFromPoint) return null;
      document.documentElement.classList.add('catsco-annotation-probe');
      try {
        var hit = document.elementFromPoint(x, y);
        return hit?.tagName === 'IFRAME' ? hit : null;
      } finally {
        document.documentElement.classList.remove('catsco-annotation-probe');
      }
    }

    // Selection and scrolling must hit the same child, including scaled and
    // padded frames. Match the depth limit used by screenshotPlan.
    function embeddedHit(frame, x, y, depth) {
      if (depth >= 3 || isSensitiveSubtreeRoot(frame)) return null;
      var doc;
      try { doc = frame.contentDocument; } catch (error) { return null; }
      if (!doc?.defaultView || !doc.elementFromPoint || !frame.offsetWidth || !frame.offsetHeight) return null;
      var { left, top, width, height } = frameViewportBox(frame, frame.getBoundingClientRect());
      if (x < left || y < top || x >= left + width || y >= top + height) return null;
      var env = screenshotEnvironment(doc.defaultView);
      var cx = (x - left) * env.width / width, cy = (y - top) * env.height / height;
      return { hit: doc.elementFromPoint(cx, cy), doc, env, cx, cy, left, top, width, height };
    }

    // The click shield on iframes also intercepts native wheel scrolling.
    // Move only the scroll container, never dispatch input to app controls.
    // At an edge, let the next ancestor (ultimately the browser) take over.
    function scrollEmbedded(frame, x, y, depth, horizontal, delta, unit) {
      var point = embeddedHit(frame, x, y, depth);
      if (!point) return false;
      var { hit, doc, cx, cy } = point;
      if (hit?.tagName === 'IFRAME' && scrollEmbedded(hit, cx, cy, depth + 1, horizontal, delta, unit)) return true;
      var root = doc.scrollingElement;
      var offset = horizontal ? 'scrollLeft' : 'scrollTop';
      for (var node = hit || root; node; node = node.parentElement) {
        var size = horizontal ? node.clientWidth : node.clientHeight;
        var extent = horizontal ? node.scrollWidth : node.scrollHeight;
        if (!size || extent <= size) continue;
        var style = doc.defaultView.getComputedStyle(node);
        var overflow = horizontal ? style.overflowX : style.overflowY;
        if (overflow === 'hidden' || overflow === 'clip') continue;
        if (node !== root && !['auto', 'scroll', 'overlay'].includes(overflow)) continue;
        var step = unit === 2 ? size : unit === 1 ? parseFloat(style.lineHeight) || 16 : 1;
        var before = node[offset];
        node.scrollBy({ [horizontal ? 'left' : 'top']: delta * step, behavior: 'instant' });
        if (node[offset] !== before) {
          cancelGesture();
          if (state.selectionRect) onCaptureEnvironmentChanged();
          else state.overlay?.setHighlight(null);
          return true;
        }
        var chain = horizontal ? style.overscrollBehaviorX : style.overscrollBehaviorY;
        if (chain === 'contain' || chain === 'none') return true;
      }
      return false;
    }

    function onSelectWheel(event) {
      if (state.mode !== 'select' || event.defaultPrevented || event.ctrlKey || event.metaKey) return;
      var frame = frameAtPoint(event.clientX, event.clientY);
      if (!frame) return;
      var horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
      var delta = horizontal ? event.deltaX : event.deltaY;
      if (delta && scrollEmbedded(frame, event.clientX, event.clientY, 0, horizontal || event.shiftKey, delta, event.deltaMode)) {
        consumeGestureEvent(event);
      }
    }

    // A child's selector does not identify anything in the outer document.
    // Return only the visible rectangle in the parent's coordinates, clipping
    // at every frame edge.
    function embeddedBounds(frame, x, y, depth) {
      var point = embeddedHit(frame, x, y, depth);
      if (!point) return null;
      var { hit, env, cx, cy, left, top, width, height } = point;
      // A date picker often has separate text and SVG children. Match the
      // whole interactive control, without promoting sensitive descendants.
      if (isSensitiveSubtreeRoot(hit)) return null;
      if (hit && hit.tagName !== 'IFRAME') {
        var control = hit.closest('button, [role="button"], [role="combobox"]');
        if (control && control !== hit && selectableElementBounds(control, env)) hit = control;
      }
      var bounds = hit?.tagName === 'IFRAME' ? embeddedBounds(hit, cx, cy, depth + 1) : selectableElementBounds(hit, env);
      var visible = bounds && normalizedViewportRect(bounds, env);
      return visible && { left: left + visible.x * width, top: top + visible.y * height,
        width: visible.width * width, height: visible.height * height };
    }

    function selectAtPoint(element, x, y, hover) {
      var frame = frameAtPoint(x, y);
      var bounds = frame ? embeddedBounds(frame, x, y, 0) : selectableElementBounds(element);
      if (hover) {
        state.overlay.setHighlight(bounds);
        return;
      }
      if (bounds) {
        var rect = frame && normalizedViewportRect(bounds);
        if (frame ? rect && emitRegion(rect) : emitElement(element)) return;
      }
      activeOverlay().setHighlight(null);
      activeOverlay().setBadge(isSensitiveSubtreeRoot(element) ? '敏感控件不可标注' : '这里请拖框选择，Esc 退出');
    }

    var suppressCompatibilityMouse = false;
    var mousePointer = null;

    function releaseGesturePointer(gesture) {
      try { gesture.pointerTarget?.releasePointerCapture?.(gesture.pointerId); } catch (error) { /* capture already lost */ }
    }

    function cancelGesture(event) {
      var gesture = state.selectGesture;
      if (!gesture && !state.regionDrag) return;
      if (event && Number.isFinite(event.pointerId) && Number.isFinite(gesture?.pointerId)
        && event.pointerId !== gesture.pointerId) return;
      state.selectGesture = null;
      state.regionDrag = null;
      state.suppressNextClick = true;
      if (gesture) releaseGesturePointer(gesture);
      if (state.overlay) {
        state.overlay.setHighlight(null);
        state.overlay.setBadge(modeHints[state.mode] || '');
      }
    }

    function onSelectStart(event) {
      if (event.type === 'mousedown' && suppressCompatibilityMouse) {
        if (state.mode === 'select' || state.suppressNextClick) consumeGestureEvent(event);
        return;
      }
      // A new ordinary gesture cannot accidentally inherit a canceled
      // annotation's pending click suppression after mode has turned off.
      state.suppressNextClick = false;
      if (state.mode !== 'select' || event.button !== 0) return;
      consumeGestureEvent(event);
      state.selectionRect = null;
      state.selectGesture = {
        startX: event.clientX, startY: event.clientY, element: event.target,
        session: state.session, request: state.connectRequestId, page: currentPage(revision),
      };
      if (event.type === 'mousedown' && mousePointer) {
        state.selectGesture.pointerId = mousePointer.id;
        state.selectGesture.pointerTarget = mousePointer.target;
        try { mousePointer.target.setPointerCapture?.(mousePointer.id); } catch (error) { /* pointer already released */ }
      }
    }

    function onSelectMove(event) {
      if (state.mode !== 'select') return;
      if (!state.selectGesture) {
        // Moving between embedded controls does not fire a new mouseover on
        // the outer document, since the frame itself is pointer-transparent.
        if (document.getElementsByTagName('iframe').length) onHover(event);
        return;
      }
      consumeGestureEvent(event);
      var gesture = state.selectGesture;
      if (Math.max(Math.abs(event.clientX - gesture.startX), Math.abs(event.clientY - gesture.startY)) <= MIN_REGION_PX) return;
      activeOverlay().setHighlight({
        left: Math.min(gesture.startX, event.clientX), top: Math.min(gesture.startY, event.clientY),
        width: Math.abs(event.clientX - gesture.startX), height: Math.abs(event.clientY - gesture.startY),
      }, true);
    }

    function onSelectEnd(event) {
      if (state.mode !== 'select' || event.button !== 0 || !state.selectGesture) return;
      consumeGestureEvent(event);
      var gesture = state.selectGesture;
      state.selectGesture = null;
      releaseGesturePointer(gesture);
      state.suppressNextClick = true;
      var page = currentPage(revision);
      if (!page || !gesture.page || gesture.session !== state.session || gesture.request !== state.connectRequestId
        || page.path !== gesture.page.path || (page.revision || '') !== (gesture.page.revision || '')) return;
      // Use the actual release coordinates, not a potentially lagging move.
      var dx = Math.abs(event.clientX - gesture.startX);
      var dy = Math.abs(event.clientY - gesture.startY);
      if (Math.max(dx, dy) > MIN_REGION_PX) {
        var rect = normalizedViewportRect({
          left: Math.min(gesture.startX, event.clientX), top: Math.min(gesture.startY, event.clientY),
          width: dx, height: dy,
        });
        if (rect) emitRegion(rect); // a zero-area drag is not an element click
        return;
      }
      selectAtPoint(gesture.element, gesture.startX, gesture.startY, false);
    }

    function onPointerControl(event) {
      if (event.type === 'pointerdown' && state.mode !== 'select') {
        suppressCompatibilityMouse = false;
        state.suppressNextClick = false;
      }
      if (event.type === 'pointerdown' && event.pointerType === 'mouse') suppressCompatibilityMouse = false;
      if (state.mode !== 'select') return;
      // Mouse keeps its compatibility mousedown path, with capture acquired
      // there. Touch and pen use pointer coordinates for the whole gesture.
      event.stopImmediatePropagation();
      if (!event.pointerType) return;
      if (event.pointerType === 'mouse') {
        if (event.type === 'pointerdown') mousePointer = { id: event.pointerId, target: event.target };
        else if (event.type === 'pointerup' && state.selectGesture?.pointerId === event.pointerId) {
          onSelectEnd(event);
          suppressCompatibilityMouse = true;
          mousePointer = null;
        }
        return;
      }
      event.preventDefault();
      suppressCompatibilityMouse = true;
      if (event.type === 'pointerdown') {
        if (state.selectGesture || event.isPrimary === false) return;
        onSelectStart(event);
        if (state.selectGesture) {
          state.selectGesture.pointerId = event.pointerId;
          state.selectGesture.pointerTarget = event.target;
          try { event.target.setPointerCapture?.(event.pointerId); } catch (error) { /* detached target */ }
        }
      } else if (state.selectGesture?.pointerId === event.pointerId) {
        if (event.type === 'pointermove') onSelectMove(event);
        else if (event.type === 'pointerup') onSelectEnd(event);
      }
    }

    function onAuxClick(event) {
      if (state.mode === 'select' || state.suppressNextClick) consumeGestureEvent(event);
    }

    function onHover(event) {
      if (state.mode !== 'element' && state.mode !== 'select') return;
      if (state.mode === 'select' && (state.selectGesture || state.selectionRect)) return;
      var element = event.target;
      if (!(element instanceof Element) || isSensitiveSubtreeRoot(element)) {
        state.overlay.setHighlight(null);
        state.lastElement = null;
        return;
      }
      if (state.mode === 'select') {
        selectAtPoint(element, event.clientX, event.clientY, true);
        return;
      }
      var bounds = element.getBoundingClientRect();
      state.lastElement = bounds ? element : null;
      state.overlay.setHighlight(bounds);
    }

    function onClick(event) {
      if (state.suppressNextClick) {
        state.suppressNextClick = false;
        consumeGestureEvent(event);
        return;
      }
      if (state.mode !== 'element' && state.mode !== 'select') return;
      if (state.mode === 'select') consumeGestureEvent(event);
      else {
        event.preventDefault();
        event.stopPropagation();
      }
      if (!event.target || !(event.target instanceof Element)) return;
      if (isSensitiveSubtreeRoot(event.target)) {
        state.overlay.setBadge('敏感控件不可标注');
        return;
      }
      if (state.mode === 'select') {
        selectAtPoint(event.target, event.clientX, event.clientY, false);
        return;
      }
      emitElement(event.target);
    }

    function onMouseUpText(event) {
      if (state.mode !== 'text') return;
      var selection = window.getSelection && window.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
      if (isSensitiveSubtreeRoot(selection.anchorNode && selection.anchorNode.parentElement)) return;
      emitText();
    }

    function onRegionStart(event) {
      if (state.mode !== 'region' || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      state.regionDrag = { startX: event.clientX, startY: event.clientY };
      state.overlay.setBadge('区域标注：拖拽框选一个区域');
    }

    function onRegionMove(event) {
      if (state.mode !== 'region' || !state.regionDrag) return;
      event.preventDefault();
      event.stopPropagation();
      state.regionDrag.currentX = event.clientX;
      state.regionDrag.currentY = event.clientY;
      var width = window.innerWidth || 1;
      var height = window.innerHeight || 1;
      var left = Math.min(state.regionDrag.startX, state.regionDrag.currentX);
      var top = Math.min(state.regionDrag.startY, state.regionDrag.currentY);
      var rectWidth = Math.abs(state.regionDrag.currentX - state.regionDrag.startX);
      var rectHeight = Math.abs(state.regionDrag.currentY - state.regionDrag.startY);
      state.overlay.setHighlight({
        left: left,
        top: top,
        width: rectWidth,
        height: rectHeight,
      });
    }

    function onRegionEnd(event) {
      if (state.mode !== 'region' || !state.regionDrag) return;
      event.preventDefault();
      event.stopPropagation();
      var width = window.innerWidth || 1;
      var height = window.innerHeight || 1;
      // The release point is the mouseup event's own coordinates (the last
      // mousemove may lag behind it); clamp both ends into the viewport
      // before the size threshold and the normalized rect.
      var startX = Math.max(0, Math.min(state.regionDrag.startX, width));
      var startY = Math.max(0, Math.min(state.regionDrag.startY, height));
      var endX = Number.isFinite(event.clientX)
        ? Math.max(0, Math.min(event.clientX, width))
        : Math.max(0, Math.min(state.regionDrag.currentX ?? startX, width));
      var endY = Number.isFinite(event.clientY)
        ? Math.max(0, Math.min(event.clientY, height))
        : Math.max(0, Math.min(state.regionDrag.currentY ?? startY, height));
      var left = Math.min(startX, endX);
      var top = Math.min(startY, endY);
      var dragRect = {
        left: left,
        top: top,
        width: Math.abs(endX - startX),
        height: Math.abs(endY - startY),
      };
      state.regionDrag = null;
      state.overlay.setHighlight(null);
      if (dragRect.width < MIN_REGION_PX || dragRect.height < MIN_REGION_PX) {
        state.overlay.setBadge('拖拽范围太小，请框选一个更大的区域');
        return;
      }
      var normalized = normalizedViewportRect(dragRect);
      if (!normalized) {
        // Degenerate after viewport clamping (e.g. drag entirely outside).
        state.overlay.setBadge('拖拽范围太小，请框选一个更大的区域');
        return;
      }
      emitRegion(normalized);
    }

    function onKeydown(event) {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
      if (state.mode === 'select') {
        consumeGestureEvent(event);
        invalidateScreenshot();
        handleMode('off');
        post({
          type: TYPE_MODE, contract_version: BRIDGE_CONTRACT, session_id: state.session,
          mode: 'off', page: currentPage(revision),
        });
        return;
      }
      // Legacy explicit modes retain their previous Escape behavior.
      teardownOverlay();
      clearSelection();
      if (state.mode !== 'off') activeOverlay().setBadge(modeHints[state.mode] || '');
    }

    function onUrlChanged() {
      invalidateScreenshot();
      // SPA navigations inside the app invalidate the previous document:
      // any hover/drag/DOM selection is dropped and the host learns the new
      // page. A stale selection must not be submitted with a newer revision.
      teardownOverlay();
      clearSelection();
      // Point-backs were anchored against the previous document; they are
      // meaningless on a new page.
      clearReplies();
      if (state.mode !== 'off') activeOverlay().setBadge(modeHints[state.mode] || '');
      sendPageChanged();
    }

    // ---- Agent point-back (reply.v1) ----
    // The agent names a target captured earlier (element_id / selector) or
    // a viewport region; the SDK resolves it inside the app DOM and draws a
    // passive highlight the user can see. Reply overlays never intercept
    // input and expire on their own.
    function dropReply(requestId) {
      var entry = state.replyOverlays.get(requestId);
      if (!entry) return;
      state.replyOverlays.delete(requestId);
      if (entry.timer) clearTimeout(entry.timer);
      if (entry.box) entry.box.remove();
      if (entry.note) entry.note.remove();
    }

    function clearReplies() {
      Array.from(state.replyOverlays.keys()).forEach(dropReply);
    }

    // Locate the element for element_id / selector. element_id is resolved
    // by exact attribute or DOM id match (querySelectorAll would need CSS
    // escaping for arbitrary id bytes; an exact-compare scan cannot be
    // tricked into matching another element).
    function resolveReplyElement(target) {
      if (target.element_id) {
        var byId = document.getElementById(target.element_id);
        if (byId) return byId;
        var marked = document.querySelectorAll('[data-catsco-annotation-id]');
        for (var i = 0; i < marked.length; i++) {
          if (marked[i].getAttribute('data-catsco-annotation-id') === target.element_id) return marked[i];
        }
      }
      if (target.selector) {
        try {
          var found = document.querySelector(target.selector);
          if (found) return found;
        } catch (error) {
          return null;
        }
      }
      return null;
    }

    function replyTargetRect(target) {
      var element = resolveReplyElement(target);
      if (element && typeof element.getBoundingClientRect === 'function') {
        var rect = element.getBoundingClientRect();
        if (rect && rect.width > 0 && rect.height > 0) {
          return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
        }
      }
      // Fall back to the viewport-normalized region the agent supplied.
      if (target.rect && target.coordinate_space === 'viewport') {
        return {
          left: target.rect.x * window.innerWidth,
          top: target.rect.y * window.innerHeight,
          width: target.rect.width * window.innerWidth,
          height: target.rect.height * window.innerHeight,
        };
      }
      return null;
    }

    function paintReplyOverlay(entry, rect) {
      entry.box.style.left = rect.left + 'px';
      entry.box.style.top = rect.top + 'px';
      entry.box.style.width = rect.width + 'px';
      entry.box.style.height = rect.height + 'px';
      if (entry.note) {
        var noteTop = rect.top - 34;
        if (noteTop < 4) noteTop = rect.top + rect.height + 6;
        entry.note.style.left = Math.max(4, rect.left) + 'px';
        entry.note.style.top = noteTop + 'px';
      }
    }

    // position:fixed rects go stale the moment the frame scrolls or
    // resizes. Re-resolve each live reply target so the highlight tracks
    // the element; targets that stopped resolving are dropped.
    function repositionReplies() {
      Array.from(state.replyOverlays.entries()).forEach(function (pair) {
        var rect = replyTargetRect(pair[1].target);
        if (!rect) {
          dropReply(pair[0]);
          return;
        }
        paintReplyOverlay(pair[1], rect);
      });
    }

    function onReply(payload) {
      var requestId = typeof payload.request_id === 'string' ? payload.request_id : '';
      var target = isPlainObject(payload.target) ? payload.target : null;
      var rect = target ? replyTargetRect(target) : null;
      post({
        type: TYPE_REPLY_ACK,
        contract_version: BRIDGE_CONTRACT,
        session_id: state.session,
        request_id: requestId,
        resolved: Boolean(rect),
        reason: rect ? '' : 'target-unresolved',
      });
      if (!rect || !requestId) return;

      dropReply(requestId);
      if (state.replyOverlays.size >= MAX_REPLIES) {
        dropReply(state.replyOverlays.keys().next().value);
      }
      ensureStyleContainer();
      var box = document.createElement('div');
      box.className = 'catsco-annotation-reply';
      var note = null;
      var noteText = clippedSnippet(payload.note, MAX_LABEL_CHARS);
      if (noteText) {
        note = document.createElement('div');
        note.className = 'catsco-annotation-reply-note';
        note.textContent = noteText;
      }
      var entry = { box: box, note: note, target: target, timer: null };
      paintReplyOverlay(entry, rect);
      document.body.appendChild(box);
      if (note) document.body.appendChild(note);
      entry.timer = setTimeout(function () { dropReply(requestId); }, REPLY_TTL_MS);
      state.replyOverlays.set(requestId, entry);
    }

    function onMessage(event) {
        if (event.data && event.data.type === TYPE_COMPOSE_ACK) {
          if (event.origin === parentOrigin && event.data.contract_version === BRIDGE_CONTRACT) {
            handleComposeAck(event.data);
          }
          return;
        }
      if (state.disposed) return;
      if (event.origin !== parentOrigin) return;
      if (event.source !== window.parent) return;
      var payload = event.data;
      if (!isPlainObject(payload)) return;
      if (payload.contract_version !== BRIDGE_CONTRACT) return;
      if (payload.type === TYPE_CONNECT) {
        // A connect re-binds the frame to a fresh session; older state dies.
        // The host-minted request_id is echoed in ready so the host can
        // bind the handshake reply to the exact connect it sent.
        if (!validConnect(payload)) return;
        var changed = state.session !== payload.session_id || state.connectRequestId !== payload.request_id;
        if (changed) {
          invalidateScreenshot();
          // Reset BEFORE ready: a synchronous test/host can immediately
          // send mode from its ready callback, which must not be overwritten.
          handleMode('off');
          clearSelection();
          clearReplies();
        }
        state.session = payload.session_id;
        state.connectRequestId = payload.request_id;
        sendReady(state.session);
        return;
      }
      if (!state.session || payload.session_id !== state.session) return;
      if (payload.type === TYPE_SCREENSHOT_REQUEST) { onScreenshotRequest(payload); return; }
      if (payload.type === TYPE_SCREENSHOT_CANCEL) {
        if (state.screenshotJob && state.screenshotJob.request === payload.request_id) cancelScreenshot('canceled');
        return;
      }
      if (payload.type === TYPE_MODE) {
        if (typeof payload.mode === 'string' && modeHints[payload.mode] !== undefined) {
          handleMode(payload.mode);
        }
      }
      if (payload.type === TYPE_REPLY) { onReply(payload); return; }
    }

    function onPageHide() {
      invalidateScreenshot();
      handleMode('off');
      clearSelection();
      clearReplies();
      state.session = null;
      state.connectRequestId = null;
    }

    // Navigation notifications come from the module-level shared history
    // dispatcher; this instance only registers/unregisters its handler.
    registerInstance(onUrlChanged);

    document.addEventListener('pointerdown', onPointerControl, true);
    document.addEventListener('pointermove', onPointerControl, true);
    document.addEventListener('pointerup', onPointerControl, true);
    document.addEventListener('pointercancel', cancelGesture, true);
    document.addEventListener('lostpointercapture', cancelGesture, true);
    window.addEventListener('blur', cancelGesture);
    document.addEventListener('mousedown', onSelectStart, true);
    document.addEventListener('mousemove', onSelectMove, true);
    document.addEventListener('mouseup', onSelectEnd, true);
    document.addEventListener('dblclick', onAuxClick, true);
    document.addEventListener('auxclick', onAuxClick, true);
    document.addEventListener('mouseover', onHover, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('mousedown', onRegionStart, true);
    document.addEventListener('mousemove', onRegionMove, true);
    document.addEventListener('mouseup', onRegionEnd, true);
    document.addEventListener('mouseup', onMouseUpText);
    document.addEventListener('keydown', onKeydown);
    window.addEventListener('message', onMessage);
    window.addEventListener('popstate', onUrlChanged);
    window.addEventListener('hashchange', onUrlChanged);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('scroll', onCaptureEnvironmentChanged, true);
    window.addEventListener('resize', onCaptureEnvironmentChanged);

    var instance = {
      setRevision(nextRevision) {
        if (state.disposed) return;
        // A real revision change is a document change: run the same
        // invalidation as navigation so a region drag started under the old
        // revision cannot be released as a target stamped with the new one
        // (hover/selection state is dropped too, and the mode badge
        // re-arms). No-op when the effective page is unchanged.
        var previousPage = currentPage(revision);
        revision = nextRevision;
        var nextPage = currentPage(revision);
        var changed = !previousPage || !nextPage
          || previousPage.path !== nextPage.path
          || (previousPage.revision || '') !== (nextPage.revision || '');
        if (changed) {
          onUrlChanged();
        } else {
          sendPageChanged();
        }
      },
      mode() { return state.mode; },
      // The gateway bootstraps the instance itself (the application never calls
      // create()), so the ack callback cannot be supplied up front. Let the
      // application register it on the instance it got from instance().
      onComposeAck(handler) {
        composeAckHandler = typeof handler === 'function' ? handler : null;
      },
      proposeCompose: proposeCompose,
      dispose() {
        if (state.disposed) return;
        invalidateScreenshot();
        state.disposed = true;
        state.mode = 'off';
        document.documentElement.classList.remove('catsco-annotation-select-surface');
        document.removeEventListener('wheel', onSelectWheel, true);
        teardownOverlay();
        clearSelection();
        clearReplies();
        document.removeEventListener('pointerdown', onPointerControl, true);
        document.removeEventListener('pointermove', onPointerControl, true);
        document.removeEventListener('pointerup', onPointerControl, true);
        document.removeEventListener('pointercancel', cancelGesture, true);
        document.removeEventListener('lostpointercapture', cancelGesture, true);
        window.removeEventListener('blur', cancelGesture);
        document.removeEventListener('mousedown', onSelectStart, true);
        document.removeEventListener('mousemove', onSelectMove, true);
        document.removeEventListener('mouseup', onSelectEnd, true);
        document.removeEventListener('dblclick', onAuxClick, true);
        document.removeEventListener('auxclick', onAuxClick, true);
        document.removeEventListener('mouseover', onHover, true);
        document.removeEventListener('click', onClick, true);
        document.removeEventListener('mousedown', onRegionStart, true);
        document.removeEventListener('mousemove', onRegionMove, true);
        document.removeEventListener('mouseup', onRegionEnd, true);
        document.removeEventListener('mouseup', onMouseUpText);
        document.removeEventListener('keydown', onKeydown);
        window.removeEventListener('message', onMessage);
        window.removeEventListener('popstate', onUrlChanged);
        window.removeEventListener('hashchange', onUrlChanged);
        window.removeEventListener('pagehide', onPageHide);
        window.removeEventListener('scroll', onCaptureEnvironmentChanged, true);
        window.removeEventListener('resize', onCaptureEnvironmentChanged);
        unregisterInstance(onUrlChanged);
        state.session = null;
        // Drop any in-flight compose bookkeeping: after dispose the instance no
        // longer listens, so a late ack could never be matched anyway, and the
        // map would otherwise pin request ids for the life of the page.
        state.composeRequests.clear();
        liveInstances.delete(instance);
        if (singleton === instance) {
          singleton = null;
          bootstrapStopped = true;
          stopBootstrap(); // disposing must not silently resurrect a channel
        }
      },
    };
    liveInstances.set(instance, {
      parentOrigin: parentOrigin,
      onMessage: onMessage,
      configure(config) {
        // Explicit configuration upgrades the automatic instance in place.
        if (Object.prototype.hasOwnProperty.call(config, 'getElementId')) {
          customGetElementId = typeof config.getElementId === 'function' ? config.getElementId : null;
        }
        if (Object.prototype.hasOwnProperty.call(config, 'revision')) instance.setRevision(config.revision);
      },
    });
    return instance;
  }

  window.CatsCoAnnotations = {
    create: createConfigured,
    bootstrapAttribute: bootstrapAttribute,
    // The gateway bootstraps the instance for a framed application, so the
    // application never calls create() and has no other way to reach the live
    // instance. Without this the compose channel is unreachable from the
    // application side: it cannot guess the host origin either, because the
    // host runs on a different domain than the application.
    instance() {
      // The gateway bootstraps the instance, which registers it as the
      // singleton. An application that called create() itself is not the
      // singleton, so fall back to the sole live instance — unambiguous, and
      // null when several exist (multi-instance documents are supported).
      if (singleton && liveInstances.has(singleton)) {
        return liveInstances.get(singleton).disposed ? null : singleton;
      }
      if (liveInstances.size !== 1) return null;
      var only = Array.from(liveInstances.keys())[0];
      return liveInstances.get(only).disposed ? null : only;
    },
    dispose() {
      bootstrapStopped = true;
      stopBootstrap();
      Array.from(liveInstances.keys()).forEach(function (instance) { instance.dispose(); });
    },
    runtimeVersion: 'annotations-v1',
    bridgeContract: BRIDGE_CONTRACT,
    types: {
      connect: TYPE_CONNECT,
      ready: TYPE_READY,
      mode: TYPE_MODE,
      target: TYPE_TARGET,
      page: TYPE_PAGE,
      screenshotRequest: TYPE_SCREENSHOT_REQUEST,
      screenshotResult: TYPE_SCREENSHOT_RESULT,
      screenshotCancel: TYPE_SCREENSHOT_CANCEL,
      compose: TYPE_COMPOSE,
      composeAck: TYPE_COMPOSE_ACK,
      reply: TYPE_REPLY,
      replyAck: TYPE_REPLY_ACK,
    },
  };
  bootstrapAttribute(originsAttribute);
})();
