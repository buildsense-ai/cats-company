import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import MobilePdfPreview from './mobile-pdf-preview';

async function flushAsync() {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('MobilePdfPreview', () => {
  let container;
  let root;
  let getContext;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({});
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    getContext.mockRestore();
    container.remove();
  });

  function createPdfFixture(pageCount = 3, dimensions = { width: 600, height: 800 }) {
    const renderTasks = [];
    const page = {
      getViewport: vi.fn(({ scale }) => ({ width: dimensions.width * scale, height: dimensions.height * scale })),
      getTextContent: vi.fn().mockResolvedValue({
        items: [
          { str: 'Accessible PDF heading', hasEOL: true },
          { str: 'Readable page text', hasEOL: false },
        ],
      }),
      streamTextContent: vi.fn(() => ({ source: 'streamed text' })),
      render: vi.fn(() => {
        const task = { promise: Promise.resolve(), cancel: vi.fn() };
        renderTasks.push(task);
        return task;
      }),
    };
    const document = {
      numPages: pageCount,
      getPage: vi.fn().mockResolvedValue(page),
      destroy: vi.fn(),
    };
    return { document, page, renderTasks };
  }

  async function scrollToPage(number) {
    const viewport = container.querySelector('.v3-mobile-pdf-viewport');
    const pages = [...viewport.querySelectorAll('.v3-mobile-pdf-page')];
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 400 });
    pages.forEach((page, index) => Object.defineProperties(page, {
      offsetTop: { configurable: true, get: () => index * (parseFloat(pages[0].style.height) + 12) },
      offsetHeight: { configurable: true, get: () => parseFloat(page.style.height) },
    }));
    await act(async () => {
      viewport.scrollTop = pages[number - 1].offsetTop;
      Simulate.scroll(viewport);
      await flushAsync();
    });
    return viewport;
  }

  it('scrolls between pages and keeps the page and zoom when toggling annotation', async () => {
    const fixture = createPdfFixture();
    const loadDocument = vi.fn().mockResolvedValue(fixture.document);

    await act(async () => {
      root.render(<MobilePdfPreview url="/uploads/report.pdf" loadDocument={loadDocument} />);
      await flushAsync();
    });

    expect(loadDocument).toHaveBeenCalledWith(
      '/uploads/report.pdf',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(container.querySelector('.v3-mobile-pdf-page-count').textContent).toBe('1 / 3');
    expect(fixture.document.getPage).toHaveBeenCalledWith(1);
    expect(container.querySelector('canvas').getAttribute('aria-hidden')).toBe('true');

    const textLayer = container.querySelector('.v3-mobile-pdf-text-layer');
    expect(textLayer.getAttribute('role')).toBe('document');
    expect(textLayer.getAttribute('aria-label')).toBe('PDF 第 1 页，共 3 页');
    expect(textLayer.textContent).toContain('Accessible PDF heading');
    expect(textLayer.textContent).toContain('Readable page text');

    const accessibleLink = container.querySelector('.v3-mobile-pdf-accessible-link');
    expect(accessibleLink.getAttribute('href')).toBe('/uploads/report.pdf');
    expect(accessibleLink.textContent).toContain('系统 PDF 阅读器');

    const viewport = container.querySelector('.v3-mobile-pdf-viewport');
    expect(viewport.getAttribute('role')).toBe('region');
    expect(viewport.getAttribute('aria-label')).toBe('PDF 页面滚动区域');
    expect(viewport.tabIndex).toBe(0);
    expect(viewport.getAttribute('aria-describedby')).toBeTruthy();

    expect(container.querySelector('button[aria-label="下一页"]')).toBeNull();
    expect(container.querySelectorAll('.v3-mobile-pdf-page')).toHaveLength(3);
    await scrollToPage(2);
    expect(container.querySelector('.v3-mobile-pdf-page-count').textContent).toBe('2 / 3');
    expect(fixture.document.getPage).toHaveBeenCalledWith(2);
    expect(container.querySelector('[aria-label="PDF 第 2 页，共 3 页"]')).not.toBeNull();

    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="放大"]'));
      await flushAsync();
    });
    expect(container.querySelector('.v3-mobile-pdf-zoom').textContent).toBe('125%');

    const canvas = container.querySelector('[data-file-annotation-page="2"]');
    const scrollPosition = viewport.scrollTop;
    for (const annotationMode of [true, false]) {
      await act(async () => {
        root.render(<MobilePdfPreview url="/uploads/report.pdf" loadDocument={loadDocument} annotationMode={annotationMode} />);
        await flushAsync();
      });
      expect(container.querySelector('[data-file-annotation-page="2"]')).toBe(canvas);
      expect(viewport.scrollTop).toBe(scrollPosition);
      expect(container.querySelector('.v3-mobile-pdf-page-count').textContent).toBe('2 / 3');
      expect(container.querySelector('.v3-mobile-pdf-zoom').textContent).toBe('125%');
    }
    expect(loadDocument).toHaveBeenCalledTimes(1);

    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="适应窗口"]'));
      await flushAsync();
    });
    expect(container.querySelector('.v3-mobile-pdf-zoom').textContent).toBe('100%');
    expect(container.querySelector('button[aria-label="适应窗口"]').disabled).toBe(true);
  });

  it('fits the whole page when preview height is the limiting dimension', async () => {
    const fixture = createPdfFixture(1, { width: 600, height: 800 });
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1024);
    const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(624);
    try {
      await act(async () => {
        root.render(<MobilePdfPreview url="/uploads/report.pdf" loadDocument={() => Promise.resolve(fixture.document)} />);
        await flushAsync();
      });
      const canvas = container.querySelector('canvas');
      expect(canvas.style.width).toBe('450px');
      expect(canvas.style.height).toBe('600px');
    } finally {
      width.mockRestore();
      height.mockRestore();
    }
  });

  it('keeps a normal page renderable at 300% in a tablet-width preview', async () => {
    const fixture = createPdfFixture(1, { width: 600, height: 800 });
    const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1024);

    try {
      await act(async () => {
        root.render(
          <MobilePdfPreview url="/uploads/report.pdf" loadDocument={() => Promise.resolve(fixture.document)} />,
        );
        await flushAsync();
      });
    } finally {
      clientWidth.mockRestore();
    }

    for (let step = 0; step < 8; step += 1) {
      await act(async () => {
        Simulate.click(container.querySelector('button[aria-label="放大"]'));
        await flushAsync();
      });
    }

    const canvas = container.querySelector('canvas');
    expect(container.querySelector('.v3-mobile-pdf-zoom').textContent).toBe('300%');
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(canvas.style.width).toBe('3000px');
    expect(canvas.style.height).toBe('4000px');
    expect(canvas.width * canvas.height).toBeLessThanOrEqual(8_000_000);
  });

  it('uses the PDF.js TextLayer implementation when the loader provides it', async () => {
    const fixture = createPdfFixture();
    const textLayerInstances = [];
    class FakeTextLayer {
      constructor({ textContentSource, container: layerContainer, viewport }) {
        this.textContentSource = textContentSource;
        this.container = layerContainer;
        this.viewport = viewport;
        this.cancel = vi.fn();
        textLayerInstances.push(this);
      }

      async render() {
        const paragraph = document.createElement('p');
        paragraph.textContent = 'Official PDF.js text layer';
        this.container.replaceChildren(paragraph);
      }
    }
    const loadingTask = { promise: Promise.resolve(fixture.document), destroy: vi.fn() };
    const loadDocument = vi.fn().mockResolvedValue({ loadingTask, TextLayer: FakeTextLayer });

    await act(async () => {
      root.render(<MobilePdfPreview url="/uploads/report.pdf" loadDocument={loadDocument} />);
      await flushAsync();
    });

    expect(textLayerInstances).toHaveLength(1);
    expect(fixture.page.streamTextContent).toHaveBeenCalledWith({ includeMarkedContent: true });
    expect(container.querySelector('.v3-mobile-pdf-text-layer').textContent).toBe('Official PDF.js text layer');
    await act(async () => root.unmount());
    expect(textLayerInstances[0].cancel).toHaveBeenCalled();
    root = createRoot(container);
  });

  it('pans with one pointer and commits one render after a pinch ends', async () => {
    const fixture = createPdfFixture();
    const loadDocument = vi.fn().mockResolvedValue(fixture.document);

    await act(async () => {
      root.render(<MobilePdfPreview url="/uploads/report.pdf" loadDocument={loadDocument} />);
      await flushAsync();
    });

    const viewport = container.querySelector('.v3-mobile-pdf-viewport');
    viewport.scrollLeft = 40;
    viewport.scrollTop = 50;
    await act(async () => {
      Simulate.pointerDown(viewport, { pointerType: 'touch', pointerId: 1, clientX: 100, clientY: 100 });
      Simulate.pointerMove(viewport, { pointerType: 'touch', pointerId: 1, clientX: 70, clientY: 50 });
      Simulate.pointerUp(viewport, { pointerType: 'touch', pointerId: 1, clientX: 70, clientY: 50 });
    });
    expect(viewport.scrollLeft).toBe(70);
    expect(viewport.scrollTop).toBe(100);

    const renderCountBeforePinch = fixture.page.render.mock.calls.length;
    await act(async () => {
      Simulate.pointerDown(viewport, { pointerType: 'touch', pointerId: 1, clientX: 100, clientY: 100 });
      Simulate.pointerDown(viewport, { pointerType: 'touch', pointerId: 2, clientX: 200, clientY: 100 });
      Simulate.pointerMove(viewport, { pointerType: 'touch', pointerId: 2, clientX: 250, clientY: 100 });
    });

    expect(container.querySelector('.v3-mobile-pdf-zoom').textContent).toBe('100%');
    expect(container.querySelector('.v3-mobile-pdf-pages').style.transform).toBe('scale(1.5)');
    expect(fixture.page.render).toHaveBeenCalledTimes(renderCountBeforePinch);

    await act(async () => {
      Simulate.pointerUp(viewport, { pointerType: 'touch', pointerId: 2, clientX: 250, clientY: 100 });
      await flushAsync();
    });
    expect(container.querySelector('.v3-mobile-pdf-zoom').textContent).toBe('150%');
    expect(fixture.page.render).toHaveBeenCalledTimes(renderCountBeforePinch + 1);
  });

  it('resets tracked gesture state when pointer capture is lost unexpectedly', async () => {
    const fixture = createPdfFixture();

    await act(async () => {
      root.render(
        <MobilePdfPreview url="/uploads/report.pdf" loadDocument={() => Promise.resolve(fixture.document)} />,
      );
      await flushAsync();
    });

    const viewport = container.querySelector('.v3-mobile-pdf-viewport');
    const pages = container.querySelector('.v3-mobile-pdf-pages');
    viewport.scrollLeft = 30;
    viewport.scrollTop = 40;
    await act(async () => {
      Simulate.pointerDown(viewport, { pointerType: 'touch', pointerId: 1, clientX: 100, clientY: 100 });
      Simulate.pointerDown(viewport, { pointerType: 'touch', pointerId: 2, clientX: 200, clientY: 100 });
      Simulate.pointerMove(viewport, { pointerType: 'touch', pointerId: 2, clientX: 240, clientY: 100 });
    });
    expect(pages.style.transform).toBe('scale(1.4)');

    await act(async () => {
      Simulate.lostPointerCapture(viewport, { pointerType: 'touch', pointerId: 1 });
      Simulate.pointerMove(viewport, { pointerType: 'touch', pointerId: 1, clientX: 10, clientY: 10 });
    });

    expect(pages.style.transform).toBe('');
    expect(viewport.scrollLeft).toBe(30);
    expect(viewport.scrollTop).toBe(40);
  });

  it('cancels a pending PDF.js loading task and handles teardown rejection when the preview closes', async () => {
    const neverResolves = new Promise(() => {});
    const loadingTask = {
      promise: neverResolves,
      destroy: vi.fn().mockRejectedValue(new Error('worker teardown failed')),
    };
    const loadDocument = vi.fn().mockResolvedValue(loadingTask);

    await act(async () => {
      root.render(<MobilePdfPreview url="/uploads/slow.pdf" loadDocument={loadDocument} />);
      await flushAsync();
    });
    await act(async () => {
      root.unmount();
      await flushAsync();
    });
    expect(loadingTask.destroy).toHaveBeenCalledTimes(1);
    root = createRoot(container);
  });

  it('clears the previous canvas and text layer as soon as the URL changes', async () => {
    const firstFixture = createPdfFixture();
    const neverResolves = new Promise(() => {});
    const secondTask = { promise: neverResolves, destroy: vi.fn() };
    const loadDocument = vi.fn()
      .mockResolvedValueOnce(firstFixture.document)
      .mockResolvedValueOnce(secondTask);

    await act(async () => {
      root.render(<MobilePdfPreview url="/uploads/first.pdf" loadDocument={loadDocument} />);
      await flushAsync();
    });
    const canvas = container.querySelector('canvas');
    const textLayer = container.querySelector('.v3-mobile-pdf-text-layer');
    expect(canvas.width).toBeGreaterThan(0);
    expect(textLayer.textContent).toContain('Accessible PDF heading');

    await act(async () => {
      root.render(<MobilePdfPreview url="/uploads/slow-second.pdf" loadDocument={loadDocument} />);
      await flushAsync();
    });

    expect(canvas.width).toBe(0);
    expect(canvas.height).toBe(0);
    expect(canvas.style.width).toBe('0px');
    expect(canvas.style.height).toBe('0px');
    expect(textLayer.textContent).toBe('');
    expect(container.querySelector('[role="status"]').textContent).toContain('正在加载 PDF');
    expect(firstFixture.document.destroy).toHaveBeenCalledTimes(1);
  });

  it('keeps the first page visible while nearby pages load', async () => {
    const fixture = createPdfFixture();
    const pendingPage = new Promise(() => {});
    fixture.document.getPage.mockImplementation(number => number === 1 ? Promise.resolve(fixture.page) : pendingPage);

    await act(async () => {
      root.render(
        <MobilePdfPreview url="/uploads/report.pdf" loadDocument={() => Promise.resolve(fixture.document)} />,
      );
      await flushAsync();
    });

    const canvas = container.querySelector('canvas');
    const textLayer = container.querySelector('.v3-mobile-pdf-text-layer');
    expect(canvas.width).toBeGreaterThan(0);
    expect(textLayer.textContent).toContain('Accessible PDF heading');

    await scrollToPage(2);
    expect(fixture.document.getPage).toHaveBeenCalledWith(2);
    expect(canvas.dataset.fileAnnotationReady).toBe('true');
    expect(textLayer.textContent).toContain('Accessible PDF heading');
    expect(container.querySelector('[data-file-annotation-page="2"]').dataset.fileAnnotationReady).toBe('false');
  });

  it('keeps distant pages as placeholders until scrolling near them', async () => {
    const fixture = createPdfFixture(40);
    const loadDocument = () => Promise.resolve(fixture.document);
    await act(async () => {
      root.render(<MobilePdfPreview url="/uploads/report.pdf" loadDocument={loadDocument} />);
      await flushAsync();
    });
    expect(container.querySelectorAll('.v3-mobile-pdf-page')).toHaveLength(40);
    expect(fixture.document.getPage).not.toHaveBeenCalledWith(20);
    await scrollToPage(20);
    expect(container.querySelector('.v3-mobile-pdf-page-count').textContent).toBe('20 / 40');
    expect(container.querySelector('[data-file-annotation-page="20"]').dataset.fileAnnotationReady).toBe('true');
    expect(container.querySelector('[data-file-annotation-page="1"]')).toBeNull();
    expect(fixture.document.getPage).not.toHaveBeenCalledWith(40);
  });

  it('falls back to the system reader for unsupported page geometry', async () => {
    const fixture = createPdfFixture(1, { width: 600, height: 6_000_000 });

    await act(async () => {
      root.render(
        <MobilePdfPreview url="/uploads/tall.pdf" loadDocument={() => Promise.resolve(fixture.document)} />,
      );
      await flushAsync();
    });

    const canvas = container.querySelector('canvas');
    expect(canvas.width).toBe(0);
    expect(canvas.height).toBe(0);
    expect(fixture.page.render).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]').textContent).toContain('系统 PDF 阅读器');
    expect(container.querySelector('.v3-mobile-pdf-accessible-link').getAttribute('href')).toBe('/uploads/tall.pdf');
  });

  it('lets the reader scroll past a page render error', async () => {
    const fixture = createPdfFixture();
    const damagedPage = { ...fixture.page, render: () => ({
      promise: Promise.reject(new Error('damaged page')),
      cancel: vi.fn(),
    }) };
    fixture.document.getPage.mockImplementation(async number => number === 1 ? damagedPage : fixture.page);

    await act(async () => {
      root.render(
        <MobilePdfPreview url="/uploads/damaged.pdf" loadDocument={() => Promise.resolve(fixture.document)} />,
      );
      await flushAsync();
    });

    expect(container.querySelector('[role="alert"]').textContent).toContain('damaged page');
    await scrollToPage(2);
    expect(container.querySelector('[data-file-annotation-page="2"]').dataset.fileAnnotationReady).toBe('true');
  });

  it('shows a useful load error and destroys a loaded document on unmount', async () => {
    const failedContainer = document.createElement('div');
    const failedRoot = createRoot(failedContainer);
    await act(async () => {
      failedRoot.render(
        <MobilePdfPreview
          url="/uploads/broken.pdf"
          loadDocument={() => Promise.reject(new Error('network unavailable'))}
        />,
      );
      await flushAsync();
    });
    expect(failedContainer.querySelector('[role="alert"]').textContent).toContain('network unavailable');
    await act(async () => failedRoot.unmount());

    const fixture = createPdfFixture();
    await act(async () => {
      root.render(
        <MobilePdfPreview url="/uploads/report.pdf" loadDocument={() => Promise.resolve(fixture.document)} />,
      );
      await flushAsync();
    });
    await act(async () => root.unmount());
    expect(fixture.document.destroy).toHaveBeenCalledTimes(1);
    root = createRoot(container);
  });

  it('zooms on ctrl/meta wheel and ignores a plain scroll wheel', async () => {
    const fixture = createPdfFixture();
    await act(async () => {
      root.render(
        <MobilePdfPreview url="/uploads/report.pdf" loadDocument={() => Promise.resolve(fixture.document)} />,
      );
      await flushAsync();
    });
    expect(container.querySelector('.v3-mobile-pdf-zoom').textContent).toBe('100%');

    const viewport = container.querySelector('.v3-mobile-pdf-viewport');
    const plainWheel = new WheelEvent('wheel', { deltaY: -120, cancelable: true, bubbles: true });
    await act(async () => {
      viewport.dispatchEvent(plainWheel);
      await flushAsync();
    });
    expect(plainWheel.defaultPrevented).toBe(false);
    expect(container.querySelector('.v3-mobile-pdf-zoom').textContent).toBe('100%');

    const zoomInWheel = new WheelEvent('wheel', { deltaY: -120, ctrlKey: true, cancelable: true, bubbles: true });
    await act(async () => {
      viewport.dispatchEvent(zoomInWheel);
      await flushAsync();
    });
    expect(zoomInWheel.defaultPrevented).toBe(true);
    const zoomedIn = Number.parseInt(container.querySelector('.v3-mobile-pdf-zoom').textContent, 10);
    expect(zoomedIn).toBeGreaterThan(100);

    const zoomOutWheel = new WheelEvent('wheel', { deltaY: 480, metaKey: true, cancelable: true, bubbles: true });
    await act(async () => {
      viewport.dispatchEvent(zoomOutWheel);
      await flushAsync();
    });
    expect(zoomOutWheel.defaultPrevented).toBe(true);
    const zoomedOut = Number.parseInt(container.querySelector('.v3-mobile-pdf-zoom').textContent, 10);
    expect(zoomedOut).toBeLessThan(zoomedIn);
    expect(zoomedOut).toBeGreaterThanOrEqual(50);

    // Safari trackpad pinch dispatches gesture* events instead of wheel.
    const gestureStart = new Event('gesturestart', { cancelable: true, bubbles: true });
    gestureStart.scale = 1;
    const gestureChange = new Event('gesturechange', { cancelable: true, bubbles: true });
    gestureChange.scale = 1.5;
    const gestureEnd = new Event('gestureend', { cancelable: true, bubbles: true });
    gestureEnd.scale = 1.5;
    await act(async () => {
      viewport.dispatchEvent(gestureStart);
      viewport.dispatchEvent(gestureChange);
      viewport.dispatchEvent(gestureEnd);
      await flushAsync();
    });
    const pinched = Number.parseInt(container.querySelector('.v3-mobile-pdf-zoom').textContent, 10);
    expect(pinched).toBeGreaterThan(zoomedOut);
  });
});
