/*
 * 首页动效（_includes/home-hero.html、_includes/home-trace.html 引入）
 *   1. 脉动阵列示意：权重固定（weight-stationary）阵列的数据流，开场区右侧画布
 *   2. 大数字读数：首次显示时像仪表读数一样"稳定"到真实值（值本身就写在 HTML 里，脚本不改）
 *   3. 写作波形：每篇文章画成信号线上的一个脉冲
 *   4. 数字的「测法与出处」面板
 * 尊重 prefers-reduced-motion：只画静止帧、不跑读数动画。画布离开视口或标签页隐藏时停帧。
 */
(function () {
  'use strict';

  var EN = (document.documentElement.lang || '').indexOf('en') === 0; // 英文页（lang=en）时用英文文案
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var GREEN = '118,185,0';

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  /* ------------------------------------------------------------------
   * 1. 脉动阵列
   * 行 k、列 n 的 PE 里固定存着权重 w[k][n]。第 m 个激活向量的分量 x_m[k] 从左边进第 k 行，
   * 部分和 psum_m[n] 从顶上进第 n 列；二者在第 m+k+n 拍同时到达 PE(k,n)，做一次乘加。
   * 所以错拍（skew）的输入三角、斜着扫过阵列的波前，都是同一个公式算出来的，不是摆拍。
   * ------------------------------------------------------------------ */
  function initArray(fig) {
    var cv = fig.querySelector('canvas');
    var ctx = cv.getContext && cv.getContext('2d');
    if (!ctx) return;

    var statusEl = fig.querySelector('[data-zq-status]');
    var cycleEl = fig.querySelector('[data-zq-cycle]');
    var toggleBtn = fig.querySelector('[data-zq-toggle]');
    var stepBtn = fig.querySelector('[data-zq-step]');
    var caption = statusEl.textContent;

    var R = 4, C = 4; // 阵列规模
    var M = 6; // 每轮流过的激活向量个数
    var Q = 4; // 左侧可见的输入队列格数
    var OUT = 2; // 底部输出区格数
    var START = -Q; // 每轮从输入队列还在屏幕外时开始
    var END = M + R + C + 3; // 最后一个结果流出后再停几拍
    var CYCLE_MS = 560;

    var W = 0, H = 0, dpr = 1, p = 0, ox = 0, oy = 0;
    var c = reduceMotion ? 4.6 : START; // 当前时刻（单位：拍，连续）
    var playing = !reduceMotion;
    var stepTo = null;
    var onScreen = true;
    var raf = 0, lastTs = 0;
    var hover = null;

    function cx(n) {
      return ox + (n + 0.5) * p;
    }
    function cy(k) {
      return oy + (k + 0.5) * p;
    }

    // 数据只在每拍的前 45% 移动，后面停在 PE 里"计算"，像寄存器在时钟沿翻转
    function ease(u) {
      u = clamp(u / 0.45, 0, 1);
      return u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
    }
    // 第 t 拍时位于第几格（连续）：t ∈ [n, n+1) 时从 n-1 移到 n
    function slot(t) {
      var f = Math.floor(t);
      return f - 1 + ease(t - f);
    }

    function layout() {
      W = cv.clientWidth;
      H = cv.clientHeight;
      if (!W || !H) return;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
      var cols = Q + C + 1, rows = 1 + R + OUT;
      p = Math.min(W / cols, H / rows);
      ox = (W - cols * p) / 2 + Q * p;
      oy = (H - rows * p) / 2 + p;
      draw();
    }

    function line(x1, y1, x2, y2) {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }

    function dot(x, y, r, fill, glow) {
      ctx.shadowBlur = glow || 0;
      ctx.shadowColor = fill;
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
    }

    function draw() {
      if (!p) return;
      var k, n, m, t, s, a, g;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

      // 连线：行上走激活，列上走部分和；悬停的那一行、那一列亮起
      ctx.lineWidth = 1;
      for (k = 0; k < R; k++) {
        ctx.strokeStyle = hover && hover.k === k ? 'rgba(' + GREEN + ',.5)' : '#1e1e1e';
        line(ox - Q * p, cy(k), ox + (C + 0.6) * p, cy(k));
      }
      for (n = 0; n < C; n++) {
        ctx.strokeStyle = hover && hover.n === n ? 'rgba(' + GREEN + ',.5)' : '#1e1e1e';
        line(cx(n), oy - 0.7 * p, cx(n), oy + (R + OUT - 0.3) * p);
      }

      // PE：方框 + 中间的小方块（固定的权重寄存器）。乘加发生时亮绿，然后衰减
      s = p * 0.7;
      for (k = 0; k < R; k++) {
        for (n = 0; n < C; n++) {
          g = 0;
          for (m = 0; m < M; m++) {
            t = c - (m + k + n + 0.45);
            if (t >= 0 && t < 3) g = Math.max(g, Math.exp(-t * 2.6));
          }
          var x = cx(n) - s / 2, y = cy(k) - s / 2;
          var isHover = hover && hover.k === k && hover.n === n;
          ctx.shadowBlur = g * 18;
          ctx.shadowColor = 'rgba(' + GREEN + ',' + (g * 0.9).toFixed(3) + ')';
          ctx.fillStyle = '#0a0a0a';
          ctx.fillRect(x, y, s, s);
          ctx.shadowBlur = 0;
          if (g > 0.01) {
            ctx.fillStyle = 'rgba(' + GREEN + ',' + (0.1 + 0.45 * g).toFixed(3) + ')';
            ctx.fillRect(x, y, s, s);
          }
          ctx.strokeStyle = g > 0.05 ? 'rgba(' + GREEN + ',' + (0.35 + 0.65 * g).toFixed(3) + ')' : isHover ? '#5a5a5a' : '#2a2a2a';
          ctx.strokeRect(x + 0.5, y + 0.5, s - 1, s - 1);
          var ws = s * 0.26;
          ctx.strokeStyle = 'rgba(' + GREEN + ',' + (0.28 + 0.5 * g).toFixed(3) + ')';
          ctx.strokeRect(cx(n) - ws / 2 + 0.5, cy(k) - ws / 2 + 0.5, ws - 1, ws - 1);
        }
      }

      // 激活：白点，左边排队（暗）、阵列里（亮）、右边流出（渐隐）
      var ra = Math.max(1.6, p * 0.085);
      for (k = 0; k < R; k++) {
        for (m = 0; m < M; m++) {
          var col = slot(c - m - k);
          if (col < -Q - 0.5 || col > C + 0.2) continue;
          a = col < -0.5 ? 0.42 * clamp(col + Q + 0.5, 0, 1) : col > C - 1 ? clamp(1 - (col - (C - 1)) / 1.2, 0, 1) : 1;
          if (a <= 0.01) continue;
          dot(cx(col), cy(k), ra, 'rgba(232,232,232,' + a.toFixed(3) + ')', col >= -0.5 ? 4 : 0);
        }
      }

      // 部分和：绿点，每经过一行累加一次，越往下越亮；从底部流出就是结果
      var rp = Math.max(1.8, p * 0.1);
      for (n = 0; n < C; n++) {
        for (m = 0; m < M; m++) {
          t = c - m - n;
          var row = slot(t);
          if (row < -1.6 || row > R - 1 + OUT) continue;
          var acc = clamp(Math.floor(t - 0.45) + 1, 0, R) / R; // 已累加的行数占比
          a = row < -1 ? clamp((row + 1.6) / 0.6, 0, 1) : row > R - 1 ? clamp(1 - (row - (R - 1)) / (OUT + 0.3), 0, 1) : 1;
          if (a <= 0.01) continue;
          if (acc === 0) {
            // 还没加过任何东西的部分和 = 0，画空心
            ctx.strokeStyle = 'rgba(' + GREEN + ',' + (0.55 * a).toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(cx(n), cy(row), rp * 0.85, 0, Math.PI * 2);
            ctx.stroke();
          } else {
            dot(cx(n), cy(row), rp * (0.8 + 0.35 * acc), 'rgba(' + GREEN + ',' + (a * (0.35 + 0.65 * acc)).toFixed(3) + ')', 10 * acc * a);
          }
        }
      }

      if (cycleEl) {
        var cyc = Math.max(0, Math.floor(c));
        cycleEl.textContent = (cyc < 10 ? '0' : '') + cyc;
      }
    }

    function running() {
      return (playing || stepTo !== null) && onScreen && !document.hidden;
    }

    function frame(ts) {
      raf = 0;
      var dt = lastTs ? Math.min(80, ts - lastTs) : 16;
      lastTs = ts;
      c += dt / CYCLE_MS;
      if (stepTo !== null && c >= stepTo) {
        c = stepTo;
        stepTo = null;
      }
      if (c > END) c = START;
      draw();
      kick();
    }

    function kick() {
      if (running()) {
        if (!raf) raf = requestAnimationFrame(frame);
      } else {
        lastTs = 0;
      }
    }

    function setPlaying(v) {
      playing = v;
      stepTo = null;
      toggleBtn.textContent = v ? (EN ? 'Pause' : '暂停') : (EN ? 'Play' : '播放');
      toggleBtn.setAttribute('aria-pressed', v ? 'false' : 'true');
      stepBtn.hidden = v;
      kick();
    }

    toggleBtn.addEventListener('click', function () {
      setPlaying(!playing);
    });
    stepBtn.addEventListener('click', function () {
      // 走到下一拍数据停稳的位置
      var target = Math.floor(c - 0.46) + 1.46;
      if (target > END) {
        c = START;
        target = Math.floor(c - 0.46) + 1.46;
      }
      stepTo = target;
      kick();
    });

    // 悬停在某个 PE 上：说明里显示它这一拍做的乘加
    cv.addEventListener('mousemove', function (e) {
      var r = cv.getBoundingClientRect();
      var n = Math.floor((e.clientX - r.left - ox) / p);
      var k = Math.floor((e.clientY - r.top - oy) / p);
      var next = k >= 0 && k < R && n >= 0 && n < C ? { k: k, n: n } : null;
      if ((next && hover && next.k === hover.k && next.n === hover.n) || (!next && !hover)) return;
      hover = next;
      statusEl.textContent = hover ? 'PE[' + k + '][' + n + ']  psum += x[' + k + '] · w[' + k + '][' + n + ']' : caption;
      fig.classList.toggle('is-probing', !!hover);
      if (!running()) draw();
    });
    cv.addEventListener('mouseleave', function () {
      hover = null;
      statusEl.textContent = caption;
      fig.classList.remove('is-probing');
      if (!running()) draw();
    });

    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        onScreen = entries[0].isIntersecting;
        kick();
      }).observe(cv);
    }
    document.addEventListener('visibilitychange', kick);

    if ('ResizeObserver' in window) new ResizeObserver(layout).observe(cv);
    else window.addEventListener('resize', layout);

    layout();
    setPlaying(playing);
  }

  /* ------------------------------------------------------------------
   * 2. 大数字读数：数字位先乱跳，再从左到右依次稳定到真实值
   * ------------------------------------------------------------------ */
  function settleNumbers(els) {
    if (reduceMotion) return;
    Array.prototype.forEach.call(els, function (el, idx) {
      var finalText = el.textContent;
      var start = 0, dur = 650, delay = 180 + idx * 120;
      el.setAttribute('aria-label', finalText);
      function tick(ts) {
        if (!start) start = ts + delay;
        var t = (ts - start) / dur;
        if (t < 0) return requestAnimationFrame(tick);
        if (t >= 1) {
          el.textContent = finalText;
          return;
        }
        var out = '';
        for (var i = 0; i < finalText.length; i++) {
          var ch = finalText.charAt(i);
          out += /\d/.test(ch) && t < (i + 1) / finalText.length ? String((Math.random() * 10) | 0) : ch;
        }
        el.textContent = out;
        requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    });
  }

  /* ------------------------------------------------------------------
   * 3. 写作波形
   * ------------------------------------------------------------------ */
  var SVGNS = 'http://www.w3.org/2000/svg';
  var DAY = 86400;
  var TZ = 8 * 3600; // 站点时区 Asia/Shanghai，月份分界按东八区算

  function el(name, attrs, parent) {
    var node = document.createElementNS(SVGNS, name);
    for (var key in attrs) node.setAttribute(key, attrs[key]);
    if (parent) parent.appendChild(node);
    return node;
  }

  function initTrace(root) {
    var data;
    try {
      data = JSON.parse(root.querySelector('script[type="application/json"]').textContent);
    } catch (e) {
      return;
    }
    if (!data.posts || !data.posts.length) return;

    var plot = root.querySelector('.zq-trace-plot');
    var tip = root.querySelector('.zq-trace-tip');

    var lanes = (data.lanes || []).map(function (l) {
      return { label: l.label, tags: l.tags || [], posts: [] };
    });
    var other = { label: EN ? 'Other' : '其他', tags: [], posts: [] };
    data.posts.forEach(function (post) {
      var tags = post.tags || [];
      var lane = null;
      for (var i = 0; i < lanes.length && !lane; i++) {
        for (var j = 0; j < tags.length; j++) {
          if (lanes[i].tags.indexOf(tags[j]) >= 0) {
            lane = lanes[i];
            break;
          }
        }
      }
      (lane || other).posts.push(post);
    });
    if (other.posts.length) lanes.push(other);

    var times = data.posts.map(function (q) {
      return q.t;
    });
    var now = Date.now() / 1000;
    var t0 = Math.floor((Math.min.apply(null, times) + TZ) / DAY) * DAY - TZ - 4 * DAY;
    var t1 = Math.max(Math.max.apply(null, times), now) + 4 * DAY;

    root.hidden = false;

    function render() {
      var width = plot.clientWidth;
      if (!width) return;
      var laneH = 30, clkH = 22, axisH = 22;
      var top = 4;
      var height = top + clkH + lanes.length * laneH + axisH;

      plot.textContent = '';
      var svg = el('svg', { width: width, height: height, viewBox: '0 0 ' + width + ' ' + height, role: 'img', 'aria-label': EN ? 'Waveform of post publication dates' : '文章发布时间波形图' }, plot);

      // 左侧标签栏按最长的信号名留宽，字体加载前后都不会压到波形
      var probe = el('text', { class: 'zq-tr-label', x: 0, y: 0 }, svg);
      var labelW = 0;
      lanes.forEach(function (lane) {
        probe.textContent = lane.label;
        labelW = Math.max(labelW, probe.getComputedTextLength());
      });
      svg.removeChild(probe);
      labelW = Math.min(Math.ceil(labelW) + 14, Math.round(width * 0.34));

      var x0 = labelW, x1 = width - 6;
      var pxPerDay = (x1 - x0) / ((t1 - t0) / DAY);
      function X(t) {
        return x0 + ((t - t0) / (t1 - t0)) * (x1 - x0);
      }

      // 「今天」标签占的位置（右对齐在光标左侧），月份标签和它撞上就不标
      var xNow = now >= t0 && now <= t1 ? X(now) : null;
      function hitsNow(xa, xb) {
        return xNow !== null && xb > xNow - 34 && xa < xNow;
      }

      // 月份分界：竖虚线 + 底部刻度
      var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      var d = new Date((t0 + TZ) * 1000);
      var y = d.getUTCFullYear(), mo = d.getUTCMonth() + 1;
      var firstX = null;
      for (;;) {
        if (mo > 11) {
          mo = 0;
          y++;
        }
        var tm = Date.UTC(y, mo, 1) / 1000 - TZ;
        if (tm > t1) break;
        var xm = X(tm);
        if (firstX === null) firstX = xm;
        el('line', { class: 'zq-tr-grid', x1: xm, y1: top, x2: xm, y2: height - axisH + 4 }, svg);
        if (!hitsNow(xm + 4, xm + 34)) el('text', { class: 'zq-tr-axis', x: xm + 4, y: height - 6 }, svg).textContent = EN ? MONTHS[mo] : (mo + 1) + '月';
        mo++;
      }
      // 起点所在的月份也标出来（离第一条分界线太近就不标，免得字叠在一起）
      if ((firstX === null || firstX - x0 > 44) && !hitsNow(x0, x0 + 30)) {
        el('text', { class: 'zq-tr-axis', x: x0, y: height - 6 }, svg).textContent = EN ? MONTHS[d.getUTCMonth()] : (d.getUTCMonth() + 1) + '月';
      }

      // 时钟线：半周期取整数天，保证每段至少约 5px
      var half = Math.max(1, Math.ceil(5 / pxPerDay));
      var cyT = top + 4, cyB = top + clkH - 6;
      var dPath = 'M' + x0 + ' ' + cyB;
      var level = false;
      for (var tc = t0; tc < t1; tc += half * DAY) {
        var xc = Math.min(X(tc), x1);
        dPath += 'L' + xc + ' ' + (level ? cyT : cyB);
        level = !level;
        dPath += 'L' + xc + ' ' + (level ? cyT : cyB);
      }
      dPath += 'L' + x1 + ' ' + (level ? cyT : cyB);
      el('path', { class: 'zq-tr-clk', d: dPath }, svg);
      el('text', { class: 'zq-tr-label zq-tr-clk-label', x: 0, y: top + clkH - 7 }, svg).textContent = 'clk';

      // 每条信号线：低电平为基线，每篇文章拉高一段
      var pw = Math.max(6, pxPerDay * 1.1);
      lanes.forEach(function (lane, li) {
        var ly = top + clkH + li * laneH;
        var hi = ly + 7, lo = ly + laneH - 7;
        el('text', { class: 'zq-tr-label', x: 0, y: lo }, svg).textContent = lane.label;
        var posts = lane.posts.slice().sort(function (a, b) {
          return a.t - b.t;
        });
        var path = 'M' + x0 + ' ' + lo;
        var lastX = x0;
        posts.forEach(function (post) {
          var xa = Math.max(X(post.t), lastX), xb = xa + pw;
          path += 'L' + xa + ' ' + lo + 'L' + xa + ' ' + hi + 'L' + xb + ' ' + hi + 'L' + xb + ' ' + lo;
          lastX = xb;
        });
        path += 'L' + x1 + ' ' + lo;
        el('path', { class: 'zq-tr-sig', d: path }, svg);

        posts.forEach(function (post) {
          var xa = X(post.t);
          var link = el('a', { href: post.url, class: 'zq-tr-hit', 'aria-label': post.d + ' ' + post.title }, svg);
          el('rect', { class: 'zq-tr-pulse', x: xa, y: hi, width: pw, height: lo - hi }, link);
          // 透明的大命中区，手指也点得中
          el('rect', { class: 'zq-tr-pad', x: xa - 5, y: ly, width: pw + 10, height: laneH }, link);
          link.addEventListener('mouseenter', function () {
            showTip(post, xa + pw / 2, ly);
          });
          link.addEventListener('focus', function () {
            showTip(post, xa + pw / 2, ly);
          });
          link.addEventListener('mouseleave', hideTip);
          link.addEventListener('blur', hideTip);
        });
      });

      // 今天：白色虚线光标
      if (xNow !== null) {
        var xn = xNow;
        el('line', { class: 'zq-tr-now', x1: xn, y1: top, x2: xn, y2: height - axisH + 4 }, svg);
        el('text', { class: 'zq-tr-axis zq-tr-now-label', x: xn - 4, y: height - 6, 'text-anchor': 'end' }, svg).textContent = EN ? 'Today' : '今天';
      }
    }

    function showTip(post, x, y) {
      tip.textContent = '';
      var date = document.createElement('span');
      date.className = 'zq-trace-tip-date';
      date.textContent = post.d;
      tip.appendChild(date);
      tip.appendChild(document.createTextNode(post.title));
      tip.hidden = false;
      var w = plot.clientWidth;
      var tw = tip.offsetWidth;
      tip.style.left = plot.offsetLeft + clamp(x - tw / 2, 0, Math.max(0, w - tw)) + 'px';
      tip.style.top = plot.offsetTop + y - tip.offsetHeight - 6 + 'px';
    }
    function hideTip() {
      tip.hidden = true;
    }

    render();
    // 网页字体加载完后字宽会变，重画一次
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(render);
    if ('ResizeObserver' in window) {
      var lastW = 0;
      new ResizeObserver(function () {
        if (plot.clientWidth !== lastW) {
          lastW = plot.clientWidth;
          render();
        }
      }).observe(plot);
    } else {
      window.addEventListener('resize', render);
    }
  }

  /* ------------------------------------------------------------------
   * 4. 数字的「测法与出处」：点数字展开面板，再点或按 Esc 收起
   * 没有脚本时卡片仍是普通链接，直接去出处文章；Ctrl/⌘/中键点击也照常在新标签打开。
   * ------------------------------------------------------------------ */
  function initSpecs(grid) {
    var stats = Array.prototype.slice.call(grid.querySelectorAll('.zq-stat[data-zq-spec]'));
    if (!stats.length) return;
    var open = null; // 当前展开的卡片

    function place(stat, panel) {
      // 宽屏：面板顶上的小三角对准被点的卡片；窄屏：面板排到这张卡片后面
      var g = grid.getBoundingClientRect(), r = stat.getBoundingClientRect();
      panel.style.setProperty('--caret', Math.round(r.left - g.left + r.width / 2) + 'px');
      panel.style.setProperty('--zq-o', stats.indexOf(stat) * 2 + 1);
    }

    function close(focusBack) {
      if (!open) return;
      var panel = document.getElementById(open.getAttribute('data-zq-spec'));
      panel.hidden = true;
      open.setAttribute('aria-expanded', 'false');
      if (focusBack) open.focus();
      open = null;
    }

    function toggle(stat) {
      var same = open === stat;
      close(false);
      if (same) return;
      var panel = document.getElementById(stat.getAttribute('data-zq-spec'));
      place(stat, panel);
      panel.hidden = false;
      stat.setAttribute('aria-expanded', 'true');
      open = stat;
    }

    stats.forEach(function (stat) {
      var id = stat.getAttribute('data-zq-spec');
      var panel = document.getElementById(id);
      if (!panel) return;
      stat.setAttribute('role', 'button');
      stat.setAttribute('aria-expanded', 'false');
      stat.setAttribute('aria-controls', id);
      stat.addEventListener('click', function (e) {
        if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        toggle(stat);
      });
      stat.addEventListener('keydown', function (e) {
        if (e.key === ' ') {
          e.preventDefault();
          toggle(stat);
        }
      });
      panel.querySelector('.zq-spec-close').addEventListener('click', function () {
        close(true);
      });
    });

    grid.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && open) close(true);
    });
    window.addEventListener('resize', function () {
      if (open) place(open, document.getElementById(open.getAttribute('data-zq-spec')));
    });
  }

  function boot() {
    var grid = document.querySelector('.zq-hero .zq-stats');
    if (grid) initSpecs(grid);
    var fig = document.querySelector('[data-zq-array]');
    if (fig) initArray(fig);
    settleNumbers(document.querySelectorAll('.zq-hero .zq-stat-value'));
    var trace = document.querySelector('[data-zq-trace]');
    if (trace) initTrace(trace);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
