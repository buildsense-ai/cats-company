export default function positionAnnotationComposer(composer, viewport, anchor, { fixed = false } = {}) {
  const parent = fixed ? null : composer.offsetParent || document.documentElement;
  const panel = parent?.getBoundingClientRect();
  const visual = window.visualViewport;
  const gap = 8;
  const minX = Math.max(viewport.left, visual?.offsetLeft || 0) + gap;
  const maxX = Math.min(viewport.right, visual ? visual.offsetLeft + visual.width : window.innerWidth) - gap;
  const minY = Math.max(viewport.top, visual?.offsetTop || 0) + gap;
  const maxY = Math.min(viewport.bottom, visual ? visual.offsetTop + visual.height : window.innerHeight) - gap;
  if (maxX <= minX || maxY <= minY) return;

  const width = Math.min(320, maxX - minX);
  composer.style.width = width + 'px';
  const height = composer.scrollHeight + composer.offsetHeight - composer.clientHeight;
  const below = Math.max(minY, (anchor?.bottom ?? maxY) + gap);
  const above = Math.min(maxY, (anchor?.top ?? maxY) - gap);
  const belowSpace = maxY - below;
  const aboveSpace = above - minY;
  const usableHeight = Math.min(height, 180);
  let availableHeight = maxY - minY;
  let top = maxY - Math.min(height, availableHeight);
  if (belowSpace >= usableHeight) {
    availableHeight = belowSpace;
    top = below;
  } else if (aboveSpace >= usableHeight) {
    availableHeight = aboveSpace;
    top = above - Math.min(height, availableHeight);
  }
  const left = Math.max(minX, Math.min(anchor?.left ?? minX, maxX - width));
  Object.assign(composer.style, {
    left: (left - (panel?.left ?? 0) - (parent?.clientLeft ?? 0)) + 'px',
    top: (top - (panel?.top ?? 0) - (parent?.clientTop ?? 0)) + 'px',
    maxHeight: availableHeight + 'px',
  });
}
