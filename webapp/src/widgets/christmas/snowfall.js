// Keep pointer work and painting off the React render path. Snow never changes message layout.
export function startSnow(canvas) {
  if (typeof ResizeObserver === 'undefined') return;
  const ctx = canvas.getContext('2d');
  const column = canvas.closest('.v3-chat-column');
  if (!ctx || !column) return;
  const pointer = { x: -500, y: -500 };
  const powder = [];
  // Draw one soft flake, reuse the same sprite for the near layer.
  const soft = document.createElement('canvas');
  soft.width = soft.height = 24;
  const brush = soft.getContext('2d');
  if (!brush) return;
  const glow = brush.createRadialGradient(12, 12, 0, 12, 12, 12);
  glow.addColorStop(0, '#fffe');
  glow.addColorStop(.5, '#fff7');
  glow.addColorStop(1, '#fff0');
  brush.fillStyle = glow;
  brush.fillRect(0, 0, 24, 24);
  let width, height, flakes, frame, previous = 0, elapsed = 0;
  let box, lastBrush, fall, pointerMoved = false;
  const resize = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (width === w && height === h) return;
    width = w;
    height = h;
    const scale = Math.min(devicePixelRatio, 1.25);
    canvas.width = width * scale;
    canvas.height = height * scale;
    ctx.scale(scale, scale);
    // Keep existing particles during a sidebar transition; only add/remove the difference.
    const count = Math.min(124, Math.round(width * height / 8100));
    flakes = Array.from({length: count}, (_, i) => {
      if (flakes?.[i]) return flakes[i];
      const depth = Math.random();
      return {
        x: Math.random() * width, y: Math.random() * height, phase: i * 2.4,
        size: .55 + depth ** 3 * 2.28, speed: 15 + depth * 35,
        alpha: .3 + depth * .6, crystal: i % 23 === 0, soft: depth > .9,
      };
    });
  };
  function move(event) {
    pointer.clientX = event.clientX;
    pointer.clientY = event.clientY;
    pointerMoved = true;
  }
  function leave() {
    pointer.x = pointer.y = -500;
    pointerMoved = false;
  }
  function sprinkle(x, y, count, spread, speed) {
    for (let i = 0; i < count && powder.length < 68; i++) {
      powder.push({x: x + (Math.random() - .5) * spread, y: y - 3,
        dx: (Math.random() - .5) * 138, dy: -24 - Math.random() * speed,
        life: .26 + Math.random() * .41, size: .7 + Math.random() * 1.67});
    }
  }
  function hasSnow(target) {
    if (!target) return false;
    const cap = getComputedStyle(target, '::after');
    return cap.content !== 'none' && cap.display !== 'none' && cap.backgroundImage !== 'none';
  }
  function updateBrush(now) {
    if (pointerMoved) {
      pointerMoved = false;
      const area = canvas.getBoundingClientRect();
      pointer.x = pointer.clientX - area.left;
      pointer.y = pointer.clientY - area.top;
      if (!box?.isConnected) {
        box = column.querySelector('.v3-composer-box');
        lastBrush = null;
      }
      if (box) {
        const rect = box.getBoundingClientRect();
        const x = pointer.clientX - rect.left - 9;
        if (x > 0 && x < rect.width - 18 && Math.abs(pointer.clientY - rect.top + 3) < 10
          && (!lastBrush || Math.abs(x - lastBrush.x) > 5) && hasSnow(box)) {
          sprinkle(pointer.x, rect.top - area.top, 5, 30, 79);
          lastBrush = { x, time: now };
        }
      }
    }
    if (!lastBrush || !box) return;
    const radius = 56 * (1 - (now - lastBrush.time) / 840);
    if (radius > 1) {
      box.style.setProperty('--snow-brush',
        `radial-gradient(ellipse ${radius}px 15px at ${lastBrush.x}px 6%, transparent, #000 100%)`);
    } else {
      box.style.removeProperty('--snow-brush');
      lastBrush = null;
    }
  }
  function scatter(event) {
    if (event.isComposing || event.repeat || event.button > 0) return;
    const enter = event.type === 'keydown';
    if (enter && (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey
      || event.keyCode === 229 || !event.target.matches('textarea'))) return;
    const target = event.target.closest('.v3-composer-box');
    if (!hasSnow(target)) return;
    const send = target.querySelector('.v3-send:not(.stop):enabled');
    const sending = enter ? Boolean(send) : send?.contains(event.target);
    if (!sending && (enter || !event.target.matches('textarea'))) return;
    const area = canvas.getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    sprinkle((sending ? rect.left + rect.width / 2 : event.clientX) - area.left,
      rect.top - area.top, sending ? 34 : 13, sending ? rect.width - 18 : 94, 134);
    // Browsers without pseudo-element animations must never shrink the input itself.
    if (!window.KeyframeEffect || !('pseudoElement' in KeyframeEffect.prototype)) return;
    fall?.cancel();
    fall = target.animate([
      { transform: 'scaleY(1)' }, { transform: sending ? 'scaleY(.15)' : 'scaleY(.57)', offset: .03 },
      { transform: 'scaleY(1)' },
    ], {duration: sending ? 7100 : 4800, pseudoElement: '::after'});
    fall.onfinish = () => { fall = null; };
  }

  const draw = now => {
    frame = requestAnimationFrame(draw);
    if (now - previous < 40 || !width || !height) return;
    const dt = Math.min(.075, (now - previous) / 1000);
    previous = now;
    elapsed += dt;
    updateBrush(now);
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = ctx.strokeStyle = '#fff';
    const breeze = 26 * Math.max(0, Math.cos((elapsed / 17 - .5) * Math.PI * 2)) ** 14;
    for (const f of flakes) {
      const dx = f.x - pointer.x;
      const dy = f.y - pointer.y;
      const push = Math.max(0, 1 - (dx * dx + dy * dy) / 5400) * 3.4;
      f.y += (f.speed + dy * push) * dt;
      f.x += (4 + breeze + 10 * Math.sin(elapsed / 1.9 + f.phase) + dx * push) * dt;
      if (f.y > height + 10) { f.y = -9; f.x = Math.random() * width; }
      if (f.x > width + 9) f.x = -8;
      if (f.x < -9) f.x = width + 8;
      // A quiet zone around the task title, agent wheel, input and keyboard hints.
      const distance = Math.max(Math.abs(f.x - width / 2) - 333, Math.abs(f.y - height * .48) - 79);
      ctx.globalAlpha = f.alpha * Math.min(1, Math.max(.06, (distance + 9) / 64));
      ctx.beginPath();
      if (f.crystal) {
        ctx.save();
        ctx.translate(f.x, f.y);
        ctx.rotate(f.phase + elapsed / 7.8);
        ctx.lineWidth = .82;
        for (let i = 0; i < 6; i++) {
          ctx.moveTo(0, 0); ctx.lineTo(0, 5.1);
          ctx.moveTo(-1.65, 4.3); ctx.lineTo(0, 2.7); ctx.lineTo(1.65, 4.3);
          ctx.rotate(Math.PI / 3);
        }
        ctx.stroke();
        ctx.restore();
      } else if (f.soft) {
        const radius = f.size * 2;
        ctx.globalAlpha *= .78;
        ctx.drawImage(soft, f.x - radius, f.y - radius, radius * 2, radius * 2);
      } else {
        ctx.arc(f.x, f.y, f.size, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    for (let i = powder.length - 1; i >= 0; i--) {
      const p = powder[i];
      p.life -= dt;
      if (p.life <= 0) { powder.splice(i, 1); continue; }
      p.y += p.dy * dt;
      p.dy += 530 * dt;
      p.x += p.dx * dt;
      ctx.globalAlpha = Math.min(1, p.life * 3);
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
  };
  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  column.addEventListener('pointermove', move, {passive: true});
  column.addEventListener('pointerleave', leave);
  column.addEventListener('pointerdown', scatter, true);
  column.addEventListener('keydown', scatter, true);
  return {
    setRunning(running) {
      if (running && frame == null) {
        previous = performance.now();
        frame = requestAnimationFrame(draw);
      } else if (!running && frame != null) {
        cancelAnimationFrame(frame);
        frame = null;
        box?.style.removeProperty('--snow-brush');
        lastBrush = null;
      }
    },
    dispose() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      fall?.cancel();
      box?.style.removeProperty('--snow-brush');
      column.removeEventListener('pointermove', move);
      column.removeEventListener('pointerleave', leave);
      column.removeEventListener('pointerdown', scatter, true);
      column.removeEventListener('keydown', scatter, true);
    },
  };
}
