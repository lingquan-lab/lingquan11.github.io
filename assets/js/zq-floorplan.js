/*
 * 项目页「版图总览」（_includes/project-floorplan.html 引入）
 *   - 按模块在网格里的实际位置画连线（SVG 叠在网格上）：两模块列重叠就竖着连，行重叠就横着连，否则走一个直角弯。
 *   - 连线文字按候选位置依次试放，压住模块或别的文字就换位置；都放不下的平时隐藏，高亮时带底色显示。
 *   - 悬停或聚焦一个模块：它和直接相连的模块、连线亮起，其余变暗；底部状态栏写出它连着谁。
 *   - 窄屏时网格变成上下排列，连线隐藏，改由模块里的文字说明连接（CSS 控制）。
 * 连线的数据来自 _data/floorplan.yml，每条都有出处；脚本不增删关系。
 */
(function () {
  'use strict';

  var SVGNS = 'http://www.w3.org/2000/svg';
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function el(name, attrs, parent) {
    var node = document.createElementNS(SVGNS, name);
    for (var k in attrs) node.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(node);
    return node;
  }

  function init(root) {
    var wires;
    try {
      wires = JSON.parse(root.querySelector('script[type="application/json"]').textContent).wires || [];
    } catch (e) {
      return;
    }
    var grid = root.querySelector('.fp-grid');
    var statusEl = root.querySelector('[data-fp-status]');
    var defaultStatus = statusEl.textContent;
    var blocks = {};
    Array.prototype.forEach.call(root.querySelectorAll('[data-inst]'), function (b) {
      blocks[b.getAttribute('data-inst')] = b;
    });
    wires = wires.filter(function (w) {
      return blocks[w.from] && blocks[w.to];
    });

    var svg = el('svg', { class: 'fp-wires', 'aria-hidden': 'true' });
    grid.appendChild(svg);
    root.classList.add('is-wired');
    var defs = el('defs', {}, svg);
    var marker = el('marker', { id: 'fp-arrow', viewBox: '0 0 8 8', refX: '7', refY: '4', markerWidth: '7', markerHeight: '7', markerUnits: 'userSpaceOnUse', orient: 'auto-start-reverse' }, defs);
    el('path', { d: 'M0 0 L8 4 L0 8 z', class: 'fp-arrowhead' }, marker);
    // 高亮时换成绿色箭头（marker 里的图形不随连线的 class 变色，CSS 里用 marker-end 切换）
    var markerLit = marker.cloneNode(true);
    markerLit.setAttribute('id', 'fp-arrow-lit');
    markerLit.firstChild.setAttribute('class', 'fp-arrowhead fp-arrowhead-lit');
    defs.appendChild(markerLit);

    function isStacked() {
      return getComputedStyle(grid).display !== 'grid';
    }

    // 两个矩形是否相交（留 2px 余量）
    function hit(r, o) {
      return r.x < o.r + 2 && r.x + r.width > o.l - 2 && r.y < o.b + 2 && r.y + r.height > o.t - 2;
    }

    function route() {
      while (svg.childNodes.length > 1) svg.removeChild(svg.lastChild);
      if (isStacked()) return;
      var g = grid.getBoundingClientRect();
      svg.setAttribute('width', g.width);
      svg.setAttribute('height', g.height);
      svg.setAttribute('viewBox', '0 0 ' + g.width + ' ' + g.height);

      function rel(node) {
        var r = node.getBoundingClientRect();
        return { l: r.left - g.left, r: r.right - g.left, t: r.top - g.top, b: r.bottom - g.top };
      }
      // 文字不能压住的东西：所有模块、区域标签，以及已经放好的连线文字
      var obstacles = [];
      Object.keys(blocks).forEach(function (k) {
        obstacles.push(rel(blocks[k]));
      });
      Array.prototype.forEach.call(grid.querySelectorAll('.fp-region span'), function (s) {
        obstacles.push(rel(s));
      });

      wires.forEach(function (w) {
        var A = rel(blocks[w.from]), B = rel(blocks[w.to]);
        var d, pins, spots;
        var ox = Math.min(A.r, B.r) - Math.max(A.l, B.l); // 水平方向重叠长度
        var oy = Math.min(A.b, B.b) - Math.max(A.t, B.t); // 竖直方向重叠长度
        if (ox > 16) {
          // 上下相邻：在重叠段中点竖着连，文字放在线的右边或左边
          var x = Math.round((Math.max(A.l, B.l) + Math.min(A.r, B.r)) / 2) + 0.5;
          var y1 = B.t > A.b ? A.b : A.t, y2 = B.t > A.b ? B.t : B.b;
          var my = (y1 + y2) / 2 + 4;
          d = 'M' + x + ' ' + y1 + 'V' + y2;
          pins = [[x, y1], [x, y2]];
          spots = [[x + 8, my, 'start'], [x - 8, my, 'end']];
        } else if (oy > 16) {
          // 左右相邻：沿两块的下沿附近横着连（像贴边走的总线），文字放进下方（或上方）的行间空隙
          var bot = Math.min(A.b, B.b), top = Math.max(A.t, B.t);
          var y = Math.round(bot - Math.min(16, oy / 3)) + 0.5;
          var x1 = B.l > A.r ? A.r : A.l, x2 = B.l > A.r ? B.l : B.r;
          var mx = (x1 + x2) / 2;
          d = 'M' + x1 + ' ' + y + 'H' + x2;
          pins = [[x1, y], [x2, y]];
          // 先试正下方居中，再试偏右、偏左，最后试上方
          spots = [[mx, bot + 13, 'middle'], [mx + 6, bot + 13, 'start'], [mx - 6, bot + 13, 'end'], [mx, top - 5, 'middle'], [mx + 6, top - 5, 'start'], [mx - 6, top - 5, 'end']];
        } else {
          // 斜对角：从 A 的右（左）边出发，拐一个直角进 B 的上（下）边
          var sx = B.l > A.r ? A.r : A.l, sy = (A.t + A.b) / 2;
          var ex = (B.l + B.r) / 2, ey = B.t > A.b ? B.t : B.b;
          d = 'M' + sx + ' ' + sy + 'H' + ex + 'V' + ey;
          pins = [[sx, sy], [ex, ey]];
          spots = [[ex + 8, (sy + ey) / 2 + 4, 'start'], [(sx + ex) / 2, sy - 7, 'middle']];
        }
        var group = el('g', { class: 'fp-wire', 'data-from': w.from, 'data-to': w.to }, svg);
        var path = el('path', { d: d, class: 'fp-wire-path' }, group);
        if (w.dir !== 'none') path.setAttribute('marker-end', 'url(#fp-arrow)');
        if (!reduceMotion) el('path', { d: d, class: 'fp-wire-flow' }, group);
        pins.forEach(function (pt) {
          el('rect', { class: 'fp-pin', x: pt[0] - 2.5, y: pt[1] - 2.5, width: 5, height: 5 }, group);
        });

        // 依次试候选位置，第一个不压住别的东西的就用；都不行就平时隐藏，只在高亮时带底色显示
        var chip = el('rect', { class: 'fp-wire-chip', rx: 2 }, group);
        var label = el('text', { class: 'fp-wire-label' }, group);
        label.textContent = w.label;
        var box = null;
        for (var i = 0; i < spots.length; i++) {
          label.setAttribute('x', spots[i][0]);
          label.setAttribute('y', spots[i][1]);
          label.setAttribute('text-anchor', spots[i][2]);
          var bb = label.getBBox();
          var free = !obstacles.some(function (o) {
            return hit(bb, o);
          });
          if (free) {
            box = bb;
            break;
          }
        }
        if (!box) {
          label.setAttribute('x', spots[0][0]);
          label.setAttribute('y', spots[0][1]);
          label.setAttribute('text-anchor', spots[0][2]);
          box = label.getBBox();
          group.classList.add('is-tight');
        }
        chip.setAttribute('x', box.x - 4);
        chip.setAttribute('y', box.y - 2);
        chip.setAttribute('width', box.width + 8);
        chip.setAttribute('height', box.height + 4);
        if (!group.classList.contains('is-tight')) obstacles.push({ l: box.x, r: box.x + box.width, t: box.y, b: box.y + box.height });
      });
      // 重画（尺寸变化、字体加载完）后，把当前的高亮补回去
      if (current) lightWires(current);
    }

    function neighbours(inst) {
      var out = [];
      wires.forEach(function (w) {
        if (w.from === inst) out.push({ inst: w.to, label: w.label, dir: w.dir === 'none' ? '—' : '→' });
        else if (w.to === inst) out.push({ inst: w.from, label: w.label, dir: w.dir === 'none' ? '—' : '←' });
      });
      return out;
    }

    var current = null;

    function lightWires(inst) {
      Array.prototype.forEach.call(svg.querySelectorAll('.fp-wire'), function (g) {
        g.classList.toggle('is-lit', !!inst && (g.getAttribute('data-from') === inst || g.getAttribute('data-to') === inst));
      });
    }

    function focus(inst) {
      current = inst;
      var lit = {};
      lit[inst] = true;
      var nb = neighbours(inst);
      nb.forEach(function (n) {
        lit[n.inst] = true;
      });
      root.classList.add('is-focus');
      Object.keys(blocks).forEach(function (k) {
        blocks[k].classList.toggle('is-lit', !!lit[k]);
        blocks[k].classList.toggle('is-self', k === inst);
      });
      lightWires(inst);
      var title = blocks[inst].querySelector('.fp-title').textContent;
      statusEl.textContent =
        inst + ' · ' + title + (nb.length ? '　' + nb.map(function (n) { return n.dir + ' ' + n.inst + '（' + n.label + '）'; }).join('　') : '　没有连线');
    }

    function blur() {
      current = null;
      root.classList.remove('is-focus');
      Object.keys(blocks).forEach(function (k) {
        blocks[k].classList.remove('is-lit', 'is-self');
      });
      lightWires(null);
      statusEl.textContent = defaultStatus;
    }

    Object.keys(blocks).forEach(function (k) {
      var b = blocks[k];
      b.addEventListener('mouseenter', function () {
        focus(k);
      });
      b.addEventListener('focus', function () {
        focus(k);
      });
      b.addEventListener('mouseleave', blur);
      b.addEventListener('blur', blur);
      // 跳到页内的项目卡片时，让卡片闪一下，读者知道该看哪张
      b.addEventListener('click', function () {
        var href = b.getAttribute('href') || '';
        if (href.charAt(0) !== '#') return;
        var card = document.getElementById(href.slice(1));
        if (!card) return;
        card.classList.remove('fp-flash');
        void card.offsetWidth;
        card.classList.add('fp-flash');
      });
    });

    route();
    if ('ResizeObserver' in window) new ResizeObserver(route).observe(grid);
    else window.addEventListener('resize', route);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(route);
  }

  function boot() {
    var root = document.querySelector('[data-zq-fp]');
    if (root) init(root);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
