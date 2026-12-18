// Scriptless local interactive examples from the original Tide prototype.
function createActions(kind, state, commit) {
  const actions = {};
  function add(name, description, properties, write, execute) {
    const inputSchema = {
      type: 'object',
      additionalProperties: false,
      properties,
      required: Object.keys(properties)
    };
    actions[name] = {
      name,
      description,
      inputSchema,
      access: write ? 'write' : 'read',
      execute
    };
  }
  if (kind === 'todos') {
    state.rows ??= [{
      id: 1,
      text: '去海边采集声音',
      done: false
    }, {
      id: 2,
      text: '整理黄昏的照片',
      done: true
    }];
    add('list_tasks', '列出当前使用者的待办', {}, false, () => state.rows.map(r => ({
      ...r
    })));
    add('add_task', '新增一条待办', {
      text: {
        type: 'string',
        minLength: 1,
        maxLength: 90
      }
    }, true, ({
      text
    }) => {
      const item = {
        id: Math.max(0, ...state.rows.map(r => r.id)) + 1,
        text: text.trim(),
        done: false
      };
      state.rows.push(item);
      return {
        ...item
      };
    });
    add('set_completed', '设置指定待办的完成状态', {
      id: {
        type: 'integer',
        minimum: 1
      },
      done: {
        type: 'boolean'
      }
    }, true, ({
      id,
      done
    }) => {
      const row = state.rows.find(r => r.id === id);
      if (!row) throw Error('unknown_id');
      row.done = done;
      return {
        ...row
      };
    });
  } else if (kind === 'light') {
    state.light ??= 72;
    add('get_light', '读取灯塔亮度', {}, false, () => ({
      level: state.light
    }));
    add('set_light', '设置灯塔亮度', {
      level: {
        type: 'integer',
        minimum: 0,
        maximum: 100
      }
    }, true, ({
      level
    }) => ({
      level: state.light = level
    }));
  }
  return {
    tools: Object.values(actions).map(({
      execute,
      ...spec
    }) => spec),
    call(name, args = {}, canWrite = false) {
      if (!Object.hasOwn(actions, name)) throw Error('unknown_action');
      const a = actions[name],
        props = a.inputSchema.properties;
      if (a.access === 'write' && !canWrite) throw Error('write_not_granted');
      if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length !== Object.keys(props).length) throw Error('invalid_input');
      for (const [key, s] of Object.entries(props)) {
        const v = args[key];
        if (!Object.hasOwn(args, key) || (s.type === 'integer' ? !Number.isSafeInteger(v) || v < s.minimum || v > s.maximum : typeof v !== s.type) || s.type === 'string' && (!v.trim() || v.length > s.maxLength)) throw Error('invalid_input');
      }
      const result = a.execute(args);
      if (a.access === 'write') commit(state);
      return result;
    }
  };
}
export function artFrame(document, k, title, store, save) {
  const $ = s => document.querySelector(s),
    panel = $('main'),
    surface = $('section');
  $('h1').textContent = title;
  function choice(t, fn) {
    let b = document.createElement('button');
    b.textContent = t;
    b.onclick = fn;
    panel.append(b);
    return b;
  }
  function text(t, tag = 'p') {
    let el = document.createElement(tag);
    el.textContent = t;
    panel.append(el);
    return el;
  }
  const kind = [0, 1, 2, 5, 6].includes(k) ? 'todos' : k === 17 ? 'light' : '';
  let api = createActions(kind, store, save);
  function paint() {
    panel.replaceChildren();
    if (kind === 'todos') {
      let rows = api.call('list_tasks');
      text(rows.filter(x => x.done).length + ' / ' + rows.length + '　已完成', 'small');
      rows.forEach(r => {
        let label = text('', 'label');
        let b = document.createElement('input');
        b.type = 'checkbox';
        b.checked = r.done;
        b.onchange = () => {
          api.call('set_completed', {
            id: r.id,
            done: b.checked
          }, true);
          paint();
        };
        label.append(b, document.createTextNode(r.text));
      });
      let f = document.createElement('form');
      f.innerHTML = '<input name="todo" required maxlength="90" placeholder="添加一项…" aria-label="添加一项"><button type="button">添加</button>';
      panel.append(f);
      f.elements.todo.onkeydown = e => {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          f.querySelector('button').click();
        }
      };
      f.querySelector('button').onclick = e => {
        e.preventDefault();
        let v = f.elements.todo.value.trim();
        if (!v) return;
        api.call('add_task', {
          text: v
        }, true);
        paint();
        $('form input').focus();
      };
    } else if (kind === 'light') {
      let read = text('', 'small'),
        range = document.createElement('input');
      range.type = 'range';
      range.setAttribute('aria-label', '灯塔亮度');
      range.value = api.call('get_light').level;
      panel.append(range);
      function update() {
        read.textContent = '灯塔亮度　' + range.value + '%';
        $('img').style.filter = 'brightness(' + (.32 + .009 * range.value) + ')';
        $('.lamp').style.opacity = range.value / 100;
      }
      range.oninput = () => {
        api.call('set_light', {
          level: +range.value
        }, true);
        update();
      };
      update();
      choice('熄灯 / 点亮', () => {
        range.value = +range.value ? 0 : 90;
        range.oninput();
      });
    } else if ([3, 14, 15, 16].includes(k)) {
      let t = text('', 'textarea');
      t.placeholder = '写下今天的第一句…';
      t.value = store.draft || '';
      let info = text('', 'small');
      t.oninput = () => {
        store.draft = t.value.slice(0, 2000);
        info.textContent = '已记录 ' + store.draft.length + ' 字';
        save();
      };
      t.maxLength = 2000;
    } else if ([7, 8, 9, 10, 20, 22].includes(k)) {
      let counter = text('', 'small');
      let field = text('', 'div');
      field.className = 'field';
      let b = choice(k === 9 ? '🐟' : '✧', () => {
        store.points = (store.points || 0) + 1;
        save();
        jump();
      });
      field.append(b);
      b.className = 'target';
      function jump() {
        b.style.left = Math.random() * 80 + '%';
        b.style.top = Math.random() * 75 + '%';
        counter.textContent = (k === 9 ? '轻触小鱼' : '收集星光') + '　·　' + (store.points || 0) + ' 次';
      }
      jump();
    } else if ([11, 21, 4].includes(k)) {
      let reply = text(store.reply || '遇到陌生的路口，你想去哪边？');
      ['有灯的街角', '安静的海边', '热闹的集市'].forEach((t, j) => choice(t, () => {
        reply.textContent = store.reply = ['你擅长从熟悉的地方寻找新鲜感。', '你喜欢给思绪留出空间。', '你享受不期而遇的惊喜。'][j];
        save();
      }));
    } else {
      const phrases = k === 19 ? ['番茄过马路，为什么脸红了？', '因为它看到了沙拉酱。'] : ['今天的风，值得收藏。', '把这片光送给你。', '写给远方的人。'];
      let caption = text(store.caption ?? phrases[0], 'strong'),
        field = text('', 'input');
      field.maxLength = 36;
      field.placeholder = '写一句自己的话';
      field.oninput = () => {
        caption.textContent = store.caption = field.value;
        save();
      };
      choice('换一句', () => {
        caption.textContent = store.caption = phrases[(phrases.indexOf(store.caption ?? phrases[0]) + 1) % phrases.length];
        field.value = '';
        save();
      });
    }
  }
  if (kind !== 'todos' && kind !== 'light' && ![3, 14, 15, 16].includes(k)) surface.classList.add('wide');
  paint();
}
export const doc = '<!doctype html><html lang="zh"><meta charset="utf-8"><style>' + "*{box-sizing:border-box}body{background:#15243a;margin:0;color:#fff;display:flex;align-items:flex-end;height:100dvh;font:15px/1.6 system-ui,sans-serif}img,body:before,.lamp{position:fixed;inset:0;width:100%;height:100%;object-fit:cover;pointer-events:none}body:before{content:\"\";background:linear-gradient(transparent 13%,#041627b8);z-index:1}.lamp{background:radial-gradient(circle at 73% 26%,#ffe5a3,transparent 14%);mix-blend-mode:screen}body:has(.field) .lamp,body:not(:has([type=range])) .lamp{display:none}section{margin:5%;max-height:90dvh;width:90%;position:relative;z-index:2;overflow:auto;scrollbar-width:none}h1{font:30px serif;text-shadow:0 2px 18px #000}main{padding:20px;background:#071a2db8;border-radius:15px;backdrop-filter:blur(15px)}.wide main{background:#10233775}label,small,strong{display:block;margin:6px 0}strong{font:21px/1.6 serif}label:has(:checked){opacity:.67;text-decoration:line-through}input,button,textarea{font:inherit;color:inherit;background:#ffffff19;border:0;padding:8px 13px;border-radius:8px;max-width:100%;accent-color:#ffc879}input::placeholder,textarea::placeholder{color:#fff9}button{background:#fff0d7;color:#412c1f;border-radius:23px;padding-inline:18px;margin:4px;cursor:pointer}form{display:flex;align-items:center;gap:5px}form input{flex:1;min-width:0}input[type=range],textarea{width:100%}textarea{min-height:140px}input[type=range]{padding:0}button:active{scale:.94}.field{height:145px;position:relative}.target{position:absolute;font-size:24px;border-radius:50%;padding:0;width:44px;height:44px}small{color:#ffefcf}main:has(.field){backdrop-filter:none}main:has(input[type=range]){padding:12px 20px}button{font-size:14px}\r\n" + '</style><body><img src="" alt=""><div class="lamp"></div><section><h1></h1><main></main></section></body></html>';
